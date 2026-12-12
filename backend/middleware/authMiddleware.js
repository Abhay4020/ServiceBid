const { pool } = require("../config/db");
const { verifyToken } = require("../config/jwt");

/**
 * Middleware: verify JWT token from Authorization header and validate active DB user
 */
const authenticate = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "No token provided." });
  }

  const token = authHeader.split(" ")[1];
  let decoded;
  try {
    decoded = verifyToken(token);
  } catch (err) {
    return res.status(401).json({ success: false, message: "Invalid or expired token." });
  }

  try {
    const { rows } = await pool.query(
      "SELECT id, name, email, role, is_active FROM users WHERE id = $1",
      [decoded.id]
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      return res.status(401).json({ success: false, message: "Account is inactive or no longer exists." });
    }

    req.user = user; // Fresh DB claims: { id, name, email, role, is_active }
    next();
  } catch (err) {
    console.error("Auth DB check error:", err.message);
    return res.status(500).json({ success: false, message: "Authentication check failed." });
  }
};

/**
 * Middleware: restrict to admin role only
 */
const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Access denied. Admins only." });
  }
  next();
};

/**
 * Middleware: restrict to user role only (not admin)
 */
const requireUser = (req, res, next) => {
  if (!req.user || req.user.role !== "user") {
    return res.status(403).json({ success: false, message: "Access denied. Users only." });
  }
  next();
};

module.exports = { authenticate, requireAdmin, requireUser };
