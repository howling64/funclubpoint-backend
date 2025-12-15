require('dotenv').config();

// backend/server.js
const express = require('express');
const mysql = require('mysql2');
const fs = require('fs');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 8080;

// --- CORS ---
app.use(cors({
  origin: true,           // 開発中は緩めでOK（必要なら allowlist 化）
  credentials: true
}));

app.use(express.json());

app.post("/api/auth/login", (req, res) => {
  return res.json({
    ok: true,
    received: req.body,
    contentType: req.headers["content-type"] || null,
  });
});

const INSTANCE_CONNECTION_NAME = process.env.INSTANCE_CONNECTION_NAME; // "project:region:instance"

const poolConfig = {
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  connectTimeout: 10000,
};

// Cloud SQL ソケット接続を優先
if (INSTANCE_CONNECTION_NAME) {
  poolConfig.socketPath = `/cloudsql/${INSTANCE_CONNECTION_NAME}`;
} else {
  poolConfig.host = process.env.DB_HOST || '127.0.0.1';
  poolConfig.port = Number(process.env.DB_PORT || 3306);
  if (process.env.DB_SSL_CA) {
    poolConfig.ssl = { ca: fs.readFileSync(path.join(__dirname, process.env.DB_SSL_CA)) };
  }
}

const db = mysql.createPool(poolConfig);

db.getConnection((err, conn) => {
  if (err) {
    console.error('❌ MySQL接続エラー:', err.code || err.message);
  } else {
    console.log('✅ Connected to MySQL Database');
    conn.release();
  }
});

// ====== 追加: ヘルスチェック ======
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/health/db', (_req, res) => {
  db.query('SELECT 1 AS ok', (err, rows) =>
    err ? res.status(500).json({ ok: false, error: String(err) })
        : res.json({ ok: true, rows })
  );
});

// ====== 追加: カレンダーAPI ======
// GET /api/calendar?store_id=aurora&from=2025-11-01&to=2025-11-30
app.get('/api/calendar', (req, res) => {
  const { store_id, from, to } = req.query;
  if (!store_id || !from || !to) {
    return res.status(400).json({ error: 'missing params: store_id, from, to' });
  }

  const sql = `
    SELECT id, store_id, date, title, thumb_url
    FROM calendar_events
    WHERE store_id = ? AND date BETWEEN ? AND ?
    ORDER BY date ASC, id ASC
  `;
  db.query(sql, [store_id, from, to], (err, rows) => {
    if (err) {
      console.error('DB error /api/calendar:', err);
      return res.status(500).json({ error: 'db error' });
    }
    res.json(rows);
  });
});

// ====== 追加: ギャラリーAPI ======
// GET /api/gallery?store_id=aurora&limit=30
app.get('/api/gallery', (req, res) => {
  const { store_id } = req.query;
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  if (!store_id) {
    return res.status(400).json({ error: 'missing param: store_id' });
  }

  const sql = `
    SELECT id, store_id, url, thumb_url, created_at
    FROM gallery_photos
    WHERE store_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `;
  db.query(sql, [store_id, limit], (err, rows) => {
    if (err) {
      console.error('DB error /api/gallery:', err);
      return res.status(500).json({ error: 'db error' });
    }
    res.json(rows);
  });
});

// ====== 既存API（そのまま） ======
app.get('/api/customers', (req, res) => {
  db.query('SELECT * FROM customers', (err, results) => {
    if (err) {
      console.error('DBクエリエラー:', err);
      return res.status(500).send('DBエラー');
    }
    res.json(results);
  });
});

app.get('/api/stores', (req, res) => {
  db.query('SELECT * FROM stores', (err, results) => {
    if (err) {
      console.error('DBクエリエラー:', err);
      return res.status(500).send('DBエラー');
    }
    res.json(results);
  });
});

// POST /api/visit  … 来店登録
app.post('/api/visit', (req, res) => {
  const { customer_id, store_id, host_id, amount, start_time, end_time } = req.body || {};
  if (!customer_id || !store_id || !host_id || !amount || !start_time || !end_time) {
    return res.status(400).json({ error: 'missing params' });
  }
  const sql = `
    INSERT INTO visits (customer_id, store_id, host_id, amount, start_time, end_time)
    VALUES (?, ?, ?, ?, ?, ?)
  `;
  db.query(sql, [customer_id, store_id, host_id, amount, start_time, end_time], (err, result) => {
    if (err) return res.status(500).json({ error: 'DB error', detail: err });
    res.json({ ok: true, visit_id: result.insertId });
  });
});

// 例： /api/customer/stores?customer_id=1
app.get('/api/customer/stores', (req, res) => {
  const { customer_id } = req.query;
  if (!customer_id) return res.status(400).json({ error: 'customer_id is required' });

  const sql = `
    SELECT
      s.store_id, s.store_name,
      h.host_id,  h.host_name,
      COUNT(*) AS visit_count,
      SUM(v.amount) AS total_amount
    FROM visits v
    JOIN stores s ON s.store_id = v.store_id
    JOIN hosts  h ON h.host_id  = v.host_id
    WHERE v.customer_id = ?
    GROUP BY s.store_id, s.store_name, h.host_id, h.host_name
    ORDER BY total_amount DESC
  `;
  db.query(sql, [customer_id], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error', detail: err });
    res.json(rows);
  });
});

// 例： /api/customer/gifter-rank?customer_id=1
app.get('/api/customer/gifter-rank', (req, res) => {
  const { customer_id } = req.query;
  if (!customer_id) return res.status(400).json({ error: 'customer_id is required' });

  const sql = `
    SELECT r.rank_name, r.min_amount, t.total_amount
    FROM v_customer_total_amount t
    JOIN ranks_gifter r ON r.min_amount <= t.total_amount
    WHERE t.customer_id = ?
    ORDER BY r.min_amount DESC
    LIMIT 1
  `;
  db.query(sql, [customer_id], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error', detail: err });
    res.json(rows[0] || null);
  });
});

// --- 起動 ---
app.listen(PORT, '0.0.0.0', () => {
  console.log(`APIサーバー起動中 → http://localhost:${PORT}`);
});
