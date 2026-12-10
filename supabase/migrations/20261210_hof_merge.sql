-- Merge "Graded Hall of Famers" sets into their base sets.
-- Spec: docs/superpowers/specs/2026-12-10-hof-merge-into-base-set-design.md
--
-- set_merge_backups keeps a full copy of every set the merge touches (and
-- which value-history rows / listings it re-pointed) so a batch can be put
-- back exactly with hof_merge_restore(batch). No RLS policies: only the
-- service role / SQL can read or write it.

CREATE TABLE IF NOT EXISTS public.set_merge_backups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch         text NOT NULL,
  user_id       uuid NOT NULL,
  slug          text NOT NULL,
  set_row       jsonb NOT NULL,
  cvh_ids       uuid[] NOT NULL DEFAULT '{}',
  listing_moves jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS set_merge_backups_batch_idx ON public.set_merge_backups (batch);
ALTER TABLE public.set_merge_backups ENABLE ROW LEVEL SECURITY;

-- "$1,234.50" / "" / 12 / null -> numeric (0 when unreadable). Mirrors
-- toNumber() in app/set/[slug]/page.tsx.
CREATE OR REPLACE FUNCTION public.hof_money(v jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE t text;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN RETURN 0; END IF;
  t := btrim(replace(replace(v #>> '{}', '$', ''), ',', ''));
  IF t ~ '^-?[0-9]+(\.[0-9]+)?$' THEN RETURN t::numeric; END IF;
  RETURN 0;
END $$;

CREATE OR REPLACE FUNCTION public.hof_nonempty(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT v IS NOT NULL AND jsonb_typeof(v) <> 'null' AND btrim(v #>> '{}') <> ''
$$;

-- Same rule as computeSetCompletion in lib/setSlots.ts: one slot per
-- trimmed, lower-cased Card # (blank = its own slot), extra copies ignored.
CREATE OR REPLACE FUNCTION public.hof_slot_stats(rows jsonb)
RETURNS TABLE(row_count int, owned_count int, owned_pct float8)
LANGUAGE sql IMMUTABLE AS $$
  WITH r AS (
    SELECT CASE WHEN lower(btrim(coalesce(v->>'Card #', ''))) = '' THEN '#row-' || (ord - 1)
                ELSE lower(btrim(v->>'Card #')) END AS k,
           coalesce(v->>'Owned', '') = 'Yes' AS owned
    FROM jsonb_array_elements(coalesce(rows, '[]'::jsonb)) WITH ORDINALITY e(v, ord)
    WHERE coalesce(v->>'Extra Copy', '') <> 'Yes'
  ), s AS (SELECT k, bool_or(owned) AS owned FROM r GROUP BY k)
  SELECT count(*)::int,
         (count(*) FILTER (WHERE owned))::int,
         CASE WHEN count(*) = 0 THEN 0::float8
              ELSE (count(*) FILTER (WHERE owned))::float8 / count(*) * 100 END
  FROM s
$$;

-- Pure row merge of one HOF set into its base set. See the spec's case table.
-- VOLATILE only because extra-copy rows get a fresh gen_random_uuid() id.
CREATE OR REPLACE FUNCTION public.hof_merge_rows(base jsonb, hof jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  copy_fields   text[] := ARRAY['Owned','Graded','Raw Grade','Grading Company','Grade','Cost','Value','Sale Price',
                                'Date Purchased','Purchased From','Upload Image(s)','Image 1','Image 2','Tag #'];
  target_fields text[] := ARRAY['Target Type','Target Condition - Low','Target Condition - High',
                                'Target Grading Companies','Target Price'];
  b       jsonb := coalesce(base, '[]'::jsonb);
  after   jsonb := '{}'::jsonb;   -- base index -> rows appended after it
  tail    jsonb := '[]'::jsonb;
  moved   jsonb := '[]'::jsonb;
  cases   jsonb := '{}'::jsonb;
  review  jsonb := '[]'::jsonb;
  rm_val  numeric := 0;
  rm_cost numeric := 0;
  h jsonb; br jsonb; slot jsonb; ex jsonb; o jsonb;
  k text; f text; cs text; nid text; note text;
  idxs int[]; i int; n int;
  h_owned boolean; b_owned boolean; has_target boolean;
BEGIN
  FOR h IN SELECT value FROM jsonb_array_elements(coalesce(hof, '[]'::jsonb)) LOOP
    k := lower(btrim(coalesce(h->>'Card #', '')));
    SELECT coalesce(array_agg((ord - 1)::int ORDER BY ord), '{}') INTO idxs
      FROM jsonb_array_elements(b) WITH ORDINALITY e(v, ord)
     WHERE k <> '' AND lower(btrim(coalesce(v->>'Card #', ''))) = k;
    n := cardinality(idxs);

    IF n = 0 OR n > 1 THEN
      ex := h || '{"HOF":"Yes"}'::jsonb;
      IF NOT public.hof_nonempty(ex->'_id') THEN ex := ex || jsonb_build_object('_id', gen_random_uuid()::text); END IF;
      IF n = 0 THEN
        cs := 'no_base';
        tail := tail || jsonb_build_array(ex);
        review := review || jsonb_build_array(jsonb_build_object('card', btrim(coalesce(h->>'Card #','')), 'player', coalesce(h->>'Player', h->>'Description', ''), 'reason', 'not in base set'));
      ELSE
        cs := 'multi_base';
        i := idxs[n];
        after := jsonb_set(after, ARRAY[i::text], coalesce(after->(i::text), '[]'::jsonb) || jsonb_build_array(ex));
        review := review || jsonb_build_array(jsonb_build_object('card', btrim(coalesce(h->>'Card #','')), 'player', coalesce(h->>'Player', h->>'Description', ''), 'reason', format('card # appears %s times in base set', n)));
      END IF;
    ELSE
      i := idxs[1];
      br := b->i;
      h_owned := coalesce(h->>'Owned','') = 'Yes';
      b_owned := coalesce(br->>'Owned','') = 'Yes';

      IF h_owned AND b_owned AND public.hof_nonempty(br->'Grade') AND br->>'Grade' = coalesce(h->>'Grade','') THEN
        cs := 'same_slab';
        SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) INTO o
          FROM jsonb_each(h) WHERE key <> '_id' AND public.hof_nonempty(value);
        slot := br || o || '{"HOF":"Yes"}'::jsonb;
        IF public.hof_nonempty(br->'Cost') AND public.hof_nonempty(h->'Cost')
           AND public.hof_money(br->'Cost') <> public.hof_money(h->'Cost') THEN
          note := 'Base-set cost was ' || (br->>'Cost');
          slot := slot || jsonb_build_object('Notes',
            CASE WHEN public.hof_nonempty(br->'Notes') THEN (br->>'Notes') || '; ' || note ELSE note END);
        END IF;
        rm_val := rm_val + public.hof_money(br->'Value');
        rm_cost := rm_cost + public.hof_money(br->'Cost');
      ELSIF h_owned THEN
        -- slab fills the slot: copy fields come wholesale from the HOF row
        slot := br || '{"HOF":"Yes"}'::jsonb;
        FOREACH f IN ARRAY copy_fields LOOP
          slot := slot || jsonb_build_object(f, coalesce(h->f, '""'::jsonb));
        END LOOP;
        FOREACH f IN ARRAY target_fields LOOP
          IF public.hof_nonempty(h->f) THEN slot := slot || jsonb_build_object(f, h->f); END IF;
        END LOOP;
        FOREACH f IN ARRAY ARRAY['Player','Description','Notes'] LOOP
          IF NOT public.hof_nonempty(br->f) AND public.hof_nonempty(h->f) THEN slot := slot || jsonb_build_object(f, h->f); END IF;
        END LOOP;
        IF b_owned THEN
          cs := 'two_copies';
          nid := gen_random_uuid()::text;
          ex := br || jsonb_build_object('_id', nid, 'Extra Copy', 'Yes', 'HOF', 'Yes');
          FOREACH f IN ARRAY target_fields LOOP ex := ex || jsonb_build_object(f, ''); END LOOP;
          after := jsonb_set(after, ARRAY[i::text], coalesce(after->(i::text), '[]'::jsonb) || jsonb_build_array(ex));
          IF public.hof_nonempty(br->'_id') THEN
            moved := moved || jsonb_build_array(jsonb_build_object('old', br->>'_id', 'new', nid));
          END IF;
        ELSE
          cs := 'hof_only';
        END IF;
      ELSE
        slot := br || '{"HOF":"Yes"}'::jsonb;
        has_target := false;
        FOREACH f IN ARRAY target_fields LOOP
          IF public.hof_nonempty(br->f) THEN has_target := true; END IF;
        END LOOP;
        IF b_owned THEN cs := 'base_only'; ELSE cs := 'neither'; END IF;
        IF cs = 'neither' OR NOT has_target THEN
          FOREACH f IN ARRAY target_fields LOOP
            IF public.hof_nonempty(h->f) THEN slot := slot || jsonb_build_object(f, h->f); END IF;
          END LOOP;
        END IF;
      END IF;
      b := jsonb_set(b, ARRAY[i::text], slot);
    END IF;

    cases := cases || jsonb_build_object(cs, coalesce((cases->>cs)::int, 0) + 1);
  END LOOP;

  o := '[]'::jsonb;
  FOR i IN 0 .. jsonb_array_length(b) - 1 LOOP
    o := o || jsonb_build_array(b->i);
    IF after ? i::text THEN o := o || (after->(i::text)); END IF;
  END LOOP;
  o := o || tail;

  RETURN jsonb_build_object(
    'rows', o,
    'moved_ids', moved,
    'report', jsonb_build_object(
      'cases', cases,
      'review', review,
      'removed_double_count', jsonb_build_object('value', rm_val, 'cost', rm_cost)));
END $$;

REVOKE EXECUTE ON FUNCTION public.hof_merge_rows(jsonb, jsonb) FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hof_slot_stats(jsonb) FROM anon, authenticated;
