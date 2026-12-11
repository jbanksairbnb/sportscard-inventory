-- Tests for the HOF → base set merge functions. Run with execute_sql; each
-- block raises with the case name on a mismatch.

DO $$
BEGIN
  IF public.hof_money('"$1,234.50"') <> 1234.50 THEN RAISE EXCEPTION 'hof_money dollars'; END IF;
  IF public.hof_money('""') <> 0 THEN RAISE EXCEPTION 'hof_money blank'; END IF;
  IF public.hof_money('12') <> 12 THEN RAISE EXCEPTION 'hof_money number'; END IF;
  IF public.hof_money(NULL) <> 0 THEN RAISE EXCEPTION 'hof_money null'; END IF;
  IF public.hof_money('"N/A"') <> 0 THEN RAISE EXCEPTION 'hof_money junk'; END IF;
END $$;

DO $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.hof_slot_stats('[{"Card #":"1","Owned":"Yes"},{"Card #":"1","Owned":"Yes","Extra Copy":"Yes"},{"Card #":"2","Owned":"No"}]');
  IF s.row_count <> 2 OR s.owned_count <> 1 OR s.owned_pct <> 50 THEN RAISE EXCEPTION 'hof_slot_stats: %', row_to_json(s); END IF;
  SELECT * INTO s FROM public.hof_slot_stats('[{"Card #":" 52"},{"Card #":"52"},{"Card #":""},{"Card #":""}]');
  IF s.row_count <> 3 THEN RAISE EXCEPTION 'hof_slot_stats trim/blank: %', row_to_json(s); END IF;
  SELECT * INTO s FROM public.hof_slot_stats('[]');
  IF s.row_count <> 0 OR s.owned_pct <> 0 THEN RAISE EXCEPTION 'hof_slot_stats empty'; END IF;
END $$;

-- hof_only: graded copy fills the empty base slot
DO $$
DECLARE r jsonb; x jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"b1","Card #":"1","Player":"TED WILLIAMS","Owned":"No","Grade":"5","Value":"$0.00","Target Type":"Raw"}]',
    '[{"_id":"h1","Card #":"1","Player":"TED WILLIAMS","Owned":"Yes","Grading Company":"PSA","Grade":"6","Value":"$509.08","Cost":"$300"}]');
  x := r->'rows'->0;
  IF jsonb_array_length(r->'rows') <> 1 THEN RAISE EXCEPTION 'hof_only len'; END IF;
  IF x->>'_id' <> 'b1' OR x->>'Grade' <> '6' OR x->>'Value' <> '$509.08' OR x->>'Cost' <> '$300'
     OR x->>'Owned' <> 'Yes' OR x->>'HOF' <> 'Yes' OR x->>'Grading Company' <> 'PSA' OR x->>'Target Type' <> 'Raw'
  THEN RAISE EXCEPTION 'hof_only row: %', x; END IF;
  IF (r->'report'->'cases'->>'hof_only')::int <> 1 THEN RAISE EXCEPTION 'hof_only count'; END IF;
END $$;

-- base_only: raw copy stays, gets the graded target
DO $$
DECLARE r jsonb; x jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"b2","Card #":"2","Owned":"Yes","Raw Grade":"EX","Value":"$23.16"}]',
    '[{"_id":"h2","Card #":"2","Owned":"No","Target Type":"Graded","Target Condition - Low":"5"}]');
  x := r->'rows'->0;
  IF x->>'Raw Grade' <> 'EX' OR x->>'Target Type' <> 'Graded' OR x->>'Target Condition - Low' <> '5' OR x->>'HOF' <> 'Yes' OR x->>'_id' <> 'b2'
  THEN RAISE EXCEPTION 'base_only row: %', x; END IF;
  IF (r->'report'->'cases'->>'base_only')::int <> 1 THEN RAISE EXCEPTION 'base_only count'; END IF;
  -- an existing base target is kept
  r := public.hof_merge_rows(
    '[{"_id":"b2","Card #":"2","Owned":"Yes","Raw Grade":"EX","Target Type":"Raw","Target Condition - Low":"NM"}]',
    '[{"_id":"h2","Card #":"2","Owned":"No","Target Type":"Graded","Target Condition - Low":"5"}]');
  IF r->'rows'->0->>'Target Type' <> 'Raw' OR r->'rows'->0->>'Target Condition - Low' <> 'NM' THEN RAISE EXCEPTION 'base_only keeps target: %', r->'rows'->0; END IF;
END $$;

