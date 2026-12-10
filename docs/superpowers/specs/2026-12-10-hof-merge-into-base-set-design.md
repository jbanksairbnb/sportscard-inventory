# Merge Graded Hall of Famer sets into their base sets

Date: 2026-12-10

## Intent

Today each Topps year is split into two sets: "YYYY Topps — Base Set" and
"YYYY Topps — Graded Hall of Famers". The same card number lives in both,
tracked separately. That understates base-set completion (Ted Williams #1
'58 is "not owned" in the base set though a PSA 6 sits in the HOF set),
hides which HOFers still need a slab (you have to compare two sets), and
splits value between two places.

The owner wants **one set per year** ("1958 Topps") that holds everything,
with a way to **see which Hall of Famers still need a graded copy**.
A graded copy fills the card's slot in the set.

## Goals

- One set per year holds every card the owner has, raw and graded.
- A "Graded HOF" view: the HOF cards in the set that have no graded copy at
  the owner's target yet.
- Set completion counts each card number once.
- Merging loses nothing: cost, value, grade, purchase info, images, notes,
  tag #, targets and value history all carry over.

## Non-goals

- The 1962 / 1968 "base set w/ graded" sets, the 1965 / 1970 "for sale"
  sets, and other users' sets. (A later pass can reuse the same merge.)
- A built-in HOF master list for creating new sets (the tag comes from the
  existing HOF sets; the owner can toggle it by hand).

## Anti-goals

- Any cost, value or purchase detail silently dropped.
- Raw copies inflating completion, or a slab and a raw copy sharing one
  value history.
- Changing anything before the owner has read the dry-run report, or
  deleting a set without a full backup of its rows.

## Approaches considered

1. **One row per copy + HOF tag (picked).** Each physical card is a row. A
   card number can have a slot row plus "extra copy" rows. Completion counts
   distinct card numbers; values add per copy. Fits the data: ~300 cards
   are owned as both a raw copy and a slab, each with its own cost.
2. One row per card with extra graded columns. Simpler to look at, but two
   costs and two values in one row break totals and value history.
3. Keep two sets and link them in a combined view. Least work, but not one
   set.

## Data model (additions to set row JSON)

- `HOF`: `"Yes"` or empty. Marks a Hall of Famer card.
- `Extra Copy`: `"Yes"` or empty. An owned copy that does not fill the slot.
  It counts toward cost and value and is excluded from completion and wants.
- The graded HOF target uses the existing `Target Type` / `Target Condition -
  Low` / `- High` / `Target Grading Companies` fields.

Owner decision: once a slab fills the slot, the raw copy **stays in the set
as an extra copy** (not moved to a separate set). It can be filtered to and
sold later.

## Merge rules (per year, owner user only)

Pairs (HOF set → base set): 1954, 1956, 1957, 1958, 1959, 1960, 1961, 1963,
1964, 1967, 1973, 1974 (HOF set's slug is `1940-play-ball-1940-play-ball-set`,
title "1974 Topps — Graded Hall of Famers"), 1975, 1978, 1979.

For each HOF row, find the base rows with the same `Card #`:

| Case | ≈Count | Result |
|---|---|---|
| HOF owned, base not owned | 130 | Overwrite the base row's fields with the HOF row's non-empty fields; keep the base `_id`. Tag HOF. |
| HOF not owned, base owned (raw) | 450 | Keep the base row. Tag HOF. Copy the HOF row's target fields onto it if it has none. |
| Both owned, different copies (base raw / different grade) | 300 | The HOF slab becomes the slot: write its fields into the base row. Append the original base row as a new row with a fresh `_id`, `Extra Copy: Yes`, `HOF: Yes`. |
| Both owned, same grade + company (same slab twice) | 20 | One row. HOF values win, base fills blanks. If costs differ, append "Base-set cost was $X" to Notes. |
| Neither owned | 10 | Merge targets onto the base row; tag HOF. |
| Multiple base rows for the card # | 12 | Not merged automatically; listed in the report for the owner. |
| No base row | 0 | (none found) Would be appended as a new row. |

Fields not in the base row's columns (e.g. `Description`, `Image 1`/`Image 2`)
are added to the set's columns, so nothing is hidden.

**Listings:** any `listings.source_row_id` that pointed at a base row now
moved to an extra-copy row gets the new `_id`. HOF-sourced listings: none
exist today.

**Value history:** re-point `card_value_history.set_slug` from each HOF slug
to the base slug (~1,360 rows). Rows keep their grade, so slab and raw
histories stay separate.

**Old HOF sets:** removed at apply time, after their full rows are backed
up (see Historical collection value).

**Safety:** before writing, store a JSON backup of every affected set's
`rows` (base and HOF) in a backup table. Dry run first: produce a per-year
report (counts per case, the manual-review list) for the owner to read.
Then apply. One year can be rolled back from the backup.

## App changes

- **Completion** (`computeOwnedStats` in `app/set/[slug]/page.tsx` and every
  other place that counts owned/total for a set: home, saved views,
  showcase, set view, profile): count distinct card numbers among
  non-extra rows. Put this in one shared helper in `lib/inventory.ts`.
- **Wants / needed lists, eBay/auction hit feeds:** skip extra-copy rows.
  Owned rows below target already count as wants, so a raw HOF row with a
  graded target already shows up.
- **Set page:** a "Graded HOF" filter (HOF rows whose slot has no graded copy
  at target) and an "Extra copies" filter. Show HOF and Extra Copy as
  columns that can be edited.
- **Value and cost totals:** unchanged (all rows count).

## Historical collection value

The owner wants past monthly values restated consistently, with double
counting removed, not left as a stale split.

How snapshots work today: months with `source = 'reconstructed'` (Sep–Nov
2026 for this owner) are rebuilt on every visit to /collection-value from
`card_value_history` against the cards owned today; the current month is
`live`. No `month_end` snapshots exist for this owner yet. A card's history
is matched on `set_slug | card key (year, brand, number, grade/company or
raw grade)`.

So restating needs no separate step: once rows are merged and
`card_value_history.set_slug` is re-pointed to the base slug, the next visit
rebuilds Sep–Dec against the merged sets. Expected effect: the 19 slabs entered
twice drop out (≈ $2,380 value, ≈ $1,380 cost); the ~318 raw-plus-slab pairs
are real cards and stay. The dry-run report shows before/after current totals per year;
past months move by the same removed cards when next rebuilt.

Any `month_end` snapshot (written by the monthly cron) is kept as recorded
and not rewritten; none exist for this owner today. If the merge runs after
the Jan 1 cron, rerun that month with `?month=2026-12` after the merge.

Because the value page counts every set, the old HOF sets must leave the
collection at the same moment their rows land in the base sets, or each slab
counts twice. **Owner approved (2026-12-10):** the apply
step deletes the old HOF sets right after backing up their full rows; a year
can be restored from the backup.

## Calls made without the owner (check these)

- A HOF row with no target counts as met by any graded copy.
- Past monthly collection-value snapshots keep their old per-set split;
  totals are unaffected, and new snapshots show the merged sets.
- The merge runs only on the owner's account (the user id that owns all
  15 HOF sets).

## Left to the builder

- How the filters look on the set page (follow the existing filter pills).
- The backup table's name and shape.
- Whether the merge runs as a one-off script or an admin route (script is
  fine: one owner, one run).
