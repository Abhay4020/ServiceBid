const express = require("express");
const router  = express.Router();
const { placeBid, getMyBids } = require("../controllers/bidController");
const { authenticate, requireUser } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimiter");

const bidLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: "Too many quote submissions. Please slow down.",
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : req.ip),
});

// Only standard users can place a quote (admins are monitoring-only; self-quote blocked in controller)
router.post("/bid", authenticate, requireUser, bidLimiter, placeBid);

// Get quotes placed by the current user
router.get("/bids/mine", authenticate, getMyBids);

module.exports = router;
