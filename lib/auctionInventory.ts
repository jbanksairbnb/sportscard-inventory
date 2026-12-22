import type { SupabaseClient } from '@supabase/supabase-js';
import { applyOwnedTransition, setItemsOwned } from '@/lib/inventory';
import { ITEMS_SLUG } from '@/lib/itemsSource';
import { ownedSelectors } from '@/lib/ownedSelectors';

export type ListingSource = {
  source_set_slug: string | null;
  source_card_number: string | null;
  source_row_id?: string | null;
};

/**
 * Take the cards behind these listings out of the seller's inventory, or put
 * them back. Used when an auction or claim sale goes live or is undone. A
 * listing linked to a set row moves only that copy of the card.
 */
export async function setListingsOwned(
  supabase: SupabaseClient,
  userId: string,
  listings: (ListingSource | null | undefined)[],
  owned: boolean,
): Promise<void> {
  const bySet = new Map<string, { rowId: string | null; cardNumber: string | null }[]>();
  for (const l of listings) {
    if (!l?.source_set_slug || !(l.source_card_number || l.source_row_id)) continue;
    const refs = bySet.get(l.source_set_slug) ?? [];
    refs.push({ rowId: l.source_row_id ?? null, cardNumber: l.source_card_number });
    bySet.set(l.source_set_slug, refs);
  }
  for (const [slug, refs] of bySet) {
    // Singles & Items lines carry the item id as their "card number".
    if (slug === ITEMS_SLUG) {
      await setItemsOwned(supabase, { userId, itemIds: refs.map(r => r.cardNumber || r.rowId || ''), owned });
      continue;
    }
    const { data: set } = await supabase
      .from('sets').select('rows').eq('user_id', userId).eq('slug', slug).maybeSingle();
    if (!set || !Array.isArray(set.rows)) continue;
    const { rowIds, cardNumbers } = ownedSelectors(set.rows, refs);
    const byId = applyOwnedTransition(set.rows, { rowIds }, owned);
    const all = applyOwnedTransition(byId.nextRows, { cardNumbers }, owned);
    if (!byId.touched && !all.touched) continue;
    await supabase.from('sets').update({
      rows: all.nextRows, owned_count: all.ownedCount, owned_pct: all.ownedPct, updated_at: Date.now(),
    }).eq('user_id', userId).eq('slug', slug);
  }
}
