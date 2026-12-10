-- Value Tracker speed. The tracker reads every price mark you have, 1,000 at a
-- time, and needs each mark's note (snapshot->>'notes') to weigh it. Pulling
-- that out of the snapshot jsonb meant de-toasting every comp snapshot on
-- every page: ~2.4 s a page vs ~45 ms without, about a minute in all for a
-- 28k-mark history. The note now lives in its own column, kept in step with
-- the snapshot by Postgres, and an index serves the per-user, by-date read.
ALTER TABLE public.card_value_history
  ADD COLUMN IF NOT EXISTS mark_notes text
  GENERATED ALWAYS AS (snapshot ->> 'notes') STORED;

CREATE INDEX IF NOT EXISTS ix_cvh_user_created
  ON public.card_value_history (user_id, created_at, id);
