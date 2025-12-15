// backend/db.js
import mysql from "mysql2/promise";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
dotenv.config();

// Cloud SQL コネクタ対応：INSTANCE_CONNECTION_NAME があればソケット経由
const {
  DB_HOST,
  DB_PORT,
  DB_USER,
  DB_PASS,
  DB_NAME,
  DB_SSL_CA,
  INSTANCE_CONNECTION_NAME,
} = process.env;

const poolConfig = {
  user: DB_USER,
  password: DB_PASS,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 5,
  timezone: "Z", // UTC（必要なら 'local'）
};

// Cloud SQL コネクタ経由（ソケット）
if (INSTANCE_CONNECTION_NAME) {
  poolConfig.socketPath = `/cloudsql/${INSTANCE_CONNECTION_NAME}`;
} else {
  // 通常のTCP接続（ローカルや外部DBで使用）
  poolConfig.host = DB_HOST;
  poolConfig.port = Number(DB_PORT || 3306);
}

// SSL証明書が指定されている場合
if (DB_SSL_CA) {
  poolConfig.ssl = {
    ca: fs.readFileSync(path.join(process.cwd(), DB_SSL_CA)),
  };
}

export const pool = mysql.createPool(poolConfig);
