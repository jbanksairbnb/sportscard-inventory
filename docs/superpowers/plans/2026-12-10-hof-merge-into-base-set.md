# Merge Graded HOF Sets into Base Sets — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One set per Topps year holds every copy of every card, with a Hall of Fame tag, an "extra copy" flag, a Graded HOF view, and completion that counts each card number once. The owner's 15 Graded HOF sets are merged in and removed, with full backups.

**Architecture:** App rules live in one pure module, `lib/setSlots.ts`, used by every place that computes completion or filters wants. The data merge runs in Postgres as SQL functions, because this session reaches the database only through the Supabase connector (`execute_sql` / `apply_migration`, project `lbidehwuexiwxmnkzigo`) and has no service-role key. A pure `hof_merge_rows(base, hof)` function does the row merge. `hof_merge_apply(...)` backs up the sets, writes the result, re-points value history and listings, and deletes the HOF set. `hof_merge_restore(batch)` undoes a batch.

**Tech Stack:** Next.js 16 / React / TypeScript, Supabase Postgres (plpgsql), Node 22 built-in test runner (`node --test`, native type stripping).

**Spec:** `docs/superpowers/specs/2026-12-10-hof-merge-into-base-set-design.md`

## Global Constraints

- Owner user id: `26ecfa33-f114-44d2-a93e-c1d5f96cd944`. No other user's sets are touched.
- Row flags are stored in the set row JSON as `"HOF": "Yes"` and `"Extra Copy": "Yes"` (empty or missing means no).
- Completion: slots = distinct non-empty `Card #` across rows that are not extra copies (a row with an empty `Card #` is its own slot). A slot is owned if any non-extra row in it has `Owned = "Yes"`. `row_count` = slots, `owned_count` = owned slots, `owned_pct` = owned/slots×100 (0 when no slots).
- `total_cost` and `total_value` still sum every row, extras included (same as `computeFinancials` today).
- A HOF row with no target counts as met by any graded copy. A graded copy has a non-empty `Grading Company`.
- Nothing is written to the owner's real sets before the owner has read the dry-run report (Task 6 gate).
- Year pairs (HOF slug → base slug): 1954 `1954-topps-hall-of-fame-graded`→`1954-topps-base-set`; 1956 `1956-topps-graded-hall-of-famers`→`1956-topps-base-set`; 1957 `1957-topps-hall-of-fame-graded`→`1957-topps-base-set`; 1958, 1959, 1960, 1961, 1963, 1964, 1967, 1973, 1975, 1978 `YYYY-topps-graded-hall-of-famers`→`YYYY-topps-base-set`; 1974 `1940-play-ball-1940-play-ball-set`→`1974-topps-base-set`; 1979 `1979-topps-hall-of-fame-graded`→`1979-topps-base-set`.

## Review Focus

1. **Card # spelled differently between sets** (`"52"` vs `" 52"`, `"52A"`). Trim both sides before matching, and compare case-insensitively. Test in Task 4.
2. **Money stored as `"$1,234.50"`, `""` or a number.** Parse the same way as `toNumber` in `app/set/[slug]/page.tsx` (strip `$` and `,`, blank → 0). Tests in Tasks 1 and 4.
3. **An HOF card number appearing on more than one base row.** The HOF row must still survive: append it with `HOF: Yes` and list it for review, never drop it. Test in Task 4.
4. **Apply run twice on the same year.** The second call finds no HOF set and must return `{"skipped":"hof set not found"}` without changing anything. Test in Task 5.
5. **A grade stored as `"PSA 6"` or `"6.5"` against a target low of `"5"`.** Numeric compare after stripping a company prefix; a grade that can't be read doesn't meet the target. Test in Task 1.

---

### Task 1: `lib/setSlots.ts` and a test runner

**Files:**
- Create: `lib/setSlots.ts`, `lib/setSlots.test.ts`
- Modify: `tsconfig.json` (add `"allowImportingTsExtensions": true` to compilerOptions; noEmit is already true), `package.json` (add `"test": "node --test lib/*.test.ts"`)