-- two_copies: slab fills the slot, raw becomes an extra copy right after it
DO $$
DECLARE r jsonb; s jsonb; e jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"b1","Card #":"1","Owned":"Yes","Raw Grade":"EX","Cost":"$10","Value":"$20","Image 1":"raw.jpg","Target Type":"Raw"},{"_id":"b9","Card #":"2","Owned":"No"}]',
    '[{"_id":"h1","Card #":"1","Owned":"Yes","Grading Company":"PSA","Grade":"6","Cost":"$300","Value":"$500"}]');
  IF jsonb_array_length(r->'rows') <> 3 THEN RAISE EXCEPTION 'two_copies len %', r->'rows'; END IF;
  s := r->'rows'->0; e := r->'rows'->1;
  IF s->>'_id' <> 'b1' OR s->>'Grade' <> '6' OR s->>'Cost' <> '$300' OR coalesce(s->>'Raw Grade','') <> '' OR coalesce(s->>'Image 1','') <> ''
  THEN RAISE EXCEPTION 'two_copies slot: %', s; END IF;
  IF e->>'Extra Copy' <> 'Yes' OR e->>'HOF' <> 'Yes' OR e->>'Raw Grade' <> 'EX' OR e->>'Cost' <> '$10' OR e->>'Image 1' <> 'raw.jpg'
     OR e->>'_id' = 'b1' OR coalesce(e->>'Target Type','') <> ''
  THEN RAISE EXCEPTION 'two_copies extra: %', e; END IF;
  IF r->'rows'->2->>'_id' <> 'b9' THEN RAISE EXCEPTION 'two_copies order'; END IF;
  IF r->'moved_ids' <> jsonb_build_array(jsonb_build_object('old','b1','new',e->>'_id')) THEN RAISE EXCEPTION 'two_copies moved %', r->'moved_ids'; END IF;
END $$;

-- same_slab: one row, HOF values win, differing base cost noted
DO $$
DECLARE r jsonb; x jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"b70","Card #":"70","Owned":"Yes","Grade":"8","Cost":"$50","Value":"$3.00","Notes":"centered"}]',
    '[{"_id":"h70","Card #":"70","Owned":"Yes","Grading Company":"PSA","Grade":"8","Cost":"$200","Value":"$554.00"}]');
  x := r->'rows'->0;
  IF jsonb_array_length(r->'rows') <> 1 OR x->>'_id' <> 'b70' OR x->>'Cost' <> '$200' OR x->>'Value' <> '$554.00'
     OR x->>'Grading Company' <> 'PSA' OR x->>'Notes' <> 'centered; Base-set cost was $50'
  THEN RAISE EXCEPTION 'same_slab row: %', x; END IF;
  IF (r->'report'->'removed_double_count'->>'value')::numeric <> 3 OR (r->'report'->'removed_double_count'->>'cost')::numeric <> 50
  THEN RAISE EXCEPTION 'same_slab removed %', r->'report'; END IF;
END $$;

-- same_slab: a base cost kept because the HOF row has none is not "removed"
DO $$
DECLARE r jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"b","Card #":"7","Owned":"Yes","Grade":"5","Cost":"$35","Value":"$10"}]',
    '[{"_id":"h","Card #":"7","Owned":"Yes","Grading Company":"PSA","Grade":"5","Value":"$40"}]');
  IF r->'rows'->0->>'Cost' <> '$35' THEN RAISE EXCEPTION 'same_slab keeps base cost %', r->'rows'->0; END IF;
  IF (r->'report'->'removed_double_count'->>'cost')::numeric <> 0 OR (r->'report'->'removed_double_count'->>'value')::numeric <> 10
  THEN RAISE EXCEPTION 'same_slab removed counts only dropped fields: %', r->'report'->'removed_double_count'; END IF;
END $$;

-- neither owned: targets merged
DO $$
DECLARE r jsonb;
BEGIN
  r := public.hof_merge_rows('[{"_id":"b3","Card #":"3","Owned":"No","Target Type":"Raw"}]',
                             '[{"_id":"h3","Card #":"3","Owned":"No","Target Type":"Graded","Target Condition - Low":"5"}]');
  IF r->'rows'->0->>'Target Type' <> 'Graded' OR r->'rows'->0->>'HOF' <> 'Yes' OR (r->'report'->'cases'->>'neither')::int <> 1
  THEN RAISE EXCEPTION 'neither: %', r; END IF;
END $$;

