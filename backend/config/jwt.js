require("dotenv").config();
const jwt = require("jsonwebtoken");

const INSECURE_PLACEHOLDERS = new Set([
  "servicebid_jwt_secret_key",
  "replace_with_a_long_random_string_at_least_32_chars",
]);

const rawSecret = process.env.JWT_SECRET ? process.env.JWT_SECRET.trim() : "";

if (!rawSecret || rawSecret.length < 32 || INSECURE_PLACEHOLDERS.has(rawSecret)) {
  throw new Error(
    "FATAL: JWT_SECRET must be set to a strong random string of at least 32 characters (not a default placeholder)."
  );
}

const JWT_SECRET = rawSecret;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "8h";

/**
 * Sign a short-lived HS256 JWT containing user identity claims.
 */
const signToken = (user) => {
  const payload = {
    id: user.id,
    email: user.email,
    role: user.role,
    name: user.name,
  };
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_IN,
    algorithm: "HS256",
  });
};

/**
 * Verify an HS256 JWT and return its decoded claims.
 */
const verifyToken = (token) => {
  return jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
};

module.exports = { JWT_SECRET, JWT_EXPIRES_IN, signToken, verifyToken };
