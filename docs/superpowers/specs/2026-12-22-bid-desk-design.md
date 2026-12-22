# Bid desk: design

Status: approved 2026-12-22. Steps 4 and 5 of the Facebook sales automation work.

## Why
An assistant reads bids from Facebook about every 30 minutes and records them on the site. The site keeps the time a bid was entered, not when it was made, so the 24-hour rule can't be applied reliably, and nothing tracks who was outbid or which cards are due to close.

## Design
One page, `/fb-auctions/bids`, for every live auction.
- **Record a bid:** auction, lot, bidder, amount and the time shown on Facebook. Entering the same bid again changes nothing except to correct its time. A bid that beats the current one but was made after the 24 hours ran out is refused.
- **Clock:** 24 hours from the time of the current high bid. The time it was entered is used when no Facebook time was given.
- **Bids to like:** when someone is outbid, the seller likes that person's bid on Facebook. No comment is made. The list shows each beaten bid until it's marked as liked.
- **Ready to close:** cards past 24 hours. The assistant looks at Facebook once more, then marks the card won. Closing re-reads the bids first. Invoicing takes over from there.
- **Tell winners:** cards closed here, until the "Sold" reply is marked done.
- **Views:** Ready to close, Bids to like, Tell winners, Closing soon, Active, No bids, Sold. Cards with no bids stay open until the seller ends them.

The older ways of entering bids keep working and feed the same lists.

## Data
`fb_auction_bid_events.bid_at`, `outbid_liked_at`; `fb_auction_lots.closed_at`, `winner_told_at`. All nullable. Bids already beaten when the migration runs are marked as handled, so the list starts empty.

## Non-goals
Reading or writing Facebook from the site; proxy bidding; closing cards without a last look.
