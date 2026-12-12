const { Pool } = require("pg");
require("dotenv").config();

const isProduction = process.env.NODE_ENV === "production";

const sslConfig = isProduction
  ? {
      rejectUnauthorized: true,
      ...(process.env.DB_SSL_CA && { ca: process.env.DB_SSL_CA }),
    }
  : undefined;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ...(sslConfig && { ssl: sslConfig }),
});

const testConnection = async () => {
  try {
    const result = await pool.query("SELECT NOW()");
    console.log("✅ Database connected:", result.rows[0].now);
  } catch (error) {
    console.error("❌ Database connection failed:", error.message);
  }
};

module.exports = { pool, testConnection };
