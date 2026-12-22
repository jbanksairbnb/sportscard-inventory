// Reads and writes for the bid desk. The rules are in lib/bidClock.ts.
import type { SupabaseClient } from '@supabase/supabase-js';
import { releaseUnsold } from '@/lib/auctionDelete';
import type { ListingSource } from '@/lib/auctionInventory';
import { checkBid, viewOf, type BidEvent, type ClockLot } from '@/lib/bidClock';
import { applyListingSale } from '@/lib/listingStatusSync';

export type DeskLot = ClockLot & {
  id: string;
  auction_id: string;
  lot_number: number;
  listing_id: string | null;
  comment_url: string | null;
  listing: (ListingSource & { title: string | null; year: number | null; brand: string | null; card_number: string | null; player: string | null; photos: string[] | null }) | null;
};
export type DeskAuction = { id: string; title: string; status: string; kind: string | null; post_url: string | null; created_at: string };
export type Desk = { auctions: DeskAuction[]; lots: DeskLot[]; events: Map<string, BidEvent[]> };

const LOT_COLS = 'id, auction_id, lot_number, listing_id, starting_bid, current_bid, bidder_id, bidder_name, status, comment_url, closed_at, winner_told_at, listing:listings(title, year, brand, card_number, player, photos, source_set_slug, source_card_number, source_row_id)';
const EVENT_COLS = 'id, lot_id, amount, bidder_id, bidder_name, created_at, bid_at, outbid_liked_at';
const PAGE = 1000;

// Unlike lib/supabase/fetchAll, this throws. Half a bid history would close
// cards early.
async function readAll<T>(query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data || []) as T[];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

/** Live auctions, plus ended ones that still have a winner to tell. */
export async function loadDesk(supabase: SupabaseClient, userId: string): Promise<Desk> {
  const auctions = await readAll<DeskAuction>((from, to) => supabase.from('fb_auctions')
    .select('id, title, status, kind, post_url, created_at')
    .eq('user_id', userId).in('status', ['live', 'ended']).order('id').range(from, to));
  const ids = auctions.map(a => a.id);
  if (ids.length === 0) return { auctions: [], lots: [], events: new Map() };
  const lots = await readAll<DeskLot>((from, to) => supabase.from('fb_auction_lots')
    .select(LOT_COLS).in('auction_id', ids).order('id').range(from, to));
  const shown = auctions
    .filter(a => a.status === 'live' || lots.some(l => l.auction_id === a.id && needsTelling(l)))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const shownIds = shown.map(a => a.id);
  const events = shownIds.length === 0 ? [] : await readAll<BidEvent & { lot_id: string }>((from, to) => supabase.from('fb_auction_bid_events')
    .select(EVENT_COLS).in('auction_id', shownIds).order('id').range(from, to));
  const byLot = new Map<string, BidEvent[]>();
  for (const e of events) byLot.set(e.lot_id, [...(byLot.get(e.lot_id) ?? []), e]);
  return {
    auctions: shown,
    lots: lots.filter(l => shownIds.includes(l.auction_id)).sort((a, b) => a.lot_number - b.lot_number),
    events: byLot,
  };
}

export const needsTelling = (l: ClockLot): boolean =>
  (l.status === 'sold' || l.status === 'paid') && !!l.closed_at && !l.winner_told_at;

/** One lot and its bids as they are right now. */
export async function readLot(supabase: SupabaseClient, lotId: string): Promise<{ lot: DeskLot; events: BidEvent[] }> {
  const [lotRes, evRes] = await Promise.all([
    supabase.from('fb_auction_lots').select(LOT_COLS).eq('id', lotId).single(),
    supabase.from('fb_auction_bid_events').select(EVENT_COLS).eq('lot_id', lotId),
  ]);
  const err = lotRes.error || evRes.error;
  if (err) throw new Error(err.message);
  return { lot: lotRes.data as unknown as DeskLot, events: (evRes.data || []) as BidEvent[] };
}

async function findOrAddBidder(supabase: SupabaseClient, userId: string, name: string): Promise<string> {
  const { data, error } = await supabase.from('fb_bidders').select('id, name').eq('user_id', userId);
  if (error) throw new Error(error.message);
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const known = (data || []).find(b => key(String(b.name)) === key(name));
  if (known) return known.id as string;
  const { data: made, error: addErr } = await supabase.from('fb_bidders')
    .insert({ user_id: userId, name, fb_handle: null }).select('id').single();
  if (addErr || !made) throw new Error(addErr?.message || 'Could not save the bidder.');
  return made.id as string;
}

