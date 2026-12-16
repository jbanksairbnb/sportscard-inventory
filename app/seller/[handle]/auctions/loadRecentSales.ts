import { cache } from 'react';
import { admin, conditionLabel, lotTitle, type ListingRow } from './loadAuctions';

// "Recent Sales" strip at the bottom of the public live-auctions page: lots
// that sold in the seller's finished Facebook auctions, newest first.
//
// Same privacy boundary as loadAuctions: service role, buyer-safe fields
// only. The winner is never shown, not even as "John S.".

export type RecentSale = {
  id: string;
  title: string;
  conditionLabel: string;
  photo: string | null;
  price: number;
  /** When the auction ended (or was created, if no end time was set). */
  soldAt: string | null;
};

/** How many sold lots the page receives; the component shows a few at a time. */
export const RECENT_SALES_LIMIT = 48;

type SoldLotRow = {
  id: string;
  auction_id: string;
  listing_id: string | null;
  lot_number: number;
  current_bid: number | string | null;
};

export const loadRecentSales = cache(async (handle: string): Promise<RecentSale[]> => {
  const db = admin();

  const { data: seller } = await db
    .from('user_profiles')
    .select('user_id')
    .eq('handle', handle)
    .maybeSingle();
  if (!seller) return [];
  const sellerUserId = seller.user_id as string;

  // Finished auctions only, so a lot never shows both up top and down here.
  const { data: auctionRows } = await db
    .from('fb_auctions')
    .select('id, ends_at, created_at')
    .eq('user_id', sellerUserId)
    .in('status', ['ended', 'settled'])
    .order('ends_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(60);
  const auctions = (auctionRows || []) as { id: string; ends_at: string | null; created_at: string }[];
  if (auctions.length === 0) return [];

  const auctionOrder = new Map(auctions.map((a, i) => [a.id, i]));
  const soldAt = new Map(auctions.map(a => [a.id, a.ends_at || a.created_at]));

  const lots: SoldLotRow[] = [];
  const auctionIds = auctions.map(a => a.id);
  for (let i = 0; i < auctionIds.length && lots.length < RECENT_SALES_LIMIT * 4; i += 50) {
    const { data } = await db
      .from('fb_auction_lots')
      .select('id, auction_id, listing_id, lot_number, current_bid')
      .in('auction_id', auctionIds.slice(i, i + 50))
      .in('status', ['sold', 'paid'])
      .not('current_bid', 'is', null)
      .gt('current_bid', 0);
    lots.push(...((data || []) as SoldLotRow[]));
  }

  // Newest auction first; within an auction, highest price first.
  const picked = lots
    .sort((x, y) =>
      (auctionOrder.get(x.auction_id) ?? 0) - (auctionOrder.get(y.auction_id) ?? 0)
      || Number(y.current_bid) - Number(x.current_bid))
    .slice(0, RECENT_SALES_LIMIT);

  const listingIds = Array.from(new Set(picked.map(l => l.listing_id).filter((x): x is string => !!x)));
  const listingsById = new Map<string, ListingRow>();
  if (listingIds.length > 0) {
    const { data } = await db
      .from('listings')
      .select('id, title, description, year, brand, card_number, player, condition_type, raw_grade, grading_company, grade, photos')
      .in('id', listingIds);
    for (const l of (data || []) as ListingRow[]) listingsById.set(l.id, l);
  }

  return picked.map(l => {
    const listing = l.listing_id ? listingsById.get(l.listing_id) : undefined;
    const photos = (Array.isArray(listing?.photos) ? listing!.photos! : []).filter(p => typeof p === 'string' && p);
    return {
      id: l.id,
      title: lotTitle(l, listing),
      conditionLabel: conditionLabel(listing),
      photo: photos[0] || null,
      price: Number(l.current_bid),
      soldAt: soldAt.get(l.auction_id) || null,
    };
  });
});
