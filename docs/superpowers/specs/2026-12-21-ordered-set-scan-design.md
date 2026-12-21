# Ordered set scan: design

Status: approved 2026-12-21, built. Step 1 of the Facebook sales automation work.

## Why
The seller wants to list set breaks of up to 100 cards per Facebook post. Cards
are scanned on a Ricoh fi-8170 in checklist order. Getting ~200 images onto the
right cards and into inventory has to be quick and hard to get wrong.

## Today (`app/listings/scan-from-set/page.tsx`)
- Matches files to cards by position, but cards are picked by clicking or
  "Select all visible"; there is no way to enter a number range.
- Defaults to "Fronts then Backs"; a duplex scanner outputs front/back pairs.
- One missing or extra image shifts every later card. The only fixes are
  reordering cards one step at a time or reloading files. Extra files do not
  block saving.
- Set rows are written once, after every upload. A failure part-way leaves no
  card updated.
- A row with `Owned = No` stays "No" after scanning.
- Draft listings are created without a grade and without the link back to the
  set row (`source_set_slug`, `source_card_number`, `source_row_id`).

## Goals
- 100 cards / 200 images in one batch.
- Choose cards by range with exceptions, e.g. `1-100` except `14, 37`.
- Fix a shift with one action at the point where it starts.
- One condition for the whole batch, with per-card override.

## Non-goals
AI card reading, AI grading, Facebook posting, pricing.

## Approaches
1. AI reads each card: any scan order works; per-card cost. Not chosen.
2. Checklist order, extending the existing page. **Chosen by the seller**:
   cards are already scanned in order, so there is no need to pay for reading.

## Design
1. **Pick cards:** set, then range plus exceptions; existing list still works
   for adjustments. Cards are taken in checklist order. Range selection includes
   cards not yet owned. Numbers not on the checklist are reported.
2. **Batch condition:** one raw grade from the existing `RAW_GRADES` ladder,
   applied to the set row and the draft listing. Override on any card. Existing
   grades on a row are kept unless the seller chooses to replace them; graded
   (slabbed) cards are never overwritten.
3. **Drop scans:** defaults to front/back pairs; the other mode remains.
4. **Check alignment:** grid of front image beside expected number and player.
   At any card: "no scan for this card" (later scans move down one card),
   "remove this scan" (later scans move up one), and swap front/back.
   Save is blocked until images and cards match exactly.
5. **Save:** upload a few cards at a time and write set rows in small groups,
   re-reading the set before each write. Show progress; failed cards can be
   retried without repeating finished ones. Sets Owned to Yes and, if selected,
   creates drafts linked to the set row. A retry must not duplicate a draft.

## Left to the builder (my calls)
- Pairing, range parsing and shifting go in a pure module with tests.
- Group size and upload concurrency.
