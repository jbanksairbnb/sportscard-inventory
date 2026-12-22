# Set-break post builder: design

Status: approved 2026-12-21. Step 2 of the Facebook sales automation work.

## Why
The seller wants Facebook auctions of up to 100 cards from one set, each card its own comment. Today cards are ticked one by one, new drafts aren't offered, photos download singly, there is no highlight image, and the asking price is saved as the starting bid.

## Goals
- Pick a set and a card range; get post text, highlight image and numbered comments.
- One starting bid with per-card exceptions; what is saved always matches the text.
- A posting screen that gives text and photo for one card at a time and remembers its place.
- All photos in one numbered download.
- Lots are normal auction lots, so bid tracking and invoicing are unchanged.
- Selling one copy of a card no longer marks every copy not owned.

## Non-goals
Posting to Facebook, watching bids, closing lots. Changing Single Card or Multi-Card auctions.

## Approaches
1. Extend the Multi-Card form: one page, but it complicates the form used for smaller auctions. Not chosen.
2. **Chosen:** a Set Break page of its own that saves the same auction records.

## Design
- **Cards:** set plus range and exceptions. A card is offered if it has a draft or active listing (linked to the set, or matching year, brand, number and player), or is owned, in which case a draft is made. Cards in another draft auction, and cards not available, are named.
- **Bids:** one for all, override per card.
- **Post:** from the seller's multi template, with set, count and overall condition; editable. An "SB $n" in the template is changed to the chosen bid.
- **Highlight:** up to 6 starred cards large, the rest in a grid, set name, count and condition across the top.
- **Comments:** the template's lot line, plus the starting bid when the template doesn't include it. Raw condition is given only in the main post; graded cards show their grade (changed 2026-12-22). Front and back side by side.
- **Posting screen:** main post first, then each card: Copy text, Copy photo, Posted/Next. Marking the main post as up takes the auction live.

## Data
New nullable columns: `fb_auctions.kind`, `post_body`, `highlight_url`; `fb_auction_lots.posted_at`. Added before the code is deployed.
