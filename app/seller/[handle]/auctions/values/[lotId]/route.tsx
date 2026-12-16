import { ImageResponse } from 'next/og';
import { admin, conditionLabel, lotTitle, type ListingRow } from '../../loadAuctions';
import { inlineImage } from '@/lib/inlineImage';
import { ValueImage, VALUE_IMAGE_SIZE, loadValueImageFonts } from '@/lib/lotValueImage';
import type { ValueSale } from '@/lib/lotValueReport';

// GET /seller/<handle>/auctions/values/<lot id> → PNG of the lot's recent sold
// values with its LIVE high bid. Public (bidders open it from the live
// auctions page), so it uses the service role and only reads buyer-safe
// fields: no bidder names, costs or contact details.
//
// Cached at the edge for a minute — the same rhythm the auctions page
// refreshes at — so a new bid shows up within about a minute.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function notFound() {
  return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, s-maxage=60' } });
}

export async function GET(_req: Request, props: { params: Promise<{ handle: string; lotId: string }> }) {
  const { handle, lotId } = await props.params;
  if (!UUID.test(lotId)) return notFound();
  const db = admin();

  const { data: seller } = await db
    .from('user_profiles')
    .select('user_id, handle, display_name')
    .eq('handle', handle)
    .maybeSingle();
  if (!seller) return notFound();

  const { data: lot } = await db
    .from('fb_auction_lots')
    .select('id, lot_number, listing_id, starting_bid, current_bid, status, fb_auctions!inner(user_id)')
    .eq('id', lotId)
    .maybeSingle();
  const owner = lot && (Array.isArray(lot.fb_auctions) ? lot.fb_auctions[0] : lot.fb_auctions) as { user_id: string } | null;
  if (!lot || owner?.user_id !== seller.user_id) return notFound();

  const { data: report } = await db
    .from('fb_lot_value_reports')
    .select('sales, source_label, pulled_at, tags')
    .eq('lot_id', lotId)
    .maybeSingle();
  if (!report) return notFound();

  let listing: ListingRow | undefined;
  if (lot.listing_id) {
    const { data } = await db
      .from('listings')
      .select('id, title, description, year, brand, card_number, player, condition_type, raw_grade, grading_company, grade, photos')
      .eq('id', lot.listing_id)
      .maybeSingle();
    listing = (data as ListingRow | null) || undefined;
  }

  const cond = conditionLabel(listing);
  const condChip = listing?.condition_type === 'graded' || !cond || /^raw$/i.test(cond) ? cond : `Raw ${cond}`;
  const tags = String(report.tags || '').split(/[,·|]/).map(t => t.trim()).filter(Boolean).slice(0, 3);
  const [photo, fonts] = await Promise.all([
    inlineImage(Array.isArray(listing?.photos) ? listing!.photos![0] : null),
    loadValueImageFonts(),
  ]);

  return new ImageResponse(
    (
      <ValueImage
        title={lotTitle(lot, listing)}
        chips={[condChip, ...tags, `Lot ${lot.lot_number}`].filter(Boolean)}
        photo={photo}
        sales={(Array.isArray(report.sales) ? report.sales : []) as ValueSale[]}
        bid={lot.current_bid !== null && lot.current_bid !== undefined ? Number(lot.current_bid) : null}
        startingBid={lot.starting_bid !== null && lot.starting_bid !== undefined ? Number(lot.starting_bid) : null}
        status={lot.status}
        sourceLabel={report.source_label}
        pulledAt={report.pulled_at}
        now={new Date()}
        sellerName={(seller.display_name as string) || (seller.handle as string)}
      />
    ),
    {
      ...VALUE_IMAGE_SIZE,
      fonts,
      headers: { 'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=120' },
    },
  );
}
