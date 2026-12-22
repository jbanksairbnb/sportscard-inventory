-- Set-break auctions (/fb-auctions/set-break): one Facebook post for up to a
-- hundred cards from a set, each card its own comment. Lots stay ordinary
-- fb_auction_lots rows. All columns are nullable, so existing auctions are
-- unaffected. Apply before deploying the code that uses them.

ALTER TABLE public.fb_auctions
  ADD COLUMN IF NOT EXISTS kind TEXT,            -- 'set_break', or null for every other auction
  ADD COLUMN IF NOT EXISTS post_body TEXT,       -- post text as the seller edited it
  ADD COLUMN IF NOT EXISTS highlight_url TEXT;   -- picture for the main post

-- When the seller posted this lot's comment. The posting screen resumes at the
-- first lot without one.
ALTER TABLE public.fb_auction_lots
  ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ;
