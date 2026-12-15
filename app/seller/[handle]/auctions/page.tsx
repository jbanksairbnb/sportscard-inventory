import type React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SCLogo from '@/components/SCLogo';
import { loadAuctions } from './loadAuctions';
import PublicAuctionLots from './PublicAuctionLots';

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

  const lotCount = data.auctions.reduce((n, a) => n + a.lots.length, 0);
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
  const data = await loadAuctions(handle);
  if (!data) notFound();

  const { seller, auctions } = data;
  const lotCount = auctions.reduce((n, a) => n + a.lots.length, 0);

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(248,236,208,0.96)', backdropFilter: 'blur(8px)',
        borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 16 }}>
          <Link href={`/seller/${encodeURIComponent(seller.handle)}`} style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
            <SCLogo size={40} />
            <div style={{ lineHeight: 0.95 }}>
              <div className="wordmark" style={{ fontSize: 20, color: 'var(--orange)' }}>Sports</div>
              <div className="display" style={{ fontSize: 12, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
            </div>
          </Link>
          <div style={{ marginLeft: 'auto' }}>
            <Link href={`/seller/${encodeURIComponent(seller.handle)}`} className="btn btn-ghost btn-sm">Shop buy-it-now →</Link>
          </div>
        </div>
      </header>

      <section style={{
        background: 'linear-gradient(135deg, var(--plum) 0%, var(--plum-deep) 100%)',
        color: 'var(--cream)', borderBottom: '4px solid var(--orange)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '36px 20px 32px' }}>
          <div className="eyebrow" style={{ fontSize: 12, color: 'var(--mustard)', fontWeight: 700, marginBottom: 10 }}>
            ★ Live on Facebook ★
          </div>
          <h1 className="display" style={{ margin: 0, fontSize: 'clamp(28px, 5vw, 44px)', lineHeight: 1.05, color: 'var(--cream)' }}>
            {seller.displayName}&apos;s Live Auctions
          </h1>
          <p style={{ margin: '12px 0 0', fontSize: 15, maxWidth: 640, color: 'var(--cream-warm)', lineHeight: 1.5 }}>
            {lotCount > 0
              ? <>Every lot up for bid, with photos and the current high bid. Tap <strong>Bid Now</strong> on any card to jump straight to it on Facebook and bid in the comments.</>
              : <>No auctions are running right now. Check back soon!</>}
          </p>
          {lotCount > 0 && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
              <span style={pillStyle}>{auctions.length} auction{auctions.length === 1 ? '' : 's'}</span>
              <span style={pillStyle}>{lotCount} lot{lotCount === 1 ? '' : 's'}</span>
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
      </main>
    </div>
  );
}

const pillStyle: React.CSSProperties = {
  fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase',
  padding: '5px 12px', borderRadius: 100, background: 'rgba(245,233,208,0.14)',
  border: '1.5px solid rgba(245,233,208,0.35)', color: 'var(--cream)',
};
