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
  idxs int[]; m int[]; i int; j int; n int;
  drop_idx jsonb := '{}'::jsonb;  -- base indexes removed (unowned duplicate placeholders)
  h_owned boolean; b_owned boolean; has_target boolean;
BEGIN
  FOR h IN SELECT value FROM jsonb_array_elements(coalesce(hof, '[]'::jsonb)) LOOP
    k := lower(btrim(coalesce(h->>'Card #', '')));
    SELECT coalesce(array_agg((ord - 1)::int ORDER BY ord), '{}') INTO idxs
      FROM jsonb_array_elements(b) WITH ORDINALITY e(v, ord)
     WHERE k <> '' AND lower(btrim(coalesce(v->>'Card #', ''))) = k;
    n := cardinality(idxs);

    -- Several base rows for this card #: if exactly one has the slab's grade,
    -- it is the slab. Other owned rows become extra copies; other unowned
    -- rows are duplicate placeholders and are dropped.
    IF n > 1 THEN
      SELECT coalesce(array_agg(x ORDER BY x), '{}') INTO m FROM unnest(idxs) x
       WHERE public.hof_nonempty(b->x->'Grade') AND b->x->>'Grade' = coalesce(h->>'Grade', '');
      IF cardinality(m) = 1 THEN
        cases := cases || jsonb_build_object('multi_resolved', coalesce((cases->>'multi_resolved')::int, 0) + 1);
        FOREACH j IN ARRAY idxs LOOP
          CONTINUE WHEN j = m[1];
          IF coalesce(b->j->>'Owned', '') = 'Yes' THEN
            ex := (b->j) || '{"Extra Copy":"Yes","HOF":"Yes"}'::jsonb;
            FOREACH f IN ARRAY target_fields LOOP ex := ex || jsonb_build_object(f, ''); END LOOP;
            b := jsonb_set(b, ARRAY[j::text], ex);
          ELSE
            drop_idx := drop_idx || jsonb_build_object(j::text, true);
          END IF;
        END LOOP;
        idxs := m; n := 1;
      END IF;
    END IF;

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
        -- only what the HOF row actually replaced leaves the totals
        IF public.hof_nonempty(h->'Value') THEN rm_val := rm_val + public.hof_money(br->'Value'); END IF;
        IF public.hof_nonempty(h->'Cost') THEN rm_cost := rm_cost + public.hof_money(br->'Cost'); END IF;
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
    IF NOT drop_idx ? i::text THEN o := o || jsonb_build_array(b->i); END IF;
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

