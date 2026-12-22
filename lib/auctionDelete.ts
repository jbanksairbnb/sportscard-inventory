import type { SupabaseClient } from '@supabase/supabase-js';
import { setListingsOwned, type ListingSource } from '@/lib/auctionInventory';
import { clearListingSale } from '@/lib/listingStatusSync';
import { removeCardImagesByUrls } from '@/lib/upload-card-image';

type LotToDelete = {
  listing_id: string | null;
  status: 'open' | 'sold' | 'no_sale' | 'paid';
  photo_url: string | null;
  listing: ListingSource | null;
};

/**
 * Delete an auction and give back the cards it was holding. A live auction has
 * taken its cards out of inventory and off the marketplace, so the ones that
 * haven't sold are put back first; if the delete then fails it can be repeated.
 * Throws with a message for the seller when something goes wrong.
 */
export async function deleteAuctionAndRelease(supabase: SupabaseClient, userId: string, auctionId: string): Promise<void> {
  const [aucRes, lotRes] = await Promise.all([
    supabase.from('fb_auctions').select('status, kind, highlight_url').eq('id', auctionId).eq('user_id', userId).maybeSingle(),
    supabase.from('fb_auction_lots')
      .select('listing_id, status, photo_url, listing:listings(source_set_slug, source_card_number, source_row_id)')
      .eq('auction_id', auctionId),
  ]);
  const err = aucRes.error || lotRes.error;
  if (err) throw new Error(err.message);
  if (!aucRes.data) throw new Error('That auction is already gone.');
  const auction = aucRes.data as { status: string; kind: string | null; highlight_url: string | null };
  const lots = (lotRes.data || []) as unknown as LotToDelete[];

  if (auction.status === 'live') {
    await setListingsOwned(supabase, userId, lots.filter(l => l.status === 'open' || l.status === 'no_sale').map(l => l.listing), true);
    const open = lots.filter(l => l.status === 'open' && l.listing_id);
    // Set-break cards usually went from draft straight into the auction. Put
    // those back as drafts, so deleting never offers them on the marketplace.
    const toDraft = open.filter(l => auction.kind === 'set_break' && l.listing?.source_row_id).map(l => l.listing_id!);
    if (toDraft.length > 0) {
      const { error } = await supabase.from('listings')
        .update({ status: 'draft', sold_channel: null, sold_state: null, sold_price: null, sold_at: null })
        .in('id', toDraft).eq('user_id', userId).eq('status', 'sold');
      if (error) throw new Error(error.message);
    }
    await clearListingSale(supabase, userId, open.map(l => l.listing_id!).filter(id => !toDraft.includes(id)));
  }

  // Dependency order: bidder activity, lots, auction.
  await supabase.from('fb_bidder_activity').delete().eq('auction_id', auctionId);
  await supabase.from('fb_auction_lots').delete().eq('auction_id', auctionId);
  const { error } = await supabase.from('fb_auctions').delete().eq('id', auctionId);
  if (error) throw new Error(error.message);

  // These pictures were made for this auction and nothing else uses them.
  const pictures = [auction.highlight_url, ...lots.map(l => l.photo_url)].filter((u): u is string => !!u);
  if (pictures.length > 0) await removeCardImagesByUrls(supabase, pictures).catch(() => {});
}