-- multi_base and no_base: HOF row kept and listed for review
DO $$
DECLARE r jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"a","Card #":"52","Owned":"Yes"},{"_id":"b","Card #":"52","Owned":"No"},{"_id":"c","Card #":"60"}]',
    '[{"_id":"h52","Card #":"52","Player":"BOB CLEMENTE","Owned":"Yes","Grade":"6"},{"Card #":"99","Player":"X","Owned":"Yes"}]');
  IF jsonb_array_length(r->'rows') <> 5 THEN RAISE EXCEPTION 'multi/no_base len %', r->'rows'; END IF;
  IF r->'rows'->2->>'_id' <> 'h52' OR r->'rows'->2->>'HOF' <> 'Yes' THEN RAISE EXCEPTION 'multi_base placement %', r->'rows'; END IF;
  IF r->'rows'->4->>'Card #' <> '99' OR coalesce(r->'rows'->4->>'_id','') = '' THEN RAISE EXCEPTION 'no_base appended %', r->'rows'->4; END IF;
  IF r->'report'->'review' <> '[{"card":"52","player":"BOB CLEMENTE","reason":"card # appears 2 times in base set"},{"card":"99","player":"X","reason":"not in base set"}]'::jsonb
  THEN RAISE EXCEPTION 'review %', r->'report'->'review'; END IF;
END $$;

-- multi_base with exactly one base row at the slab's grade: resolved
DO $$
DECLARE r jsonb;
BEGIN
  r := public.hof_merge_rows(
    '[{"_id":"a","Card #":"1","Owned":"Yes","Raw Grade":"EX","Cost":"$6","Value":"$591","Target Type":"Raw"},{"_id":"b","Card #":"1","Owned":"Yes","Grading Company":"PSA","Grade":"6","Cost":"$6","Value":"$591"},{"_id":"c","Card #":"2"}]',
    '[{"_id":"h","Card #":"1","Owned":"Yes","Grading Company":"PSA","Grade":"6","Cost":"$600","Value":"$750"}]');
  IF jsonb_array_length(r->'rows') <> 3 THEN RAISE EXCEPTION 'multi matched len %', r->'rows'; END IF;
  IF r->'rows'->0->>'_id' <> 'a' OR r->'rows'->0->>'Extra Copy' <> 'Yes' OR r->'rows'->0->>'HOF' <> 'Yes' OR r->'rows'->0->>'Target Type' <> '' THEN RAISE EXCEPTION 'raw -> extra %', r->'rows'->0; END IF;
  IF r->'rows'->1->>'_id' <> 'b' OR r->'rows'->1->>'Value' <> '$750' OR r->'rows'->1->>'Cost' <> '$600' OR r->'rows'->1->>'Notes' <> 'Base-set cost was $6' THEN RAISE EXCEPTION 'slab row %', r->'rows'->1; END IF;
  IF r->'report'->'review' <> '[]'::jsonb OR (r->'report'->'cases'->>'multi_resolved')::int <> 1 OR (r->'report'->'cases'->>'same_slab')::int <> 1 THEN RAISE EXCEPTION 'report %', r->'report'; END IF;
  IF (r->'report'->'removed_double_count'->>'value')::numeric <> 591 THEN RAISE EXCEPTION 'removed %', r->'report'; END IF;
  r := public.hof_merge_rows(
    '[{"_id":"a","Card #":"343","Owned":"No","Grading Company":"SGC","Grade":"6.5","Value":"$3"},{"_id":"b","Card #":"343","Owned":"No","Grading Company":"SGC","Grade":"6","Value":"$3"}]',
    '[{"_id":"h","Card #":"343","Owned":"Yes","Grading Company":"SGC","Grade":"6.5","Cost":"$201","Value":"$242.50"}]');
  IF jsonb_array_length(r->'rows') <> 1 OR r->'rows'->0->>'_id' <> 'a' OR r->'rows'->0->>'Owned' <> 'Yes' OR r->'rows'->0->>'Cost' <> '$201' THEN RAISE EXCEPTION 'cepeda %', r->'rows'; END IF;
  r := public.hof_merge_rows(
    '[{"_id":"a","Card #":"52","Owned":"No","Grading Company":"PSA","Grade":"6","Value":"$3"},{"_id":"b","Card #":"52","Owned":"Yes","Raw Grade":"EX","Cost":"$200","Value":"$300"}]',
    '[{"_id":"h","Card #":"52","Owned":"Yes","Grading Company":"PSA","Grade":"6","Cost":"$588","Value":"$806.40"}]');
  IF jsonb_array_length(r->'rows') <> 2 OR r->'rows'->0->>'Value' <> '$806.40' OR r->'rows'->1->>'Extra Copy' <> 'Yes' OR r->'rows'->1->>'Value' <> '$300' THEN RAISE EXCEPTION 'clemente %', r->'rows'; END IF;
END $$;

