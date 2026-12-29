# Scan from Set: hide graded cards

Status: approved 2026-12-29.

## Why
Sellers scan all their raw cards in one stack and do graded slabs separately.
Slabs in the picked cards have to be removed by hand, and one that is missed
moves every later scan onto the wrong card.

## Approaches
1. Filter only the clickable list, like the two existing checkboxes. Smaller,
   but slabs in a typed range still have to be listed under "Except".
2. Filter the list and the typed numbers. **Chosen.**

## Design
- A "Hide graded cards" checkbox beside the other two, on by default. A card is
  graded when its row has a `Grading Company`.
- It applies to the list, "Select all visible" and typed numbers.
- Typed numbers left out for being graded are named on the page. They don't
  count as a gap in the typed stack.
- When a number has raw and graded copies, the raw copy is used.
- Ticking removes graded cards already in the scan order. Unticking leaves the
  order alone.

## Non-goals
A graded-only mode; changes to matching or saving.
