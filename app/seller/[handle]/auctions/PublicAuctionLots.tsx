'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Thumb from '@/components/Thumb';
import type { PublicAuction, PublicLot } from './loadAuctions';

// Interactive half of the public live-auctions page: search + sort, a live
// countdown per auction, a photo lightbox, and a quiet refresh every minute
// so bidders watching the page see high bids move without reloading.

const REFRESH_MS = 60_000;

function fmtMoney(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n % 1 === 0 ? 0 : 2 }).format(n);
}

function countdown(endsAt: string | null, now: number): { text: string; urgent: boolean; over: boolean } | null {
  if (!endsAt) return null;
  const end = new Date(endsAt).getTime();
  if (Number.isNaN(end)) return null;
  const ms = end - now;
  if (ms <= 0) return { text: 'Bidding closed', urgent: true, over: true };
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const text = d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m ${sec}s` : `${m}m ${sec}s`;
  return { text, urgent: ms < 60 * 60 * 1000, over: false };
}

function fmtEnd(endsAt: string | null): string {
  if (!endsAt) return '';
  const d = new Date(endsAt);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

type SortKey = 'lot' | 'bid-desc' | 'bid-asc' | 'no-bids';

export default function PublicAuctionLots({ auctions }: { auctions: PublicAuction[] }) {
  const router = useRouter();
  // `now` starts null so server and client render the same markup; the
  // countdown fills in after hydration.
  const [now, setNow] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('lot');
  const [lightbox, setLightbox] = useState<{ photos: string[]; idx: number; title: string } | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const refresh = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, REFRESH_MS);
    return () => { clearInterval(tick); clearInterval(refresh); };
  }, [router]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
      if (e.key === 'ArrowRight') setLightbox(lb => lb && { ...lb, idx: (lb.idx + 1) % lb.photos.length });
      if (e.key === 'ArrowLeft') setLightbox(lb => lb && { ...lb, idx: (lb.idx - 1 + lb.photos.length) % lb.photos.length });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => auctions.map(a => {
    let lots = a.lots.filter(l => !q || `${l.lotNumber} ${l.title} ${l.description || ''} ${l.conditionLabel}`.toLowerCase().includes(q));
    lots = [...lots].sort((x, y) => {
      if (sort === 'bid-desc') return (y.highBid ?? -1) - (x.highBid ?? -1) || x.lotNumber - y.lotNumber;
      if (sort === 'bid-asc') return (x.highBid ?? x.startingBid ?? 0) - (y.highBid ?? y.startingBid ?? 0) || x.lotNumber - y.lotNumber;
      if (sort === 'no-bids') return Number(x.highBid !== null) - Number(y.highBid !== null) || x.lotNumber - y.lotNumber;
      return x.lotNumber - y.lotNumber;
    });
    return { ...a, lots };
  }).filter(a => a.lots.length > 0), [auctions, q, sort]);

  return (
    <>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 24 }}>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search player, year, set, lot #…"
          aria-label="Search lots"
          style={{ ...controlStyle, flex: '1 1 260px', minWidth: 0 }}
        />
        <select value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sort lots" style={controlStyle}>
          <option value="lot">Sort: Lot #</option>
          <option value="bid-desc">Highest bid first</option>
          <option value="bid-asc">Lowest price first</option>
          <option value="no-bids">No bids yet first</option>
        </select>
      </div>

      {shown.length === 0 && (
        <div className="panel-bordered" style={{ padding: '36px 28px', textAlign: 'center' }}>
          <div className="display" style={{ fontSize: 18, color: 'var(--plum)', marginBottom: 6 }}>No matches</div>
          <p style={{ color: 'var(--ink-mute)', fontSize: 13, margin: 0 }}>Try a different search.</p>
        </div>
      )}

      {shown.map(a => {
        const cd = now === null ? null : countdown(a.endsAt, now);
        const endLabel = fmtEnd(a.endsAt);
        return (
          <section key={a.id} style={{ marginBottom: 40 }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
              padding: '14px 18px', marginBottom: 16, borderRadius: 12,
              background: 'var(--paper)', border: '2px solid var(--plum)',
            }}>
              <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                <h2 className="display" style={{ margin: 0, fontSize: 22, color: 'var(--plum)', lineHeight: 1.15 }}>{a.title}</h2>
                {endLabel && (
                  <div style={{ fontSize: 13, color: 'var(--ink-soft)', marginTop: 4 }}>Ends {endLabel}</div>
                )}
              </div>
              {cd && (
                <div style={{
                  padding: '8px 14px', borderRadius: 10, textAlign: 'center',
                  background: cd.over ? 'var(--ink-mute)' : cd.urgent ? 'var(--rust)' : 'var(--teal)',
                  color: 'var(--cream)',
                }}>
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', opacity: 0.85 }}>
                    {cd.over ? 'Auction' : 'Ends in'}
                  </div>
                  <div className="mono" style={{ fontSize: 17, fontWeight: 700 }}>{cd.text}</div>
                </div>
              )}
              {a.postUrl && (
                <a href={a.postUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
                  Open FB post ↗
                </a>
              )}
            </div>

            <div style={{ display: 'grid', gap: 18, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
              {a.lots.map(l => (
                <LotCard
                  key={l.id}
                  lot={l}
                  closed={!!cd?.over}
                  onOpenPhoto={idx => setLightbox({ photos: l.photos, idx, title: l.title })}
                />
              ))}
            </div>
          </section>
        );
      })}

      <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--ink-mute)', marginTop: 8 }}>
        High bids update automatically. Bids are placed and confirmed in the Facebook comments.
      </p>

      {lightbox && (
        <div
          role="dialog"
          aria-label={lightbox.title}
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(20,10,26,0.9)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightbox.photos[lightbox.idx]}
            alt={lightbox.title}
            onClick={e => e.stopPropagation()}
            style={{ maxWidth: '94vw', maxHeight: '86vh', borderRadius: 12, display: 'block', boxShadow: '0 10px 40px rgba(0,0,0,0.5)' }}
          />
          {lightbox.photos.length > 1 && (
            <>
              <button aria-label="Previous photo" onClick={e => { e.stopPropagation(); setLightbox({ ...lightbox, idx: (lightbox.idx - 1 + lightbox.photos.length) % lightbox.photos.length }); }}
                style={{ ...navBtn, left: 12 }}>‹</button>
              <button aria-label="Next photo" onClick={e => { e.stopPropagation(); setLightbox({ ...lightbox, idx: (lightbox.idx + 1) % lightbox.photos.length }); }}
                style={{ ...navBtn, right: 12 }}>›</button>
            </>
          )}
          <button aria-label="Close" onClick={() => setLightbox(null)} style={{ ...navBtn, top: 16, right: 16, transform: 'none' }}>×</button>
        </div>
      )}
    </>
  );
}

function LotCard({ lot, closed, onOpenPhoto }: { lot: PublicLot; closed: boolean; onOpenPhoto: (idx: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const sold = lot.status === 'sold' || lot.status === 'paid';
  const hasBid = lot.highBid !== null;
  const desc = lot.description || '';
  const longDesc = desc.length > 140;

  return (
    <article className="panel-bordered" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      <span style={{
        position: 'absolute', top: 10, left: 10, zIndex: 2,
        background: 'var(--plum)', color: 'var(--cream)', fontWeight: 700, fontSize: 12,
        padding: '4px 10px', borderRadius: 100, letterSpacing: '0.04em',
      }}>LOT #{lot.lotNumber}</span>
      {sold && (
        <span style={{
          position: 'absolute', top: 10, right: 10, zIndex: 2,
          background: 'var(--mustard)', color: 'var(--plum)', fontWeight: 800, fontSize: 11,
          padding: '4px 10px', borderRadius: 100, letterSpacing: '0.08em',
        }}>{lot.status === 'paid' ? 'SOLD' : 'ENDED'}</span>
      )}

      <button
        type="button"
        onClick={() => lot.photos.length > 0 && onOpenPhoto(0)}
        aria-label={lot.photos.length > 0 ? `View photos of ${lot.title}` : 'No photo'}
        style={{
          width: '100%', aspectRatio: '1 / 1', background: 'var(--cream-warm)', border: 0, padding: 0,
          display: 'grid', placeItems: 'center', overflow: 'hidden',
          borderBottom: '2px solid var(--plum)', cursor: lot.photos.length > 0 ? 'zoom-in' : 'default',
        }}
      >
        {lot.photos.length > 0 ? (
          <Thumb url={lot.photos[0]} width={600} alt={lot.title}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        ) : (
          <span className="eyebrow" style={{ color: 'var(--ink-mute)' }}>No photo</span>
        )}
      </button>
      {lot.photos.length > 1 && (
        <div style={{ display: 'flex', gap: 6, padding: '8px 12px 0', overflowX: 'auto' }}>
          {lot.photos.slice(0, 5).map((p, i) => (
            <button key={p + i} type="button" onClick={() => onOpenPhoto(i)} aria-label={`Photo ${i + 1}`}
              style={{ width: 44, height: 44, flex: '0 0 auto', padding: 0, border: '1.5px solid var(--rule)', borderRadius: 6, overflow: 'hidden', background: 'var(--paper)', cursor: 'zoom-in' }}>
              <Thumb url={p} width={120} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </button>
          ))}
        </div>
      )}

      <div style={{ padding: '12px 16px 16px', flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h3 className="display" style={{ margin: 0, fontSize: 16, color: 'var(--plum)', lineHeight: 1.25 }}>{lot.title}</h3>
        {lot.conditionLabel && (
          <div className="eyebrow" style={{ fontSize: 10, color: 'var(--orange)' }}>{lot.conditionLabel}</div>
        )}
        {desc && (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.45, whiteSpace: 'pre-line' }}>
            {expanded || !longDesc ? desc : desc.slice(0, 140).trimEnd() + '…'}
            {longDesc && (
              <button type="button" onClick={() => setExpanded(v => !v)}
                style={{ marginLeft: 6, border: 0, background: 'none', padding: 0, color: 'var(--teal)', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
                {expanded ? 'Less' : 'More'}
              </button>
            )}
          </p>
        )}

        <div style={{
          marginTop: 'auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8,
          padding: '10px 12px', borderRadius: 10, background: 'var(--paper)', border: '1.5px solid var(--rule)',
        }}>
          <div>
            <div style={statLabel}>{sold ? 'Winning bid' : 'High bid'}</div>
            <div className="display" style={{ fontSize: 22, color: hasBid ? 'var(--teal-deep)' : 'var(--ink-mute)', lineHeight: 1.1 }}>
              {hasBid ? fmtMoney(lot.highBid) : 'No bids'}
            </div>
            {lot.leader && (
              <div style={{ fontSize: 12, color: 'var(--ink-soft)', marginTop: 2 }}>{lot.leader}</div>
            )}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={statLabel}>Starting bid</div>
            <div className="display" style={{ fontSize: 16, color: 'var(--plum)', lineHeight: 1.3 }}>{fmtMoney(lot.startingBid)}</div>
          </div>
        </div>

        {lot.bidUrl && !sold && !closed ? (
          <a href={lot.bidUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary" style={{ textAlign: 'center', justifyContent: 'center' }}>
            Bid Now ↗
          </a>
        ) : lot.bidUrl ? (
          <a href={lot.bidUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" style={{ textAlign: 'center', justifyContent: 'center' }}>
            View on Facebook ↗
          </a>
        ) : null}
      </div>
    </article>
  );
}

const controlStyle: React.CSSProperties = {
  padding: '10px 14px', fontSize: 14, border: '1.5px solid var(--plum)', borderRadius: 100,
  background: 'var(--cream)', color: 'var(--plum)', fontFamily: 'var(--font-body)',
};

const statLabel: React.CSSProperties = {
  fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ink-mute)',
};

const navBtn: React.CSSProperties = {
  position: 'absolute', top: '50%', transform: 'translateY(-50%)',
  width: 44, height: 44, borderRadius: 100, border: 0, cursor: 'pointer',
  background: 'rgba(245,233,208,0.92)', color: 'var(--plum)', fontSize: 26, fontWeight: 700, lineHeight: 1,
};
