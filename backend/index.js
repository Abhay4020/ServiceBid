require("dotenv").config();
const express  = require("express");
const http     = require("http");
const { Server: SocketServer } = require("socket.io");
const cors     = require("cors");
const passport = require("passport");
const { pool, testConnection } = require("./config/db");
const { verifyToken } = require("./config/jwt");
const { parsePositiveInt } = require("./utils/validators");
const { securityHeaders } = require("./middleware/securityHeaders");
const { createRateLimiter } = require("./middleware/rateLimiter");

const authRoutes   = require("./routes/authRoutes");
const rfqRoutes    = require("./routes/rfqRoutes");
const bidRoutes    = require("./routes/bidRoutes");
const adminRoutes  = require("./routes/adminRoutes");
const healthRoutes = require("./routes/healthRoutes");

const app    = express();
const server = http.createServer(app);

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(securityHeaders);

// Read allowed origins from env (comma-separated)
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",")
      .map((o) => o.trim().replace(/\r/g, ""))
      .filter(Boolean)
  : ["http://localhost:5173"];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    const err = new Error("Not allowed by CORS");
    err.statusCode = 403;
    return callback(err);
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: "100kb" }));
app.use(passport.initialize());

// Baseline API rate limiter
const apiLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 400,
  message: "Too many API requests. Please try again later.",
});
app.use("/api", apiLimiter);

// ── Socket.IO ──────────────────────────────────────────────────────────────────
const io = new SocketServer(server, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Authenticate every Socket.IO connection via JWT and active DB user check
io.use(async (socket, next) => {
  try {
    const authHeader = socket.handshake.headers?.authorization;
    const headerToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : null;
    const token = socket.handshake.auth?.token || headerToken;

    if (!token || typeof token !== "string") {
      return next(new Error("Authentication required"));
    }

    const decoded = verifyToken(token);
    const { rows } = await pool.query(
      "SELECT id, name, email, role, is_active FROM users WHERE id = $1",
      [decoded.id]
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      return next(new Error("Account inactive or not found"));
    }

    socket.user = user;
    next();
  } catch {
    next(new Error("Invalid or expired token"));
  }
});

// Attach io to every request so controllers can emit events
app.use((req, _res, next) => {
  req.io = io;
  next();
});

io.on("connection", (socket) => {
  // Client joins a room named after a validated RFQ ID
  socket.on("join_rfq", async (rfqId) => {
    const parsedId = parsePositiveInt(rfqId);
    if (!parsedId) return;

    try {
      const { rowCount } = await pool.query("SELECT 1 FROM rfq WHERE id = $1", [parsedId]);
      if (rowCount === 0) return;
      socket.join(`rfq_${parsedId}`);
    } catch (err) {
      console.error("Socket join_rfq error:", err.message);
    }
  });

  socket.on("leave_rfq", (rfqId) => {
    const parsedId = parsePositiveInt(rfqId);
    if (!parsedId) return;
    socket.leave(`rfq_${parsedId}`);
  });
});

const PORT = process.env.PORT || 5000;

// Routes
app.use("/api", authRoutes);
app.use("/api", rfqRoutes);
app.use("/api", bidRoutes);
app.use("/api", adminRoutes);
app.use("/api", healthRoutes);

// Global error handler (never leak internal stack traces or DB error messages)
app.use((err, _req, res, _next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "Invalid JSON payload." });
  }
  if (err.statusCode === 403) {
    return res.status(403).json({ success: false, message: "Origin not allowed." });
  }
  console.error(err.stack || err.message);
  res.status(500).json({ success: false, message: "Internal Server Error" });
});

testConnection();

server.listen(PORT, () => {
  console.log(`ServiceBid backend running on port ${PORT}`);
  console.log(`Socket.IO ready on port ${PORT}`);
});

module.exports = { app, io };
