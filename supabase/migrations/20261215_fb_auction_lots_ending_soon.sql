-- Seller-set "Ending soon" flag on a Facebook auction lot. Auctions here have
-- no fixed end time (a lot closes 24h after its last bid), so the seller ticks
-- this on /fb-auctions when a lot is close to closing; the public live-auctions
-- page (/seller/<handle>/auctions) shows an "Ending soon" badge for it.
ALTER TABLE public.fb_auction_lots
  ADD COLUMN IF NOT EXISTS ending_soon BOOLEAN NOT NULL DEFAULT false;
