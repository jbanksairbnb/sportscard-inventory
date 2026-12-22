// The 24-hour rule: a card is won once 24 hours pass without a higher bid.
//
// No imports: this module is loaded directly by `node --test`.

export const HOUR = 60 * 60 * 1000;
export const RULE_MS = 24 * HOUR;
export const SOON_MS = 4 * HOUR;

export type BidEvent = {
  id: string;
  amount: number | null;
  bidder_id: string | null;
  bidder_name: string | null;
  created_at: string;
  bid_at: string | null;
  outbid_liked_at: string | null;
};

export type ClockLot = {
  status: 'open' | 'sold' | 'no_sale' | 'paid';
  starting_bid: number | null;
  current_bid: number | null;
  bidder_id: string | null;
  bidder_name: string | null;
  closed_at: string | null;
  winner_told_at: string | null;
};

export type View = 'ready' | 'soon' | 'active' | 'none' | 'sold' | 'unsold';

/** When a bid was made: the Facebook time if known, else when it was entered. */
export const bidTime = (e: BidEvent): number => Date.parse(e.bid_at ?? e.created_at);

const nameKey = (s: string | null | undefined) => (s || '').trim().replace(/\s+/g, ' ').toLowerCase();
const sameBidder = (a: { bidder_id: string | null; bidder_name: string | null }, b: { bidder_id: string | null; bidder_name: string | null }) =>
  (!!a.bidder_id && a.bidder_id === b.bidder_id) || (!!nameKey(a.bidder_name) && nameKey(a.bidder_name) === nameKey(b.bidder_name));

/** The recorded bid behind a lot's current high bid. */
export function leadingBid(lot: ClockLot, events: BidEvent[]): BidEvent | null {
  if (lot.current_bid === null) return null;
  const at = events.filter(e => e.amount !== null && Number(e.amount) === Number(lot.current_bid));
  const named = at.filter(e => sameBidder(e, lot));
  return (named.length ? named : at).sort((a, b) => bidTime(a) - bidTime(b))[0] ?? null;
}

/** When the lot is won, or null if there's no bid to count from. */
export function deadline(lot: ClockLot, events: BidEvent[]): number | null {
  const lead = leadingBid(lot, events);
  return lead ? bidTime(lead) + RULE_MS : null;
}

export function viewOf(lot: ClockLot, events: BidEvent[], now: number): View {
  if (lot.status === 'sold' || lot.status === 'paid') return 'sold';
  if (lot.status === 'no_sale') return 'unsold';
  if (lot.current_bid === null) return 'none';
  const end = deadline(lot, events);
  if (end === null) return 'active'; // a bid with no history: no clock to trust
  if (now >= end) return 'ready';
  return end - now <= SOON_MS ? 'soon' : 'active';
}

export type ToLike = { bidder: string; amount: number | null; at: number; eventIds: string[] };

/** One entry per bidder who has been beaten on this lot and whose bid hasn't been liked. */
export function bidsToLike(lot: ClockLot, events: BidEvent[]): ToLike[] {
  if (lot.status !== 'open' || lot.current_bid === null) return [];
  const byBidder: BidEvent[][] = [];
  for (const e of events) {
    if (!nameKey(e.bidder_name) || sameBidder(e, lot)) continue;
    const group = byBidder.find(g => sameBidder(g[0], e));
    if (group) group.push(e); else byBidder.push([e]);
  }
  const out: ToLike[] = [];
  for (const group of byBidder) {
    const waiting = group.filter(e => !e.outbid_liked_at);
    if (waiting.length === 0) continue;
    const last = waiting.reduce((a, b) => (bidTime(b) > bidTime(a) ? b : a));
    out.push({ bidder: last.bidder_name!.trim(), amount: last.amount, at: bidTime(last), eventIds: waiting.map(e => e.id) });
  }
  return out.sort((a, b) => a.at - b.at);
}

export type BidCheck =
  | { kind: 'new'; leads: boolean }
  | { kind: 'repeat'; event: BidEvent } // already recorded; its time or name can be filled in
  | { kind: 'refuse'; reason: string };

export function checkBid(
  lot: ClockLot,
  events: BidEvent[],
  bid: { amount: number; bidder: string; at: number },
  now: number,
): BidCheck {
  const refuse = (reason: string): BidCheck => ({ kind: 'refuse', reason });
  if (!Number.isFinite(bid.amount) || bid.amount <= 0) return refuse('Enter a bid amount.');
  if (!nameKey(bid.bidder)) return refuse('Enter who placed the bid.');
  if (!Number.isFinite(bid.at)) return refuse('Enter the time shown on Facebook.');
  if (bid.at > now + 5 * 60 * 1000) return refuse('That time is in the future. Check the date and AM/PM.');
  if (lot.status !== 'open') return refuse('This card is already closed.');

  const who = { bidder_id: null, bidder_name: bid.bidder };
  const same = events.filter(e => e.amount !== null && Number(e.amount) === bid.amount);
  const repeat = same.find(e => sameBidder(e, who)) ?? same.find(e => !nameKey(e.bidder_name));
  if (repeat) return { kind: 'repeat', event: repeat };

  if (lot.starting_bid !== null && bid.amount < Number(lot.starting_bid)) return refuse(`That's below the starting bid of $${Number(lot.starting_bid)}.`);
  const leads = lot.current_bid === null || bid.amount > Number(lot.current_bid);
  const end = deadline(lot, events);
  if (leads && end !== null && bid.at >= end) {
    return refuse('Too late: this bid was made more than 24 hours after the last one, so the card was already won. If there were bids in between, record those first, oldest first.');
  }
  return { kind: 'new', leads };
}

export function timeLeft(ms: number): string {
  const m = Math.floor(Math.abs(ms) / 60000);
  const text = m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  return ms > 0 ? `${text} left` : `ended ${text} ago`;
}
