-- Bid desk (/fb-auctions/bids). All columns are nullable, so existing rows and
-- the older ways of entering bids are unaffected. Apply before deploying.

ALTER TABLE public.fb_auction_bid_events
  ADD COLUMN IF NOT EXISTS bid_at TIMESTAMPTZ,           -- when the bid was made on Facebook (created_at is when it was entered)
  ADD COLUMN IF NOT EXISTS outbid_liked_at TIMESTAMPTZ;  -- when the seller liked this beaten bid on Facebook

ALTER TABLE public.fb_auction_lots
  ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,        -- closed as won from the bid desk
  ADD COLUMN IF NOT EXISTS winner_told_at TIMESTAMPTZ;   -- the "Sold" reply was posted

-- Bids beaten before this feature existed are not a to-do.
UPDATE public.fb_auction_bid_events e
SET outbid_liked_at = now()
FROM public.fb_auction_lots l
WHERE l.id = e.lot_id
  AND l.status = 'open'
  AND e.outbid_liked_at IS NULL
  AND e.amount IS DISTINCT FROM l.current_bid;
