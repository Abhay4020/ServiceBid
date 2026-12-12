const express = require("express");
const router  = express.Router();
const {
  createRFQ, getRFQs, getMyRFQs, getRFQById,
  deleteRFQ, forceCloseRFQ, getCategories,
} = require("../controllers/rfqController");
const { authenticate, requireAdmin } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimiter");

const rfqWriteLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: "Too many requirements created. Please slow down.",
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : req.ip),
});

// Categories (authenticated)
router.get("/categories",            authenticate,                  getCategories);

// Any authenticated user can create a requirement
router.post("/rfq",                  authenticate, rfqWriteLimiter, createRFQ);

// Get all requirements (any authenticated user) — supports ?page=&limit=&search=&category_id=
router.get("/rfqs",                  authenticate,                  getRFQs);

// Get my requirements (created by me)
router.get("/rfqs/mine",             authenticate,                  getMyRFQs);

// Get single requirement detail
router.get("/rfq/:id",               authenticate,                  getRFQById);

// Admin: delete a requirement
router.delete("/rfq/:id",            authenticate, requireAdmin,    deleteRFQ);

// Admin: force-close a requirement
router.put("/rfq/:id/force-close",   authenticate, requireAdmin,    forceCloseRFQ);

module.exports = router;