**Interfaces:**
- Produces:
  - `type SetRow = Record<string, unknown>`
  - `isExtraCopy(row: SetRow): boolean`. `String(row['Extra Copy'] ?? '') === 'Yes'`
  - `isHof(row: SetRow): boolean`. `String(row['HOF'] ?? '') === 'Yes'`
  - `slotKey(row: SetRow, index: number): string`. Trimmed, lower-cased `Card #`; `#row-${index}` when empty
  - `computeSetCompletion(rows: SetRow[]): { rowCount: number; ownedCount: number; ownedPct: number }`
  - `gradeNumber(grade: unknown): number | null`. Strips a leading company word (`"PSA 6"`→6); `"6.5"`→6.5; else null
  - `meetsGradedTarget(copy: SetRow, target: SetRow): boolean`. Copy is graded, and if `target['Target Condition - Low']` is set, `gradeNumber(copy.Grade) >= gradeNumber(low)`, and if `target['Target Grading Companies']` is set (comma-separated), the copy's company is in it
  - `gradedHofNeeds(rows: SetRow[]): Set<string>`. slotKeys of HOF slots where no non-extra row in the slot meets the target of the slot's HOF row (the first non-extra HOF row)

- [ ] **Step 1: Write the failing tests** in `lib/setSlots.test.ts` (`import test from 'node:test'; import assert from 'node:assert/strict'; import {...} from './setSlots.ts'`):
  - `completion counts distinct card numbers`: rows `[{Card#:'1',Owned:'Yes'},{Card#:'1',Owned:'Yes','Extra Copy':'Yes'},{Card#:'2',Owned:'No'}]` → `{rowCount:2, ownedCount:1, ownedPct:50}`
  - `extra copy alone does not own a slot`: `[{Card#:'3',Owned:'No'},{Card#:'3',Owned:'Yes','Extra Copy':'Yes'}]` → ownedCount 0
  - `card numbers match trimmed and case-insensitive`: `'52'` and `' 52 '` are one slot; `'t1'` and `'T1'` are one slot
  - `blank card numbers are separate slots`: two rows with `Card #: ''` → rowCount 2
  - `empty rows`: `[]` → `{rowCount:0, ownedCount:0, ownedPct:0}`
  - `gradeNumber`: `'PSA 6'`→6, `'6.5'`→6.5, `'8'`→8, `'EX'`→null, `''`→null
  - `meetsGradedTarget`: copy `{Grading Company:'PSA',Grade:'6'}` vs target low `'5'` → true; vs low `'7'` → false; raw copy `{Raw Grade:'EX'}` → false; graded copy vs target with no low → true; companies `'SGC, BGS'` with PSA copy → false
  - `gradedHofNeeds`: rows `[{Card#:'2',HOF:'Yes',Owned:'Yes','Raw Grade':'EX','Target Condition - Low':'5'},{Card#:'1',HOF:'Yes',Owned:'Yes','Grading Company':'PSA',Grade:'6','Target Condition - Low':'5'},{Card#:'7',Owned:'No'}]` → `Set{'2'}`
  - `an extra graded copy does not satisfy the slot`: slot `'5'` HOF raw owned + extra-copy PSA 8 → `'5'` in needs

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, cannot find module `./setSlots.ts`.
- [ ] **Step 3: Implement** the Produces list in `lib/setSlots.ts`. It must not import anything (it's loaded by plain Node).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all tests pass, typecheck clean.
- [ ] **Step 5: Commit** `feat: setSlots helpers for slot-based completion and graded HOF needs`

### Task 2: Use slot completion everywhere, and skip extra copies in wants

**Files (modify):**
- `app/set/[slug]/page.tsx`: `computeOwnedStats` (≈line 100) returns `computeSetCompletion(rows)`; both saves (≈844, ≈2002) write `row_count: rowCount` instead of `theRows.length` / `rows.length`
- `app/home/page.tsx` ≈580–587, `app/home/Saved/page.tsx` ≈552–559, `app/set/new/page.tsx` ≈345, `app/fb-claim-sales/[id]/page.tsx` ≈504, `app/fb-auctions/new/page.tsx` ≈257, `app/fb-auctions/[id]/page.tsx` ≈401, `app/listings/scan-multi-card/page.tsx` ≈297, `lib/inventory.ts` ≈177 and ≈245: compute `owned_count`/`owned_pct` (and `row_count` where written) from `computeSetCompletion`
- `app/l/[id]/page.tsx` ≈179: fallback uses `computeSetCompletion(rows).ownedCount`
- `app/api/feed/ebay-hits/route.ts` ≈515: `if (isExtraCopy(row)) continue` at the top of the row loop
- `app/set/[slug]/page.tsx` needed-list export (≈1284): exclude extra copies

**Interfaces:**
- Consumes: `computeSetCompletion`, `isExtraCopy` from Task 1 (import as `@/lib/setSlots`)

- [ ] **Step 1:** `grep -rn "=== 'Yes').length\|=== \"Yes\").length\|owned_count:" app lib components` and list every hit. Each one must be one of the files above or be read-only display of the stored column. Add any missed writer to this task.
- [ ] **Step 2:** Make the edits above.
- [ ] **Step 3: Run** `npm run typecheck && npm run lint && npm test`. Expected: clean.
- [ ] **Step 4:** Re-run the grep from Step 1. Expected: no completion is computed from raw `rows.length` / Owned counts outside `lib/setSlots.ts`.
- [ ] **Step 5: Commit** `feat: completion counts each card number once; extra copies skip wants`

### Task 3: Set page: HOF and Extra Copy columns, Graded HOF and Extras views

**Files:**
- Modify: `app/set/[slug]/page.tsx`

**Interfaces:**
- Consumes: `isHof`, `isExtraCopy`, `gradedHofNeeds`, `slotKey` from Task 1

- [ ] **Step 1:** Add `"HOF"` and `"Extra Copy"` to `EXPECTED_HEADERS` after `"Owned"`. Render each as a checkbox cell that writes `"Yes"` / `""` through the existing `onChangeCell`.
- [ ] **Step 2:** Replace `showNeededOnly: boolean` with `view: 'all' | 'needed' | 'gradedHof' | 'extras'`, rendered as four pills where the "Show Needed Only" button is (≈1552), in the existing `btn btn-sm` primary/ghost style. Labels: `All`, `Needed`, `Graded HOF needed (N)`, `Extra copies (N)`. Hide the last two pills when their count is 0.
  - `needed`: not owned and not extra
  - `gradedHof`: `isHof(row) && !isExtraCopy(row) && needs.has(slotKey(row, idx))`, where `needs = gradedHofNeeds(rows)`
  - `extras`: `isExtraCopy(row)`
- [ ] **Step 3: Run** `npm run typecheck && npm run lint`. Expected: clean.
- [ ] **Step 4:** The set page needs a signed-in owner, which this session doesn't have, so the UI can't be exercised here. The pill filters are thin wrappers over `gradedHofNeeds` and `isExtraCopy` (tested in Task 1). Report "UI checked by typecheck/lint only; owner to check after deploy". Don't claim a visual check.
- [ ] **Step 5: Commit** `feat: set page HOF/extra-copy columns and Graded HOF view`

### Task 4: SQL: backups table, `hof_slot_stats`, `hof_merge_rows`

**Files:**
- Create: `supabase/migrations/20261210_hof_merge.sql`, `supabase/tests/hof_merge_rows_test.sql`

**Interfaces:**
- Produces:
  - table `public.set_merge_backups(id uuid pk default gen_random_uuid(), batch text not null, user_id uuid not null, slug text not null, set_row jsonb not null, cvh_ids uuid[] not null default '{}', listing_moves jsonb not null default '[]', created_at timestamptz default now())`, RLS on with no policies (service role / SQL only)
  - `public.hof_money(v jsonb) returns numeric`. Strips `$` and `,`; blank or unparseable → 0
  - `public.hof_slot_stats(rows jsonb) returns table(row_count int, owned_count int, owned_pct float8)`. Same rule as `computeSetCompletion`
  - `public.hof_merge_rows(base jsonb, hof jsonb) returns jsonb` → `{"rows": [...], "moved_ids": [{"old": id, "new": id}], "report": {"cases": {case: n}, "review": [{"card": "52", "player": "...", "reason": "..."}], "removed_double_count": {"value": n, "cost": n}}}`. Immutable, no table access

**Merge rules** (match on lower(trim(`Card #`)); fields that hold a copy = `Owned, Graded, Raw Grade, Grading Company, Grade, Cost, Value, Sale Price, Date Purchased, Purchased From, Upload Image(s), Image 1, Image 2, Tag #`; target fields = `Target Type, Target Condition - Low, Target Condition - High, Target Grading Companies, Target Price`; "non-empty" = not null and not `""`):

| Case key | When | Result |
|---|---|---|
| `hof_only` | HOF owned, one base row, base not owned | Base row with its copy fields replaced wholesale by the HOF row's copy fields; target fields from HOF where non-empty, else base; Notes and Description kept from base unless empty; `HOF: Yes`; base `_id` kept |
| `base_only` | HOF not owned, base owned | Base row + `HOF: Yes`; if all base target fields are empty, copy HOF's non-empty target fields |
| `two_copies` | Both owned, and base `Grade` is empty or differs from HOF `Grade` | Slot row as in `hof_only`. Plus the original base row appended with a new `_id` (`gen_random_uuid()::text`), `Extra Copy: Yes`, `HOF: Yes`, target fields cleared; record `{old: base _id, new: new id}` in `moved_ids` |
| `same_slab` | Both owned, base `Grade` non-empty and equal to HOF `Grade` | Base row overlaid with every non-empty HOF field; `HOF: Yes`; if both costs are non-empty and differ, append `Base-set cost was <base Cost>` to Notes (with `; ` if Notes is non-empty); add the base row's Value and Cost to `removed_double_count` |
| `neither` | Neither owned | Base row + `HOF: Yes` + HOF's non-empty target fields |
| `multi_base` | More than one base row for the card # | Base rows untouched; HOF row appended as-is (keep its `_id`, add one if missing) with `HOF: Yes`; add to `review` with reason `card # appears N times in base set` |
| `no_base` | No base row | HOF row appended with `HOF: Yes`; add to `review` with reason `not in base set` |

Cases are checked in this order: `no_base`, `multi_base`, then by ownership. Rows stay in base order, and appended rows go after their slot's last row.

- [ ] **Step 1: Write** `supabase/tests/hof_merge_rows_test.sql`: one `DO $$ ... $$` block per case above, plus: Card # `' 52'` vs `'52'` matches; `hof_money('"$1,234.50"')` = 1234.50, `hof_money('""')` = 0, `hof_money('12')` = 12; `hof_slot_stats` on the same rows as the Task 1 completion test returns (2, 1, 50). Each block raises an exception with the case name on mismatch, and the file ends with `select 'all hof_merge_rows tests passed'`.
- [ ] **Step 2: Run** the test file with `execute_sql`. Expected: error `function hof_merge_rows does not exist`.
- [ ] **Step 3:** Write the migration and apply it with `apply_migration` (name `hof_merge`). It only creates the table and functions; no data changes.
- [ ] **Step 4: Run** the test file again. Expected: `all hof_merge_rows tests passed`.
- [ ] **Step 5: Commit** `feat: SQL row merge for HOF sets into base sets`

### Task 5: SQL: `hof_merge_apply` and `hof_merge_restore`

**Files:**
- Modify: `supabase/migrations/20261210_hof_merge.sql` (append), `supabase/tests/hof_merge_rows_test.sql` (append the round-trip test)

**Interfaces:**
- Consumes: `hof_merge_rows`, `hof_slot_stats`, `hof_money`, `set_merge_backups` (Task 4)
- Produces:
  - `public.hof_merge_apply(p_user uuid, p_hof_slug text, p_base_slug text, p_batch text, p_dry_run boolean) returns jsonb`. The report from `hof_merge_rows`, plus `year`, `before: {total_value, total_cost, owned_count}` (sum of owned rows' Value/Cost across both sets, base owned_count) and `after: {...}` (merged set). The function is `security definer` with `set search_path = public`, and execute is revoked from `anon` and `authenticated`.
    - When the HOF set is missing: `{"skipped": "hof set not found"}` and no writes
    - When not a dry run, in one transaction: insert backups of both whole `sets` rows (`to_jsonb(s)`); update the base set's `rows`, `row_count`/`owned_count`/`owned_pct` from `hof_slot_stats`, `total_cost`/`total_value` (sum `hof_money` over all rows), `gain_loss` = value − cost, `updated_at` = epoch ms; update `card_value_history set set_slug = base where user_id = p_user and set_slug = hof`, storing those ids in the HOF backup's `cvh_ids`; update `listings set source_row_id = new where source_set_slug = base and source_row_id = old` for each moved id, storing the moves in `listing_moves`; delete the HOF set
  - `public.hof_merge_restore(p_batch text) returns jsonb`. Puts both sets back from `set_row` (upsert by `id`), sets `card_value_history.set_slug` back to the HOF slug for `cvh_ids`, reverses `listing_moves`, and returns `{restored: [slugs]}`

- [ ] **Step 1: Write the round-trip test** (appended): copy the owner's 1958 base and HOF sets to new rows with slugs `zz-hoftest-base` / `zz-hoftest-hof` (new ids). Dry run → assert `cases.hof_only = 29`, `cases.base_only = 16` and that nothing changed. Apply with batch `zz-test` → assert the HOF copy is gone, the base copy's `row_count` equals the distinct card numbers, and calling apply again returns `skipped`. Restore → assert both sets equal their pre-apply JSON. Then delete both test sets and the `zz-test` backups. (The counts come from the case query in the spec's research; if they differ, stop and report rather than editing the expected numbers.)
- [ ] **Step 2: Run** it. Expected: fails, `hof_merge_apply` does not exist.
- [ ] **Step 3:** Append the functions to the migration and apply them with `apply_migration` (name `hof_merge_apply`).
- [ ] **Step 4: Run** the test. Expected: passes, and `select count(*) from sets where slug like 'zz-hoftest%'` = 0.
- [ ] **Step 5: Commit** `feat: SQL apply/restore for HOF merge with full backups`

### Task 6: Dry run for all 15 years → owner review (GATE)

- [ ] **Step 1:** Call `hof_merge_apply(owner, hof, base, 'dry', true)` for each pair in Global Constraints.
- [ ] **Step 2:** Write `/tmp/claude-0/s/234796781257/scratchpad/hof-merge-dry-run.md`. It holds the per-year case counts, before→after value/cost/completion, all `review` rows, and the total removed double count (expected ≈ $2,380 value / ≈ $1,380 cost). It stays out of the repo because it contains collection data.
- [ ] **Step 3:** Send it to the owner and **stop**. Ask: approve applying all 15 years? Also ask whether the Task 1–3 app changes are deployed. Until they are, the live app recomputes completion the old way on save (extra copies counted), and that corrects itself on the first save after deploy.

### Task 7: Apply and verify (only after the owner approves Task 6)

- [ ] **Step 1:** Call `hof_merge_apply(owner, hof, base, 'hof-merge-2026-12-10', false)` for each pair, one call per year. Stop at the first error and report it.
- [ ] **Step 2: Verify:** no sets remain for the 15 HOF slugs; `select count(*) from card_value_history where user_id = owner and set_slug in (<15 hof slugs>)` = 0; `set_merge_backups where batch = 'hof-merge-2026-12-10'` has 30 rows; the sum of `total_value` over the 15 base sets equals the dry run's summed `after.total_value`.
- [ ] **Step 3:** Tell the owner: what was merged, the review list to resolve by hand, that past months restate on their next visit to Collection Value, and that `select hof_merge_restore('hof-merge-2026-12-10')` undoes it.
