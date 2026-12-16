'use client';

import React, { useState } from 'react';
import Thumb from '@/components/Thumb';
import type { RecentSale } from './loadRecentSales';

// "Recent Sales" grid at the bottom of the public live-auctions page: what
// cards in the seller's past Facebook auctions sold for. Shows a page of
// cards at a time with a "Show more" button.

const PAGE = 12;

function fmtMoney(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n % 1 === 0 ? 0 : 2 }).format(n);
}

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
}

export default function RecentSales({ sales }: { sales: RecentSale[] }) {
  const [shown, setShown] = useState(PAGE);
  if (sales.length === 0) return null;

  return (
    <section aria-labelledby="recent-sales-heading" style={{ marginTop: 56, paddingTop: 28, borderTop: '3px solid var(--plum)' }}>
      <h2 id="recent-sales-heading" className="eyebrow" style={{ margin: 0, fontSize: 'clamp(20px, 3.5vw, 28px)', letterSpacing: '0.1em', color: 'var(--plum)', fontWeight: 700 }}>
        ★ Recent Sales ★
      </h2>
      <p style={{ margin: '8px 0 20px', fontSize: 14, color: 'var(--ink-soft)', maxWidth: 640, lineHeight: 1.5 }}>
        What cards in recent auctions sold for.
      </p>

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(170px, calc(50% - 6px)), 1fr))' }}>
        {sales.slice(0, shown).map(s => (
          <article key={s.id} className="panel-bordered" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div style={{
              width: '100%', aspectRatio: '1 / 1', background: 'var(--cream-warm)',
              display: 'grid', placeItems: 'center', overflow: 'hidden', borderBottom: '2px solid var(--plum)',
            }}>
              {s.photo ? (
                <Thumb url={s.photo} width={400} alt={s.title} loading="lazy"
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                <span className="eyebrow" style={{ color: 'var(--ink-mute)' }}>No photo</span>
              )}
            </div>
            <div style={{ padding: '10px 12px 12px', flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h3 className="display" style={{ margin: 0, fontSize: 13.5, color: 'var(--plum)', lineHeight: 1.25 }}>{s.title}</h3>
              {s.conditionLabel && (
                <div className="eyebrow" style={{ fontSize: 9.5, color: 'var(--orange)' }}>{s.conditionLabel}</div>
              )}
              <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                <span className="display" style={{ fontSize: 18, color: 'var(--teal-deep)', lineHeight: 1.15 }}>{fmtMoney(s.price)}</span>
                {s.soldAt && <span style={{ fontSize: 11, color: 'var(--ink-mute)' }}>{fmtDate(s.soldAt)}</span>}
              </div>
            </div>
          </article>
        ))}
      </div>

      {shown < sales.length && (
        <div style={{ textAlign: 'center', marginTop: 18 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShown(n => n + PAGE)}>
            Show more sales
          </button>
        </div>
      )}
    </section>
  );
}
