-- Evaluate auth.uid() / auth.jwt() / auth.role() once per query in RLS
-- policies instead of once per row.
--
-- Supabase's performance advisor (auth_rls_initplan) flagged 55 policies in
-- public that call auth.<fn>() directly. Wrapping the call in a scalar
-- sub-select, (select auth.uid()), lets Postgres run it once as an initPlan
-- and reuse the value for every row. The result is the same; only the cost
-- changes. See
-- https://supabase.com/docs/guides/database/postgres/row-level-security#call-functions-with-select
--
-- Rewrites each policy's USING / WITH CHECK expression in place with
-- ALTER POLICY, so roles, command and permissive/restrictive stay as they
-- are. Calls that are already wrapped are left alone, so this is safe to
-- re-run.

do $$
declare
  p record;
  new_qual text;
  new_check text;
  stmt text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') || coalesce(with_check, '')) ~ 'auth\.(uid|jwt|role)\(\)'
  loop
    -- Temporarily mark calls that are already wrapped, wrap the rest, then
    -- restore the marked ones.
    new_qual := p.qual;
    new_check := p.with_check;
    if new_qual is not null then
      new_qual := regexp_replace(new_qual, '\(\s*SELECT auth\.(uid|jwt|role)\(\)', '(SELECT auth.\1__wrapped()', 'gi');
      new_qual := regexp_replace(new_qual, 'auth\.(uid|jwt|role)\(\)', '(select auth.\1())', 'g');
      new_qual := regexp_replace(new_qual, 'auth\.(uid|jwt|role)__wrapped\(\)', 'auth.\1()', 'g');
    end if;
    if new_check is not null then
      new_check := regexp_replace(new_check, '\(\s*SELECT auth\.(uid|jwt|role)\(\)', '(SELECT auth.\1__wrapped()', 'gi');
      new_check := regexp_replace(new_check, 'auth\.(uid|jwt|role)\(\)', '(select auth.\1())', 'g');
      new_check := regexp_replace(new_check, 'auth\.(uid|jwt|role)__wrapped\(\)', 'auth.\1()', 'g');
    end if;

    if new_qual is not distinct from p.qual and new_check is not distinct from p.with_check then
      continue;
    end if;

    stmt := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if new_qual is not null then
      stmt := stmt || format(' using (%s)', new_qual);
    end if;
    if new_check is not null then
      stmt := stmt || format(' with check (%s)', new_check);
    end if;
    execute stmt;
  end loop;
end
$$;