-- Merge one HOF set into its base set for one user. Dry run returns the
-- report and writes nothing. A real run, in one transaction: back up both
-- sets, write the merged rows + stats, re-point value history and listings,
-- delete the HOF set. Undo with hof_merge_restore(batch).
CREATE OR REPLACE FUNCTION public.hof_merge_apply(p_user uuid, p_hof_slug text, p_base_slug text, p_batch text, p_dry_run boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  hs public.sets; bs public.sets;
  res jsonb; merged jsonb; rep jsonb; st record; pre record;
  mv jsonb; cvh uuid[]; lm jsonb := '[]'::jsonb;
  b_val numeric; b_cost numeric; a_val numeric; a_cost numeric; t_cost numeric; t_val numeric;
BEGIN
  SELECT * INTO hs FROM public.sets WHERE user_id = p_user AND slug = p_hof_slug FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"skipped":"hof set not found"}'::jsonb; END IF;
  SELECT * INTO bs FROM public.sets WHERE user_id = p_user AND slug = p_base_slug FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"skipped":"base set not found"}'::jsonb; END IF;

  res := public.hof_merge_rows(bs.rows, hs.rows);
  merged := res->'rows';

  SELECT coalesce(sum(public.hof_money(v->'Value')), 0), coalesce(sum(public.hof_money(v->'Cost')), 0) INTO b_val, b_cost
    FROM jsonb_array_elements(coalesce(bs.rows, '[]'::jsonb) || coalesce(hs.rows, '[]'::jsonb)) v WHERE v->>'Owned' = 'Yes';
  SELECT coalesce(sum(public.hof_money(v->'Value')), 0), coalesce(sum(public.hof_money(v->'Cost')), 0) INTO a_val, a_cost
    FROM jsonb_array_elements(merged) v WHERE v->>'Owned' = 'Yes';
  SELECT * INTO pre FROM public.hof_slot_stats(bs.rows);
  SELECT * INTO st FROM public.hof_slot_stats(merged);

  rep := (res->'report') || jsonb_build_object(
    'year', bs.year, 'hof_slug', p_hof_slug, 'base_slug', p_base_slug,
    'before', jsonb_build_object('total_value', b_val, 'total_cost', b_cost, 'owned_count', pre.owned_count, 'row_count', pre.row_count),
    'after',  jsonb_build_object('total_value', a_val, 'total_cost', a_cost, 'owned_count', st.owned_count, 'row_count', st.row_count),
    'extra_copies', jsonb_array_length(res->'moved_ids'),
    'dry_run', p_dry_run);
  IF p_dry_run THEN RETURN rep; END IF;

  -- value history moves with the cards
  SELECT coalesce(array_agg(id), '{}') INTO cvh FROM public.card_value_history
   WHERE user_id = p_user AND set_slug = p_hof_slug;
  UPDATE public.card_value_history SET set_slug = p_base_slug WHERE id = ANY(cvh);

  -- listings: raw copies that became extra rows keep their listing link
  FOR mv IN SELECT value FROM jsonb_array_elements(res->'moved_ids') LOOP
    SELECT lm || coalesce(jsonb_agg(jsonb_build_object('kind', 'row', 'id', l.id, 'old', l.source_row_id)), '[]'::jsonb) INTO lm
      FROM public.listings l WHERE l.user_id = p_user AND l.source_set_slug = p_base_slug AND l.source_row_id = mv->>'old';
    UPDATE public.listings SET source_row_id = mv->>'new'
     WHERE user_id = p_user AND source_set_slug = p_base_slug AND source_row_id = mv->>'old';
  END LOOP;
  -- listings that pointed at the HOF set itself
  SELECT lm || coalesce(jsonb_agg(jsonb_build_object('kind', 'set', 'id', l.id, 'old_set_id', l.set_id, 'old_slug', l.source_set_slug)), '[]'::jsonb) INTO lm
    FROM public.listings l WHERE l.user_id = p_user AND (l.set_id = hs.id OR l.source_set_slug = p_hof_slug);
  UPDATE public.listings SET
      set_id = CASE WHEN set_id = hs.id THEN bs.id ELSE set_id END,
      source_set_slug = CASE WHEN source_set_slug = p_hof_slug THEN p_base_slug ELSE source_set_slug END
   WHERE user_id = p_user AND (set_id = hs.id OR source_set_slug = p_hof_slug);

  INSERT INTO public.set_merge_backups (batch, user_id, slug, set_row) VALUES (p_batch, p_user, bs.slug, to_jsonb(bs));
  INSERT INTO public.set_merge_backups (batch, user_id, slug, set_row, cvh_ids, listing_moves)
    VALUES (p_batch, p_user, hs.slug, to_jsonb(hs), cvh, lm);

  SELECT coalesce(sum(public.hof_money(v->'Cost')), 0), coalesce(sum(public.hof_money(v->'Value')), 0) INTO t_cost, t_val
    FROM jsonb_array_elements(merged) v;
  UPDATE public.sets SET rows = merged, row_count = st.row_count, owned_count = st.owned_count, owned_pct = st.owned_pct,
         total_cost = t_cost, total_value = t_val, gain_loss = t_val - t_cost,
         updated_at = (extract(epoch FROM clock_timestamp()) * 1000)::bigint
   WHERE id = bs.id;
  DELETE FROM public.sets WHERE id = hs.id;
  RETURN rep;
END $$;

-- Put every set of a batch back exactly as backed up, and undo the value
-- history / listing re-pointing.
CREATE OR REPLACE FUNCTION public.hof_merge_restore(p_batch text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bk public.set_merge_backups; m jsonb; done text[] := '{}';
BEGIN
  FOR bk IN SELECT * FROM public.set_merge_backups WHERE batch = p_batch ORDER BY created_at, id LOOP
    -- update in place (a delete would null listings.set_id via its FK)
    UPDATE public.sets s SET rows = r.rows, row_count = r.row_count, owned_count = r.owned_count, owned_pct = r.owned_pct,
           total_cost = r.total_cost, total_value = r.total_value, gain_loss = r.gain_loss, updated_at = r.updated_at
      FROM jsonb_populate_record(NULL::public.sets, bk.set_row) r WHERE s.id = r.id;
    IF NOT FOUND THEN
      INSERT INTO public.sets SELECT (jsonb_populate_record(NULL::public.sets, bk.set_row)).*;
    END IF;
    UPDATE public.card_value_history SET set_slug = bk.slug WHERE id = ANY(bk.cvh_ids);
    FOR m IN SELECT value FROM jsonb_array_elements(bk.listing_moves) LOOP
      IF m->>'kind' = 'row' THEN
        UPDATE public.listings SET source_row_id = m->>'old' WHERE id = (m->>'id')::uuid;
      ELSE
        UPDATE public.listings SET set_id = (m->>'old_set_id')::uuid, source_set_slug = m->>'old_slug' WHERE id = (m->>'id')::uuid;
      END IF;
    END LOOP;
    done := done || bk.slug;
  END LOOP;
  RETURN jsonb_build_object('restored', to_jsonb(done));
END $$;

REVOKE EXECUTE ON FUNCTION public.hof_merge_apply(uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hof_merge_restore(text) FROM PUBLIC, anon, authenticated;
