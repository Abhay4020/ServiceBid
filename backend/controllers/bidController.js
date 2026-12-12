const { pool } = require("../config/db");
const {
  NUMERIC_12_2_MAX,
  parsePositiveInt,
  parseFiniteNumber,
} = require("../utils/validators");

// ─── POST /api/bid — Place a quote (transactional with row lock) ──────────────
const placeBid = async (req, res) => {
  const {
    rfq_id, bid_amount, validity,
    carrier_name, freight_charges, origin_charges,
    destination_charges, transit_time,
  } = req.body;
  const user_id = req.user.id;

  const parsedRfqId = parsePositiveInt(rfq_id);
  if (!parsedRfqId) {
    return res.status(400).json({ success: false, message: "Valid rfq_id is required." });
  }

  const parsedBidAmount = parseFiniteNumber(bid_amount, { min: 0.01, max: NUMERIC_12_2_MAX });
  if (parsedBidAmount === null) {
    return res.status(400).json({
      success: false,
      message: "bid_amount must be a finite positive number.",
    });
  }

  // Validate optional numeric charge fields if provided
  const optionalCharges = [
    ["freight_charges", freight_charges],
    ["origin_charges", origin_charges],
    ["destination_charges", destination_charges],
  ];
  const parsedCharges = {};
  for (const [field, rawVal] of optionalCharges) {
    if (rawVal === undefined || rawVal === null || rawVal === "") {
      parsedCharges[field] = null;
    } else {
      const parsed = parseFiniteNumber(rawVal, { min: 0, max: NUMERIC_12_2_MAX });
      if (parsed === null) {
        return res.status(400).json({
          success: false,
          message: `${field} must be a non-negative finite number.`,
        });
      }
      parsedCharges[field] = parsed;
    }
  }

  // Validate optional string lengths
  if (validity !== undefined && validity !== null && (typeof validity !== "string" || validity.length > 100)) {
    return res.status(400).json({ success: false, message: "validity must be a string up to 100 characters." });
  }
  if (carrier_name !== undefined && carrier_name !== null && (typeof carrier_name !== "string" || carrier_name.length > 255)) {
    return res.status(400).json({ success: false, message: "carrier_name must be a string up to 255 characters." });
  }
  if (transit_time !== undefined && transit_time !== null && (typeof transit_time !== "string" || transit_time.length > 100)) {
    return res.status(400).json({ success: false, message: "transit_time must be a string up to 100 characters." });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    // Lock the target RFQ row to prevent concurrent close-time / extension race conditions
    const fetchResult = await client.query("SELECT * FROM rfq WHERE id = $1 FOR UPDATE", [parsedRfqId]);
    if (fetchResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Requirement not found." });
    }
    const rfq = fetchResult.rows[0];

    // Block self-quoting
    if (rfq.created_by === user_id) {
      await client.query("ROLLBACK");
      return res.status(403).json({ success: false, message: "You cannot quote on your own requirement." });
    }

    // Get authoritative DB time inside transaction
    const nowResult = await client.query("SELECT NOW() as current_time");
    const now = new Date(nowResult.rows[0].current_time);

    const bidStartTime    = new Date(rfq.bid_start_time);
    const bidCloseTime    = new Date(rfq.bid_close_time);
    const forcedCloseTime = new Date(rfq.forced_close_time);

    if (now >= forcedCloseTime) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: "This requirement is force-closed. No more quotes allowed." });
    }
    if (now < bidStartTime) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: "Quoting has not started yet." });
    }
    if (now >= bidCloseTime) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: "Quoting has closed." });
    }

    // Fetch existing quotes for ranking before inserting
    const existingBidsResult = await client.query(
      "SELECT id, bid_amount FROM bids WHERE rfq_id = $1 ORDER BY bid_amount ASC, created_at ASC",
      [parsedRfqId]
    );
    const existingBids     = existingBidsResult.rows;
    const currentLowestBid = existingBids.length > 0 ? parseFloat(existingBids[0].bid_amount) : null;
    const isNewL1          = currentLowestBid === null || parsedBidAmount < currentLowestBid;
    const didDisplaceRank  =
      existingBids.length === 0 || existingBids.some((b) => parsedBidAmount < parseFloat(b.bid_amount));

    // Insert quote
    const insertResult = await client.query(
      `INSERT INTO bids (rfq_id, user_id, bid_amount, validity, carrier_name,
        freight_charges, origin_charges, destination_charges, transit_time, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [
        parsedRfqId,
        user_id,
        parsedBidAmount,
        validity ? validity.trim() : null,
        carrier_name ? carrier_name.trim() : null,
        parsedCharges.freight_charges,
        parsedCharges.origin_charges,
        parsedCharges.destination_charges,
        transit_time ? transit_time.trim() : null,
        now,
      ]
    );
    const newBid = insertResult.rows[0];

    // Audit trail
    const bidderName = req.user.name || "Unknown";
    await client.query(
      `INSERT INTO rfq_audit (rfq_id, action, old_bid_close_time, new_bid_close_time, changed_by, changed_at)
       VALUES ($1, $2, NULL, NULL, $3, NOW())`,
      [parsedRfqId, `Quote placed: ₹${parsedBidAmount} by ${bidderName}${isNewL1 ? " (New L1)" : ""}`, bidderName]
    );

    // ── Extension logic ──────────────────────────────────────────────────────
    const triggerWindow       = rfq.trigger_window      || 5;
    const extensionDuration   = rfq.extension_duration  || 5;
    const triggerType         = rfq.trigger_type        || "ANY_BID";
    const triggerWindowMs     = triggerWindow * 60000;
    const triggerStartTime    = new Date(bidCloseTime.getTime() - triggerWindowMs);
    const withinTriggerWindow = now >= triggerStartTime;

    let shouldExtend = false;
    if (withinTriggerWindow) {
      if (triggerType === "ANY_BID") {
        shouldExtend = true;
      } else if (triggerType === "L1_CHANGE") {
        shouldExtend = isNewL1;
      } else if (triggerType === "ANY_RANK_CHANGE") {
        shouldExtend = didDisplaceRank;
      }
    }

    let updatedRFQ = rfq;
    if (shouldExtend) {
      let newBidCloseTime = new Date(bidCloseTime.getTime() + extensionDuration * 60000);
      if (newBidCloseTime > forcedCloseTime) {
        newBidCloseTime = new Date(forcedCloseTime.getTime());
      }
      const updateResult = await client.query(
        "UPDATE rfq SET bid_close_time = $1, updated_at = NOW() WHERE id = $2 RETURNING *",
        [newBidCloseTime, parsedRfqId]
      );
      updatedRFQ = updateResult.rows[0];

      await client.query(
        `INSERT INTO rfq_audit (rfq_id, action, old_bid_close_time, new_bid_close_time, changed_by, changed_at)
         VALUES ($1, $2, $3, $4, $5, NOW())`,
        [
          parsedRfqId,
          `Deadline extended by ${extensionDuration} min (trigger: ${triggerType}, quote in last ${triggerWindow} min)`,
          bidCloseTime,
          newBidCloseTime,
          "system",
        ]
      );
    }

    // Updated rankings
    const rankingsResult = await client.query(
      `SELECT b.id, b.bid_amount, b.validity, b.created_at, b.user_id,
              b.carrier_name, b.freight_charges, b.origin_charges,
              b.destination_charges, b.transit_time,
              u.name as bidder_name
       FROM bids b
       LEFT JOIN users u ON b.user_id = u.id
       WHERE b.rfq_id = $1
       ORDER BY b.bid_amount ASC, b.created_at ASC`,
      [parsedRfqId]
    );

    await client.query("COMMIT");

    const rankings = rankingsResult.rows.map((bid, index) => ({
      rank:                `L${index + 1}`,
      bid_id:              bid.id,
      user_id:             bid.user_id,
      bid_amount:          parseFloat(bid.bid_amount),
      bidder_name:         bid.bidder_name,
      validity:            bid.validity,
      carrier_name:        bid.carrier_name,
      freight_charges:     bid.freight_charges     ? parseFloat(bid.freight_charges)     : null,
      origin_charges:      bid.origin_charges      ? parseFloat(bid.origin_charges)      : null,
      destination_charges: bid.destination_charges ? parseFloat(bid.destination_charges) : null,
      transit_time:        bid.transit_time,
      placed_at:           bid.created_at,
    }));

    const newBidRank = rankings.find((r) => r.bid_id === newBid.id);

    const responsePayload = {
      success: true,
      message: shouldExtend ? `Quote placed and deadline extended by ${extensionDuration} minutes` : "Quote placed successfully",
      data: {
        bid: {
          id:         newBid.id,
          bid_amount: parsedBidAmount,
          rank:       newBidRank ? newBidRank.rank : "L1",
          is_l1:      isNewL1,
        },
        extension: shouldExtend
          ? {
              extended:       true,
              old_close_time: bidCloseTime,
              new_close_time: updatedRFQ.bid_close_time,
            }
          : { extended: false },
        rankings,
        lowest_bid: rankings.length > 0 ? rankings[0].bid_amount : null,
        bid_close_time: updatedRFQ.bid_close_time,
      },
    };

    // ── Real-time broadcast via Socket.IO (only after COMMIT succeeds) ───────
    if (req.io) {
      req.io.to(`rfq_${parsedRfqId}`).emit("bid_update", {
        rfq_id:         parsedRfqId,
        rankings,
        lowest_bid:     rankings.length > 0 ? rankings[0].bid_amount : null,
        bid_close_time: updatedRFQ.bid_close_time,
        extension:      responsePayload.data.extension,
        new_bid: {
          id:          newBid.id,
          bid_amount:  parsedBidAmount,
          bidder_name: bidderName,
          rank:        newBidRank ? newBidRank.rank : "L1",
          is_l1:       isNewL1,
        },
      });
    }

    return res.status(200).json(responsePayload);
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch { /* ignore rollback error */ }
    }
    console.error("Error placing quote:", error.message);
    return res.status(500).json({ success: false, message: "Failed to place quote." });
  } finally {
    if (client) client.release();
  }
};

// ─── GET /api/bids/mine — My quotes ──────────────────────────────────────────
const getMyBids = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT b.id, b.rfq_id, b.bid_amount, b.validity, b.created_at,
              b.carrier_name, b.freight_charges, b.origin_charges,
              b.destination_charges, b.transit_time,
              r.name as requirement_name,
              r.bid_start_time, r.bid_close_time, r.forced_close_time,
              NOW() as db_now,
              (SELECT COUNT(*) + 1
               FROM bids b2
               WHERE b2.rfq_id = b.rfq_id
                 AND (b2.bid_amount < b.bid_amount
                      OR (b2.bid_amount = b.bid_amount AND b2.created_at < b.created_at))
              ) as rank_position
       FROM bids b
       JOIN rfq r ON b.rfq_id = r.id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [req.user.id]
    );

    const dbNow = result.rows.length > 0 ? new Date(result.rows[0].db_now) : new Date();

    const bids = result.rows.map((bid) => {
      const forced = new Date(bid.forced_close_time);
      const close  = new Date(bid.bid_close_time);
      const start  = new Date(bid.bid_start_time);
      let req_status;
      if (dbNow >= forced)       req_status = "Force Closed";
      else if (dbNow >= close)   req_status = "Closed";
      else if (dbNow >= start)   req_status = "Active";
      else                       req_status = "Upcoming";

      return {
        ...bid,
        bid_amount:          parseFloat(bid.bid_amount),
        freight_charges:     bid.freight_charges     ? parseFloat(bid.freight_charges)     : null,
        origin_charges:      bid.origin_charges      ? parseFloat(bid.origin_charges)      : null,
        destination_charges: bid.destination_charges ? parseFloat(bid.destination_charges) : null,
        rank:                `L${bid.rank_position}`,
        requirement_status:  req_status,
      };
    });

    res.json({ success: true, data: bids });
  } catch (error) {
    console.error("Error fetching my quotes:", error.message);
    res.status(500).json({ success: false, message: "Failed to fetch your quotes." });
  }
};

module.exports = { placeBid, getMyBids };
