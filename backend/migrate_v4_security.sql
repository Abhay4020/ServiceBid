-- ============================================================
--  ServiceBid — v4 Security Constraints Migration (Additive)
--  Apply on existing databases after verifying no invalid rows exist.
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_bids_positive_amount') THEN
    ALTER TABLE bids ADD CONSTRAINT chk_bids_positive_amount CHECK (bid_amount > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rfq_close_after_start') THEN
    ALTER TABLE rfq ADD CONSTRAINT chk_rfq_close_after_start CHECK (bid_close_time > bid_start_time);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rfq_forced_after_close') THEN
    ALTER TABLE rfq ADD CONSTRAINT chk_rfq_forced_after_close CHECK (forced_close_time >= bid_close_time);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rfq_trigger_window_pos') THEN
    ALTER TABLE rfq ADD CONSTRAINT chk_rfq_trigger_window_pos CHECK (trigger_window >= 1);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_rfq_extension_duration_pos') THEN
    ALTER TABLE rfq ADD CONSTRAINT chk_rfq_extension_duration_pos CHECK (extension_duration >= 1);
  END IF;
END $$;
