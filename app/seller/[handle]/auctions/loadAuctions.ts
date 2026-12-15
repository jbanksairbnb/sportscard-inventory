import { cache } from 'react';
import { createClient } from '@supabase/supabase-js';

// Server-side data for the public "live auctions" page a seller shares with
// bidders on Facebook (/seller/<handle>/auctions).
//
// Uses the service role, so this is the privacy boundary: only buyer-safe
// fields leave here. Never selected: bidder ids, FB handles, contact details,
// cost, or any other private column. The high bidder is reduced to a first
// name and last initial ("John S.") before it reaches the page.

export type PublicLot = {
  id: string;
  lotNumber: number;
  title: string;
  description: string | null;
  conditionLabel: string;
  photos: string[];
  startingBid: number | null;
  highBid: number | null;
  leader: string | null;
  status: 'open' | 'sold' | 'no_sale' | 'paid';
  bidUrl: string | null;
  /** Seller ticked "Ending soon" for this lot on /fb-auctions. */
  endingSoon: boolean;
  /** Facebook group the lot's auction is posted in. */
  groupName: string | null;
  groupUrl: string | null;
  /** Picture of recent sold values + the live bid, when the seller added comps. */
  valuesUrl: string | null;
};

export type PublicAuction = {
  id: string;
  title: string;
  endsAt: string | null;
  postUrl: string | null;
  lots: PublicLot[];
};

export type PublicAuctionsData = {
  seller: { handle: string; displayName: string; avatarUrl: string | null };
  auctions: PublicAuction[];
};

export type ListingRow = {
  id: string;
  title: string | null;
  description: string | null;
  year: number | null;
  brand: string | null;
  card_number: string | null;
  player: string | null;
  condition_type: 'raw' | 'graded' | null;
  raw_grade: string | null;
  grading_company: string | null;
  grade: string | null;
  photos: string[] | null;
};

type LotRow = {
  id: string;
  auction_id: string;
  listing_id: string | null;
  lot_number: number;
  starting_bid: number | null;
  current_bid: number | null;
  bidder_name: string | null;
  status: PublicLot['status'];
  comment_url: string | null;
  ending_soon?: boolean | null;
};

export function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

/** "John Smith" → "John S."; "jsmith" → "jsmith". */
export function publicBidderName(name: string | null | undefined): string | null {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

export function conditionLabel(l: ListingRow | undefined): string {
  if (!l) return '';
  if (l.condition_type === 'graded') {
    return [l.grading_company, l.grade].filter(Boolean).join(' ') || 'Graded';
  }
  return l.raw_grade || 'Raw';
}

export function lotTitle(lot: Pick<LotRow, 'lot_number'>, l: ListingRow | undefined): string {
  if (!l) return `Lot #${lot.lot_number}`;
  const label = [
    l.year ? String(l.year) : '',
    l.brand || '',
    l.player || '',
    l.card_number ? `#${l.card_number}` : '',
  ].filter(Boolean).join(' ').trim();
  return label || l.title || `Lot #${lot.lot_number}`;
}

function safeUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString() : null;
  } catch {
    return null;
  }
}

export const loadAuctions = cache(async (handle: string): Promise<PublicAuctionsData | null> => {
  const db = admin();

  // Email intentionally excluded.
  const { data: seller } = await db
    .from('user_profiles')
    .select('user_id, handle, display_name, avatar_url')
    .eq('handle', handle)
    .maybeSingle();
  if (!seller) return null;

  const { data: auctionRows } = await db
    .from('fb_auctions')
    .select('id, title, post_url, ends_at, created_at, fb_groups(name, url)')
    .eq('user_id', seller.user_id)
    .eq('status', 'live')
    .order('ends_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false });

  type GroupRef = { name: string | null; url: string | null };
  const auctions = (auctionRows || []) as unknown as {
    id: string; title: string; post_url: string | null; ends_at: string | null;
    fb_groups: GroupRef | GroupRef[] | null;
  }[];
  const base = {
    seller: {
      handle: seller.handle as string,
      displayName: (seller.display_name as string) || (seller.handle as string),
      avatarUrl: safeUrl(seller.avatar_url as string | null),
    },
  };
  if (auctions.length === 0) return { ...base, auctions: [] };

  const LOT_COLS = 'id, auction_id, listing_id, lot_number, starting_bid, current_bid, bidder_name, status, comment_url';
  const auctionIds = auctions.map(a => a.id);
  const withFlag = await db
    .from('fb_auction_lots')
    .select(`${LOT_COLS}, ending_soon`)
    .in('auction_id', auctionIds)
    .order('lot_number', { ascending: true });
  let lotRows: unknown[] | null = withFlag.data;
  // Database without the ending_soon column yet: load lots without the flag.
  if (withFlag.error) {
    const plain = await db
      .from('fb_auction_lots')
      .select(LOT_COLS)
      .in('auction_id', auctionIds)
      .order('lot_number', { ascending: true });
    lotRows = plain.data;
  }
  const lots = (lotRows || []) as LotRow[];

  // Lots the seller added recent values for. A database without the table yet
  // (migration not run) just shows no links.
  const withValues = new Set<string>();
  const lotIds = lots.map(l => l.id);
  for (let i = 0; i < lotIds.length; i += 200) {
    const { data, error } = await db
      .from('fb_lot_value_reports')
      .select('lot_id')
      .in('lot_id', lotIds.slice(i, i + 200));
    if (error) break;
    for (const r of (data || []) as { lot_id: string }[]) withValues.add(r.lot_id);
  }

  const listingIds = Array.from(new Set(lots.map(l => l.listing_id).filter((x): x is string => !!x)));
  const listingsById = new Map<string, ListingRow>();
  for (let i = 0; i < listingIds.length; i += 200) {
    const { data } = await db
      .from('listings')
      .select('id, title, description, year, brand, card_number, player, condition_type, raw_grade, grading_company, grade, photos')
      .in('id', listingIds.slice(i, i + 200));
    for (const l of (data || []) as ListingRow[]) listingsById.set(l.id, l);
  }

  return {
    ...base,
    auctions: auctions.map(a => {
      const postUrl = safeUrl(a.post_url);
      const group = Array.isArray(a.fb_groups) ? a.fb_groups[0] : a.fb_groups;
      const groupName = group?.name?.trim() || null;
      const groupUrl = groupName ? safeUrl(group?.url) : null;
      return {
        id: a.id,
        title: a.title,
        endsAt: a.ends_at,
        postUrl,
        lots: lots
          .filter(l => l.auction_id === a.id && l.status !== 'no_sale')
          .map(l => {
            const listing = l.listing_id ? listingsById.get(l.listing_id) : undefined;
            const hasBid = l.current_bid !== null && l.current_bid !== undefined;
            return {
              id: l.id,
              lotNumber: l.lot_number,
              title: lotTitle(l, listing),
              description: listing?.description?.trim() || null,
              conditionLabel: conditionLabel(listing),
              photos: (Array.isArray(listing?.photos) ? listing!.photos! : []).filter(p => typeof p === 'string' && p),
              startingBid: l.starting_bid,
              highBid: hasBid ? Number(l.current_bid) : null,
              leader: hasBid ? publicBidderName(l.bidder_name) : null,
              status: l.status,
              bidUrl: safeUrl(l.comment_url) || postUrl,
              endingSoon: l.ending_soon === true && l.status === 'open',
              groupName,
              groupUrl,
              valuesUrl: withValues.has(l.id)
                ? `/seller/${encodeURIComponent(base.seller.handle)}/auctions/values/${l.id}`
                : null,
            };
          }),
      };
    }).filter(a => a.lots.length > 0),
  };
});
