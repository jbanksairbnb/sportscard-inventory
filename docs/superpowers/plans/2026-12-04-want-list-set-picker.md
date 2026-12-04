# Want List Set Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add view-only set chips and per-card/per-group checkboxes to the homepage Want List modal.

**Architecture:** All state lives in `WantListModal` (`app/home/page.tsx`) as two `Set<string>`s of *excluded* keys, so everything starts selected and resets when the modal unmounts. Nothing persists.

**Tech Stack:** Next.js / React / TypeScript. No test runner in repo — verify with `npm run typecheck` and `npm run lint`.

**Spec:** `docs/superpowers/specs/2026-12-04-want-list-set-picker-design.md`

## Global Constraints
- View-only: no writes for selection state; `persistSet` untouched.
- Selection resets on each modal open.

## Review Focus
- Search narrows to zero cards in a set that was unchecked → chip disappears; clearing search brings it back still unchecked (state keyed by slug, kept).
- Card marked "✓ Bought" while unchecked → drops out of list; stale key harmless.
- "None" then search → total count 0 but groups for no sets render "No cards found".
- Group toggle when some cards unchecked → checks all (indeterminate → all on).
- Same card # in two sets → card keys are `slug:rowId`, independent.

---

### Task 1: Selection state, set chips, card/group checkboxes

**Files:** Modify `app/home/page.tsx` (`WantListModal`, `WantRowEditor`)

**Interfaces:**
- `excludedSets: Set<string>` (slugs), `excludedCards: Set<string>` (`${slug}:${rowId}`)
- `matchingSets: { slug; title; count }[]` — sets with ≥1 search-matching want card (before set exclusion), sorted year, brand, title
- `WantRowEditor` gains props `selected: boolean`, `onToggle: () => void`

- [ ] Step 1: Compute matching cards once (search filter), derive `matchingSets` from them, then `groups` from cards whose slug isn't excluded.
- [ ] Step 2: Render chip row (checkbox + `title (count)`, All / None) between search and results; hidden when no matching sets.
- [ ] Step 3: Add leading checkbox column; unchecked rows `opacity: 0.4`. Group header checkbox (indeterminate when partial) toggles that group's cards; header text `N of M selected`; top count = selected cards.
- [ ] Step 4: `npm run typecheck && npm run lint` → no new errors.
- [ ] Step 5: Commit.
