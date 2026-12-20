import type React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SCLogo from '@/components/SCLogo';
import { loadAuctions, type PublicAuction } from './loadAuctions';
import PublicAuctionLots from './PublicAuctionLots';
import { loadRecentSales } from './loadRecentSales';
import RecentSales from './RecentSales';

// Public, read-only page of a seller's LIVE Facebook auctions — the link a
// seller drops in a Facebook post or group so bidders can browse every lot
// with photos, descriptions and current high bids in one place. No sign-in
// needed (/seller is a public path in proxy.ts). Bids are still placed on
// Facebook: each lot links to its comment (or the auction post).
// Data is trimmed to buyer-safe fields in loadAuctions.

export const dynamic = 'force-dynamic';

type Params = { handle: string };

export async function generateMetadata(props: { params: Promise<Params> }): Promise<Metadata> {
  const { handle } = await props.params;
  const data = await loadAuctions(handle);
  if (!data) return { title: 'Seller not found · Sports Collective' };

  const lotCount = countActiveLots(data.auctions);
  const title = `${data.seller.displayName} · Live Auctions`;
  const description = lotCount > 0
    ? `${lotCount} lot${lotCount === 1 ? '' : 's'} up for bid right now. See photos, descriptions and current high bids, then bid on Facebook.`
    : 'No live auctions right now — check back soon.';
  const image = data.auctions.flatMap(a => a.lots).find(l => l.photos.length > 0)?.photos[0];

  return {
    title: `${title} · Sports Collective`,
    description,
    openGraph: {
      title,
      description,
      type: 'website',
      siteName: 'Sports Collective',
      ...(image ? { images: [{ url: image }] } : {}),
    },
    twitter: { card: image ? 'summary_large_image' : 'summary', title, description },
  };
}

export default async function PublicAuctionsPage(props: { params: Promise<Params> }) {
  const { handle } = await props.params;
  const [data, recentSales] = await Promise.all([loadAuctions(handle), loadRecentSales(handle)]);
  if (!data) notFound();

  const { seller, auctions } = data;
  const lotCount = auctions.reduce((n, a) => n + a.lots.length, 0);
  // Only cards still open for bidding: not sold/paid, and their auction's
  // end time hasn't passed (the same rule the cards use for SOLD / ENDED).
  const activeCount = countActiveLots(auctions);

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(248,236,208,0.96)', backdropFilter: 'blur(8px)',
        borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            {seller.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={seller.avatarUrl} alt={seller.displayName} width={52} height={52}
                style={{ width: 52, height: 52, borderRadius: '50%', objectFit: 'cover', flex: '0 0 auto', border: '3px solid var(--orange)', boxShadow: '0 0 0 2px var(--plum)', background: 'var(--cream)' }} />
            ) : (
              <span aria-hidden style={{ width: 52, height: 52, borderRadius: '50%', flex: '0 0 auto', display: 'grid', placeItems: 'center', border: '3px solid var(--orange)', boxShadow: '0 0 0 2px var(--plum)', background: 'var(--plum)', color: 'var(--cream)', fontFamily: 'var(--font-display)', fontSize: 22 }}>
                {seller.displayName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="display" style={{ fontSize: 18, color: 'var(--plum)', lineHeight: 1.1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {seller.displayName}
            </span>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12, flex: '0 0 auto' }}>
            <SCLogo size={36} />
          </div>
        </div>
      </header>

      <section style={{
        background: 'linear-gradient(135deg, var(--plum) 0%, var(--plum-deep) 100%)',
        color: 'var(--cream)', borderBottom: '4px solid var(--orange)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '36px 20px 32px' }}>
          <h1 className="eyebrow" style={{ margin: 0, fontSize: 'clamp(24px, 4.5vw, 40px)', lineHeight: 1.1, letterSpacing: '0.1em', color: 'var(--mustard)', fontWeight: 700 }}>
            ★ Live on Facebook ★
          </h1>
          <p style={{ margin: '12px 0 0', fontSize: 15, maxWidth: 640, color: 'var(--cream-warm)', lineHeight: 1.5 }}>
            {lotCount > 0
              ? <>Every card up for bid, with photos and the current high bid. Tap <strong>Bid Now</strong> on any card to jump straight to it on Facebook and bid in the comments.</>
              : <>No auctions are running right now. Check back soon!</>}
          </p>
          <div style={{
            marginTop: 16, maxWidth: 640, padding: '10px 14px', borderRadius: 10,
            background: 'rgba(229,181,61,0.14)', border: '1.5px solid var(--mustard)',
            fontSize: 13.5, lineHeight: 1.5, color: 'var(--cream)',
          }}>
            <strong style={{ color: 'var(--mustard)' }}>Please note:</strong> Access to the auctions requires membership in the Facebook group, and bid amounts may have changed since this page was last updated.
          </div>
          {activeCount > 0 && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
              <span style={pillStyle}>{activeCount} card{activeCount === 1 ? '' : 's'} up for bid</span>
            </div>
          )}
        </div>
      </section>

      <main style={{ maxWidth: 1280, margin: '0 auto', padding: '28px 20px 80px' }}>
        {lotCount === 0 ? (
          <div className="panel-bordered" style={{ padding: '48px 32px', textAlign: 'center' }}>
            <div className="display" style={{ fontSize: 20, color: 'var(--plum)', marginBottom: 8 }}>Nothing on the block</div>
            <p style={{ color: 'var(--ink-mute)', fontSize: 14, margin: '0 0 20px' }}>
              Follow along on Facebook for the next auction, or browse cards available now.
            </p>
            <Link href={`/seller/${encodeURIComponent(seller.handle)}`} className="btn btn-primary btn-sm">Browse the storefront</Link>
          </div>
        ) : (
          <PublicAuctionLots auctions={auctions} />
        )}
        <RecentSales sales={recentSales} />
      </main>
    </div>
  );
}

function countActiveLots(auctions: PublicAuction[], now = Date.now()): number {
  return auctions.reduce((n, a) => {
    const end = a.endsAt ? new Date(a.endsAt).getTime() : NaN;
    if (!Number.isNaN(end) && end <= now) return n;
    return n + a.lots.filter(l => l.status === 'open').length;
  }, 0);
}

const pillStyle: React.CSSProperties = {
  fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase',
  padding: '5px 12px', borderRadius: 100, background: 'rgba(245,233,208,0.14)',
  border: '1.5px solid rgba(245,233,208,0.35)', color: 'var(--cream)',
};
