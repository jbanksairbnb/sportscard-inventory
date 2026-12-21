# Ordered Set Scan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scan 100 cards (200 images) in checklist order onto a set, fix a shift in one click, and save safely with one batch condition and linked drafts.

**Architecture:** All matching rules live in a pure module, `lib/scanOrder.ts`. Saving is orchestrated by `lib/scanSave.ts`, which takes its database and storage calls as arguments so it can be tested without either. `app/listings/scan-from-set/page.tsx` is the UI over both.

**Tech Stack:** Next.js 16, React 19, TypeScript, Supabase, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-21-ordered-set-scan-design.md`

## Global Constraints
- No AI calls, Facebook posting or pricing.
- Raw grades come from `RAW_GRADES` in `lib/listingTitle.ts`.
- A row with a `Grading Company` never has its grade changed. An existing `Raw Grade` is kept unless "replace" is on or that card has an override.
- Save is blocked until images and cards match exactly.
- Modules loaded by `node --test` use relative imports with `.ts`, never `@/`.
- `npm run typecheck` already fails on main; no new errors may be added.

## Review Focus
1. Ranges typed on a phone (`1–100`, `1 - 100`) and card numbers that contain a hyphen (`BB-12`). Task 1.
2. Rows stored out of number order (merged cards are appended at the end). Cards must be taken in number order, not row order. Task 1.
3. The scanner drops one blank back, so front and back swap roles from there on. Task 1.
4. The set is edited in another tab during a save. Neither edit may be lost. Task 2.
5. Retry after the draft insert failed, or after its response was lost. No duplicate drafts. Task 2.

### Task 1: Matching rules, `lib/scanOrder.ts`
**Files:** Create `lib/scanOrder.ts`, `lib/scanOrder.test.ts`

**Interfaces (produces):**
- `selectByNumbers(rows: SetRow[], include: string, exclude: string): { indexes: number[]; notFound: string[] }`: one row per card number, natural number order. Among copies: a non-extra row without photos, then any non-extra row, then the first. A token equal to a card number wins over reading it as a range. `notFound` lists included numbers absent from the checklist and unreadable tokens from either box.
- `type ScanMode = 'interleaved' | 'fronts-then-backs'`
- `type ScanPair<T> = { front: T | null; back: T | null; frontPos: number | null; backPos: number | null }`
- `pairScans<T>(seq: (T | null)[], mode: ScanMode): ScanPair<T>[]`; `null` is a side marked missing
- `removePair`, `swapPair` `(seq, pair) => seq`; `markBackMissing(seq, pair, mode) => seq`
- `matchProblem(cardCount: number, pairs: ScanPair<unknown>[]): string | null`
- `gradeToApply(row, { batch, override, replace }): string | null` (null = leave alone)
- `applyScanToRow(row, { frontUrl, backUrl, rawGrade }): SetRow`
- `findRow(rows, { rowId, index, cardNumber }): number`; -1 when gone
- `buildScanDraft(row, { userId, slug, year, brand }): Record<string, unknown>`

- [ ] Write failing tests for each function and Review Focus 1-3; run `npm test`; implement; run `npm test`; commit.

### Task 2: Saving in groups, `lib/scanSave.ts`
**Files:** Create `lib/scanSave.ts`, `lib/scanSave.test.ts`

**Interfaces:**
- Consumes: Task 1's `applyScanToRow`, `findRow`, `buildScanDraft`
- Produces: `saveScans(jobs: ScanJob[], io: ScanIO, onUpdate: (key: string, p: Partial<ScanJob>) => void): Promise<void>`. Groups of 4. Jobs already `saved` are skipped; uploaded URLs are kept on the job so a retry does not upload again.
- `ScanIO`: `upload(job, slot)`, `readRows()` returning rows and a version, `writeRows(rows, version)` returning false when the set changed since it was read, `listedRowIds(ids)`, `insertDrafts(rows)`.

- [ ] Write failing tests: all saved; one upload fails and the others save; retry touches only the failed card; version conflict re-reads and keeps the other edit; draft failure then retry inserts once; card deleted mid-scan reports failure. Run, implement, run, commit.

### Task 3: Inventory selector fix
**Files:** Modify `app/fb-auctions/new/page.tsx`, `app/fb-auctions/[id]/page.tsx`, `app/fb-claim-sales/[id]/page.tsx`

`applyOwnedTransition` is passed a bare `Set` where it needs `{ cardNumbers: Set }`, and throws. Linked drafts from Task 4 would hit this when a sale goes live.

- [ ] Pass `{ cardNumbers: cards }` at all three calls; confirm those typecheck errors are gone; commit.

### Task 4: The page
**Files:** Modify `app/listings/scan-from-set/page.tsx`

- Pick cards: "Card numbers" and "Except" boxes; numbers not found are listed. Click-to-pick stays. The "first 25" button goes.
- Drop scans: defaults to front/back pairs; says how many non-JPG/PNG files were ignored.
- Condition: batch grade, "replace grades already entered", per-card override.
- Each card: front, back, number and player, "No scan for this card", "Remove this scan", "Back is missing", swap. Skipped cards can be put back. Extra scans are shown at the end.
- Preview URLs are created once per file and released.
- Save: progress, per-card failure text, "Retry failed".

- [ ] Build; run in a browser against a stand-in backend with 100 cards: happy path, skipped card, extra scan, missing back, failed upload and retry, claim sale going live. Then `npm test`, typecheck comparison, `npm run build`. Commit and push.
