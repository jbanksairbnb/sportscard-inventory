-- Vintage lot & partial-set scan (app/api/cron/vintage-lots).
--
-- A daily cron searches eBay's public Browse API for baseball lots and
-- partial sets from 1953-1980, prices them per card, checks condition
-- (stated in the listing, otherwise a quick AI look at the photos) and
-- stores every listing it judged here, passed or not, so the next run
-- doesn't pay to judge it again. Only status = 'deal' rows are shown on
-- the Home page and emailed. The scan never touches anyone's eBay account.

create table if not exists public.vintage_lot_finds (
  item_id          text primary key,
  title            text not null,
  item_url         text not null,
  image_url        text,
  years            int[] not null default '{}',
  brand            text,
  card_count       int,
  price            numeric,            -- current price or bid, USD
  shipping         numeric,            -- first shipping option, USD (0 when free / unknown)
  price_per_card   numeric,
  ppc_limit        numeric,            -- the era limit it was judged against
  key_cards        text[] not null default '{}',
  condition_pass   boolean,            -- null until judged; reused on later runs so photos are checked once
  condition_label  text,               -- e.g. 'VG-EX', 'EX-MT', or the AI's read
  condition_source text,               -- 'title' | 'listing' | 'photos'
  condition_notes  text,
  buying_options   text[] not null default '{}',
  end_date         timestamptz,
  seller           text,
  score            numeric,
  status           text not null,      -- 'deal' | 'rejected'
  reject_reason    text,
  emailed_at       timestamptz,
  found_at         timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists vintage_lot_finds_status_idx on public.vintage_lot_finds (status, found_at desc);

-- Service-role only (cron writes, the feed route reads with the service key).
alter table public.vintage_lot_finds enable row level security;