export async function recordBid(
  supabase: SupabaseClient,
  userId: string,
  lotId: string,
  bid: { amount: number; bidder: string; at: number },
): Promise<{ ok: boolean; message: string }> {
  const { lot, events } = await readLot(supabase, lotId);
  const bidder = bid.bidder.trim().replace(/\s+/g, ' ');
  const check = checkBid(lot, events, bid, Date.now());
  if (check.kind === 'refuse') return { ok: false, message: check.reason };
  const bid_at = new Date(bid.at).toISOString();
  const bidderId = await findOrAddBidder(supabase, userId, bidder);
  const leadsNow = check.kind === 'new' ? check.leads : lot.current_bid === null || bid.amount > Number(lot.current_bid);

  if (check.kind === 'repeat') {
    const patch: Record<string, unknown> = { bid_at };
    if (!check.event.bidder_name) Object.assign(patch, { bidder_id: bidderId, bidder_name: bidder });
    const { data, error } = await supabase.from('fb_auction_bid_events').update(patch).eq('id', check.event.id).select('id');
    if (error || !data?.length) throw new Error(error?.message || 'The bid was not updated.');
  } else {
    const { error } = await supabase.from('fb_auction_bid_events').insert({
      user_id: userId, auction_id: lot.auction_id, lot_id: lotId, amount: bid.amount,
      bidder_id: bidderId, bidder_name: bidder, bid_at,
    });
    if (error) throw new Error(error.message);
  }

  if (leadsNow) {
    // Guarded, so a higher bid saved meanwhile from elsewhere is never lowered.
    const { error } = await supabase.from('fb_auction_lots')
      .update({ current_bid: bid.amount, bidder_name: bidder, bidder_id: bidderId, bidder_fb_handle: null })
      .eq('id', lotId).eq('status', 'open').or(`current_bid.is.null,current_bid.lt.${bid.amount}`);
    if (error) throw new Error(`The bid is in the history but the high bid was not updated: ${error.message}. Record it again.`);
  } else if (check.kind === 'repeat' && Number(lot.current_bid) === bid.amount && !lot.bidder_name) {
    await supabase.from('fb_auction_lots').update({ bidder_name: bidder, bidder_id: bidderId }).eq('id', lotId);
  }

  if (check.kind === 'new') {
    // For bidder history and outbid notices to linked members. Neither is worth
    // failing a saved bid over.
    await supabase.from('fb_bidder_activity').upsert({
      user_id: userId, bidder_id: bidderId, auction_id: lot.auction_id, lot_id: lotId, bid_amount: bid.amount,
      is_winner: false, is_paid: false,
      listing_year: lot.listing?.year ?? null, listing_brand: lot.listing?.brand ?? null,
      listing_player: lot.listing?.player ?? null, listing_card_number: lot.listing?.card_number ?? null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'lot_id,bidder_id' });
    if (leadsNow && lot.bidder_id && lot.bidder_id !== bidderId) {
      fetch('/api/auctions/notify-outbid', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lot_id: lotId, previous_bidder_id: lot.bidder_id, new_bidder_id: bidderId }),
      }).catch(() => {});
    }
  }
  const what = `Lot ${lot.lot_number}: ${bidder} $${bid.amount}`;
  if (check.kind === 'repeat') return { ok: true, message: `${what} was already recorded. Its time is now saved.` };
  return { ok: true, message: leadsNow ? `${what} is the high bid.` : `${what} saved. It doesn't beat the high bid of $${lot.current_bid}.` };
}

export async function markLiked(supabase: SupabaseClient, eventIds: string[]): Promise<void> {
  const { data, error } = await supabase.from('fb_auction_bid_events')
    .update({ outbid_liked_at: new Date().toISOString() }).in('id', eventIds).select('id');
  if (error || !data?.length) throw new Error(error?.message || 'Nothing was updated.');
}

export async function markWinnerTold(supabase: SupabaseClient, lotId: string): Promise<void> {
  const { error } = await supabase.from('fb_auction_lots').update({ winner_told_at: new Date().toISOString() }).eq('id', lotId);
  if (error) throw new Error(error.message);
}

// Same rule as the auction pages: live while any card is open, then ended until
// every winner has paid.
async function advanceAuction(supabase: SupabaseClient, auctionId: string): Promise<void> {
  const { data, error } = await supabase.from('fb_auction_lots').select('status').eq('auction_id', auctionId);
  if (error) throw new Error(error.message);
  const statuses = (data || []).map(l => l.status as string);
  if (statuses.length === 0 || statuses.includes('open')) return;
  const { error: err } = await supabase.from('fb_auctions')
    .update({ status: statuses.includes('sold') ? 'ended' : 'settled' }).eq('id', auctionId);
  if (err) throw new Error(err.message);
}

/** Close one card as won. Reads the bids again first, in case one just came in. */
export async function closeAsWon(supabase: SupabaseClient, userId: string, lotId: string): Promise<{ ok: boolean; message: string }> {
  const { lot, events } = await readLot(supabase, lotId);
  if (lot.status !== 'open') return { ok: false, message: `Lot ${lot.lot_number} is already closed.` };
  if (viewOf(lot, events, Date.now()) !== 'ready') return { ok: false, message: `Lot ${lot.lot_number} has a newer bid, so it stays open.` };
  const { data, error } = await supabase.from('fb_auction_lots')
    .update({ status: 'sold', closed_at: new Date().toISOString(), winner_told_at: null })
    .eq('id', lotId).eq('status', 'open').eq('current_bid', lot.current_bid!).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) return { ok: false, message: `Lot ${lot.lot_number} just changed. Check it again.` };
  if (lot.listing_id) await applyListingSale(supabase, userId, [lot.listing_id], 'auction', 'claimed', Number(lot.current_bid));
  await advanceAuction(supabase, lot.auction_id);
  return { ok: true, message: `Lot ${lot.lot_number} won by ${lot.bidder_name || 'the high bidder'} at $${lot.current_bid}.` };
}

/** End the cards in an auction that nobody bid on, and give them back. */
export async function endWithoutBids(supabase: SupabaseClient, userId: string, auction: DeskAuction): Promise<number> {
  const { data, error } = await supabase.from('fb_auction_lots')
    .update({ status: 'no_sale' })
    .eq('auction_id', auction.id).eq('status', 'open').is('current_bid', null).select(LOT_COLS);
  if (error) throw new Error(error.message);
  const lots = (data || []) as unknown as DeskLot[];
  if (lots.length > 0) await releaseUnsold(supabase, userId, auction.kind, lots);
  await advanceAuction(supabase, auction.id);
  return lots.length;
}
