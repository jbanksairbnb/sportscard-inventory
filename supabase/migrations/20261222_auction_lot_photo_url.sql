-- The finished front-and-back picture for a lot's Facebook comment, stored so
-- it has a plain link that a posting assistant can fetch. Nullable; filled in
-- by the posting screen. Apply before deploying the code that uses it.
ALTER TABLE public.fb_auction_lots
  ADD COLUMN IF NOT EXISTS photo_url TEXT;
