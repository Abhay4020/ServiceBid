const crypto = require("crypto");
const express = require("express");
const router = express.Router();
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const {
  login, register, getMe,
  getAllUsers, createUser, updateUser, deleteUser,
  googleCallback,
} = require("../controllers/authController");
const { authenticate, requireAdmin } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimiter");
const { JWT_SECRET } = require("../config/jwt");

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many authentication attempts. Please wait 15 minutes and try again.",
});

// ── Short-lived single-use OAuth exchange code store (avoids JWT in URLs) ─────
const OAUTH_CODE_TTL_MS = 60 * 1000;
const MAX_OAUTH_CODES = 1000;
const oauthExchangeCodes = new Map();

const issueOAuthCode = (payload) => {
  const now = Date.now();
  for (const [k, v] of oauthExchangeCodes.entries()) {
    if (v.expiresAt <= now) oauthExchangeCodes.delete(k);
  }
  if (oauthExchangeCodes.size >= MAX_OAUTH_CODES) {
    const oldest = oauthExchangeCodes.keys().next().value;
    if (oldest) oauthExchangeCodes.delete(oldest);
  }
  const code = crypto.randomBytes(32).toString("hex");
  oauthExchangeCodes.set(code, { ...payload, expiresAt: now + OAUTH_CODE_TTL_MS });
  return code;
};

// ── Signed OAuth state helpers (CSRF protection on Google callback) ───────────
const OAUTH_STATE_COOKIE = "sb_oauth_state";

const createSignedOAuthState = () => {
  const nonce = crypto.randomBytes(24).toString("hex");
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(nonce).digest("hex");
  return `${nonce}.${sig}`;
};

const verifySignedOAuthState = (state, cookieVal) => {
  if (typeof state !== "string" || typeof cookieVal !== "string") return false;
  if (!state || state !== cookieVal) return false;
  const parts = state.split(".");
  if (parts.length !== 2) return false;
  const [nonce, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", JWT_SECRET).update(nonce).digest("hex");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
};

const parseCookie = (cookieHeader, name) => {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(";");
  for (const c of cookies) {
    const idx = c.indexOf("=");
    if (idx === -1) continue;
    if (c.slice(0, idx).trim() === name) {
      return decodeURIComponent(c.slice(idx + 1).trim());
    }
  }
  return null;
};

const isGoogleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// ── Google OAuth Strategy ─────────────────────────────────────────────────────
if (isGoogleConfigured) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: process.env.GOOGLE_CALLBACK_URL ||
          "http://localhost:5000/api/auth/google/callback",
      },
      async (_accessToken, _refreshToken, profile, done) => {
        try {
          const result = await googleCallback(profile);
          done(null, result);
        } catch (err) {
          done(err);
        }
      }
    )
  );
  passport.serializeUser((user, done) => done(null, user));
  passport.deserializeUser((user, done) => done(null, user));
}

const getFrontendUrl = () => (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");

// ── Google OAuth routes ───────────────────────────────────────────────────────
router.get("/auth/google", (req, res, next) => {
  if (!isGoogleConfigured) {
    return res.redirect(`${getFrontendUrl()}/login?error=google_unconfigured`);
  }
  const state = createSignedOAuthState();
  res.cookie(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 10 * 60 * 1000,
    path: "/api/auth/google",
  });
  return passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
    state,
  })(req, res, next);
});

router.get("/auth/google/callback", (req, res, next) => {
  const frontendUrl = getFrontendUrl();
  if (!isGoogleConfigured) {
    return res.redirect(`${frontendUrl}/login?error=google_unconfigured`);
  }

  const cookieState = parseCookie(req.headers.cookie, OAUTH_STATE_COOKIE);
  res.clearCookie(OAUTH_STATE_COOKIE, { path: "/api/auth/google" });

  if (!verifySignedOAuthState(req.query.state, cookieState)) {
    return res.redirect(`${frontendUrl}/login?error=google_state`);
  }

  passport.authenticate("google", { session: false }, (err, authResult) => {
    if (err || !authResult) {
      const code = err?.code || "google";
      return res.redirect(`${frontendUrl}/login?error=${encodeURIComponent(code)}`);
    }
    const exchangeCode = issueOAuthCode(authResult);
    return res.redirect(`${frontendUrl}/auth/callback?code=${encodeURIComponent(exchangeCode)}`);
  })(req, res, next);
});

router.post("/auth/google/exchange", authLimiter, (req, res) => {
  const { code } = req.body;
  if (typeof code !== "string" || !code.trim()) {
    return res.status(400).json({ success: false, message: "Authorization code is required." });
  }
  const entry = oauthExchangeCodes.get(code);
  oauthExchangeCodes.delete(code); // Single-use

  if (!entry || entry.expiresAt <= Date.now()) {
    return res.status(401).json({ success: false, message: "Invalid or expired authorization code." });
  }

  return res.json({ success: true, token: entry.token, user: entry.user });
});

// ── Public auth routes ────────────────────────────────────────────────────────
router.post("/auth/login", authLimiter, login);
router.post("/auth/register", authLimiter, register);

// ── Authenticated user ────────────────────────────────────────────────────────
router.get("/auth/me", authenticate, getMe);

// ── Admin-only user management ────────────────────────────────────────────────
router.get("/users", authenticate, requireAdmin, getAllUsers);
router.post("/users", authenticate, requireAdmin, createUser);
router.put("/users/:id", authenticate, requireAdmin, updateUser);
router.delete("/users/:id", authenticate, requireAdmin, deleteUser);

module.exports = router;
