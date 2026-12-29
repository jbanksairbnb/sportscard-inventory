# Hide Graded Cards Implementation Plan

**Goal:** Leave graded cards out of the Scan from Set picker, both list and typed numbers.

**Spec:** `docs/superpowers/specs/2026-12-29-scan-hide-graded-design.md`

## Review Focus
1. A typed range that includes slabs must not block "Start Scanning" as a gap.
2. Every typed card is graded: the page must say why nothing was picked.
3. A number with both a slab and a raw copy uses the raw copy.
4. Ticking the box after slabs were picked removes them from the order.

### Task 1: Rules, `lib/scanOrder.ts` (test: `lib/scanOrder.test.ts`)
- [x] Failing tests for focus 1 to 3
- [x] `isGraded(row): boolean`
- [x] `selectByNumbers(rows, include, exclude, hideGraded = false): { indexes, notFound, graded }`; `graded` holds rows left out
- [x] `declaredGap(rows, include, exclude, stack, hideGraded = false)`

### Task 2: Page, `app/listings/scan-from-set/page.tsx`
- [x] Checkbox, list filter, left-out note, and removal from the order on ticking
- [x] Check in a browser: focus 1, 2 and 4
