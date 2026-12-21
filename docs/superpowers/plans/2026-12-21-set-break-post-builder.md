# Set-Break Post Builder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Build and post a 100-card set-break auction from a card range.

**Architecture:** Card matching, text and image layout are pure functions in `lib/setBreak.ts`. Image drawing is in `lib/cardImages.ts` and `lib/setBreakImage.ts`. Two pages use them: `app/fb-auctions/set-break` (builder) and `app/fb-auctions/[id]/post` (posting screen).

**Tech Stack:** Next.js 16, React 19, Supabase, jszip (already installed through exceljs), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-21-set-break-post-builder-design.md`

## Global Constraints
- Single Card and Multi-Card auctions keep their current behavior.
- Up to 6 starred cards.
- Modules under test use relative `.ts` imports, never `@/`.
- No new typecheck errors.

## Review Focus
1. Same year and brand, different sport (1971 Topps #5 football listing). It must not be offered for the baseball set. Task 1.
2. The template says "SB $1" but the chosen bid is $2. The post must say $2. Task 1.
3. Two copies of a card; one is sold. The other stays owned. Task 2.
4. Creating fails part-way. No half-made auction is left, and trying again works. Task 4.
5. The posting screen is reopened after a break, or on another computer. It resumes at the first unposted card. Task 4.

### Task 1: `lib/setBreak.ts` (tests in `lib/setBreak.test.ts`)
- [x] `resolveBreakCards`, `parseBid`, `formatBid`, `commonCondition`, `setBreakComment`, `setBreakPost`, `highlightLayout`, `photoFileName`. `lib/scanOrder.ts` exports `expandCardNumbers` for both range pickers. Tests first.
### Task 2: Per-copy ownership
- [x] `ownedSelectors` in `lib/setBreak.ts`'s sibling `lib/ownedSelectors.ts` with tests; `lib/auctionInventory.ts` `setListingsOwned` replaces the three copies in the auction and claim sale pages; those pages load `source_row_id`.
### Task 3: Migration `supabase/migrations/20261221_set_break_auctions.sql`
- [x] The four columns; `tools/prune-orphan-images.mjs` counts `highlight_url` as in use.
### Task 4: Pages
- [x] Shared image helpers moved out of the new-auction page; builder; posting screen; links from the auction pages and the scan page; the auction page shows the saved post and comments for set breaks.
- [x] Browser run against the stand-in backend: 97 cards, override bid, reopen and resume, go live, download, one of two copies sold, failed creation then retry.