-- card numbers match trimmed and case-insensitive
DO $$
DECLARE r jsonb;
BEGIN
  r := public.hof_merge_rows('[{"_id":"b","Card #":"52","Owned":"No"}]', '[{"Card #":" 52 ","Owned":"Yes","Grade":"6"}]');
  IF jsonb_array_length(r->'rows') <> 1 OR r->'rows'->0->>'Grade' <> '6' THEN RAISE EXCEPTION 'trim match %', r; END IF;
END $$;

SELECT 'all hof_merge_rows tests passed' AS result;

-- Round trip on throwaway copies of the owner's 1958 sets: dry run changes
-- nothing, apply merges + deletes the HOF copy, a second apply is skipped,
-- restore puts both back exactly, then the copies are removed.
DO $$
DECLARE
  owner uuid := '26ecfa33-f114-44d2-a93e-c1d5f96cd944';
  rep jsonb; pre_b jsonb; pre_h jsonb; post jsonb; st record;
BEGIN
  INSERT INTO public.sets SELECT (jsonb_populate_record(NULL::public.sets,
    to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'slug', 'zz-hoftest-base', 'share_token', NULL, 'public_enabled', false))).*
    FROM public.sets s WHERE s.user_id = owner AND s.slug = '1958-topps-base-set';
  INSERT INTO public.sets SELECT (jsonb_populate_record(NULL::public.sets,
    to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'slug', 'zz-hoftest-hof', 'share_token', NULL, 'public_enabled', false))).*
    FROM public.sets s WHERE s.user_id = owner AND s.slug = '1958-topps-graded-hall-of-famers';
  SELECT to_jsonb(s) INTO pre_b FROM public.sets s WHERE user_id = owner AND slug = 'zz-hoftest-base';
  SELECT to_jsonb(s) INTO pre_h FROM public.sets s WHERE user_id = owner AND slug = 'zz-hoftest-hof';

  rep := public.hof_merge_apply(owner, 'zz-hoftest-hof', 'zz-hoftest-base', 'zz-test', true);
  IF (rep->'cases'->>'hof_only')::int <> 32 OR (rep->'cases'->>'base_only')::int <> 16 THEN RAISE EXCEPTION 'dry run cases %', rep->'cases'; END IF;
  IF (SELECT to_jsonb(s) FROM public.sets s WHERE user_id = owner AND slug = 'zz-hoftest-base') <> pre_b
     OR NOT EXISTS (SELECT 1 FROM public.sets WHERE user_id = owner AND slug = 'zz-hoftest-hof')
     OR EXISTS (SELECT 1 FROM public.set_merge_backups WHERE batch = 'zz-test')
  THEN RAISE EXCEPTION 'dry run wrote something'; END IF;

  rep := public.hof_merge_apply(owner, 'zz-hoftest-hof', 'zz-hoftest-base', 'zz-test', false);
  IF EXISTS (SELECT 1 FROM public.sets WHERE user_id = owner AND slug = 'zz-hoftest-hof') THEN RAISE EXCEPTION 'hof copy not deleted'; END IF;
  SELECT rows INTO post FROM public.sets WHERE user_id = owner AND slug = 'zz-hoftest-base';
  SELECT * INTO st FROM public.hof_slot_stats(post);
  IF (SELECT row_count FROM public.sets WHERE user_id = owner AND slug = 'zz-hoftest-base') <> st.row_count
     OR st.row_count <> (SELECT count(DISTINCT lower(btrim(v->>'Card #'))) FROM jsonb_array_elements(post) v WHERE coalesce(v->>'Extra Copy','') <> 'Yes')
  THEN RAISE EXCEPTION 'row_count %', st; END IF;
  IF (SELECT count(*) FROM public.set_merge_backups WHERE batch = 'zz-test') <> 2 THEN RAISE EXCEPTION 'backups'; END IF;
  IF public.hof_merge_apply(owner, 'zz-hoftest-hof', 'zz-hoftest-base', 'zz-test2', false) <> '{"skipped":"hof set not found"}'::jsonb
  THEN RAISE EXCEPTION 'second apply not skipped'; END IF;

  PERFORM public.hof_merge_restore('zz-test');
  IF (SELECT to_jsonb(s) FROM public.sets s WHERE user_id = owner AND slug = 'zz-hoftest-base') <> pre_b THEN RAISE EXCEPTION 'base not restored'; END IF;
  IF (SELECT to_jsonb(s) FROM public.sets s WHERE user_id = owner AND slug = 'zz-hoftest-hof') <> pre_h THEN RAISE EXCEPTION 'hof not restored'; END IF;

  DELETE FROM public.sets WHERE user_id = owner AND slug IN ('zz-hoftest-base', 'zz-hoftest-hof');
  DELETE FROM public.set_merge_backups WHERE batch LIKE 'zz-test%';
END $$;

SELECT 'hof_merge_apply round trip passed' AS result;
