-- A set's stored totals count only the cards you own (Owned = Yes), matching
-- the Value Tracker. Before this, total_value / total_cost summed every row,
-- want-list rows included, so Home showed more than the Tracker did; and
-- writers that change rows without recomputing (FB claim sales, purchase
-- claims, mark-owned) left the totals stale.
--
-- The trigger recomputes totals from rows on every insert, and on every update
-- that touches rows, so no writer can leave them out of step. The app computes
-- the same thing in lib/setTotals.ts.

-- '$1,234.50' -> 1234.50; anything that isn't a number -> 0 (as in the app).
CREATE OR REPLACE FUNCTION public.sets_money_cell(v jsonb)
RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v IS NULL THEN 0
    WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric
    WHEN jsonb_typeof(v) = 'string'
      AND btrim(replace(replace(v #>> '{}', '$', ''), ',', '')) ~ '^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$'
      THEN btrim(replace(replace(v #>> '{}', '$', ''), ',', ''))::numeric
    ELSE 0
  END
$$;

CREATE OR REPLACE FUNCTION public.sets_compute_totals()
RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  c numeric := 0;
  v numeric := 0;
BEGIN
  IF jsonb_typeof(NEW.rows) = 'array' THEN
    SELECT coalesce(sum(public.sets_money_cell(e -> 'Cost')), 0),
           coalesce(sum(public.sets_money_cell(e -> 'Value')), 0)
      INTO c, v
      FROM jsonb_array_elements(NEW.rows) e
     WHERE e ->> 'Owned' = 'Yes';
  END IF;
  NEW.total_cost := c;
  NEW.total_value := v;
  NEW.gain_loss := v - c;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS sets_compute_totals ON public.sets;
CREATE TRIGGER sets_compute_totals
  BEFORE INSERT OR UPDATE OF rows ON public.sets
  FOR EACH ROW EXECUTE FUNCTION public.sets_compute_totals();

-- Bring every existing set's totals in line once. Touches rows (unchanged) so
-- the trigger does the arithmetic; updated_at is left alone.
UPDATE public.sets SET rows = rows;
