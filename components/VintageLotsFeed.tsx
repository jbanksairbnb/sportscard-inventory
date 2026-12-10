'use client';

import React, { useEffect, useMemo, useState } from 'react';

// Vintage lot & partial-set deals (1953-1980 baseball) from the daily eBay
// scan (app/api/cron/vintage-lots). A list to vet: nothing here bids, buys
// or watches. Hide uses the same hidden-items list as the eBay hits feed.

type Lot = {
  item_id: string;
  title: string;
  item_url: string;
  image_url: string | null;
  years: number[];
  brand: string | null;
  card_count: number;
  price: number;
  shipping: number;
  price_per_card: number;
  ppc_limit: number;
  key_cards: string[];
  condition_label: string | null;
  condition_source: 'title' | 'listing' | 'photos' | null;
  condition_notes: string | null;
  buying_options: string[];
  end_date: string | null;
  seller: string | null;
  building_set: boolean;
  found_at: string;
};

type SortKey = 'best' | 'ppc' | 'ending' | 'newest';

function money(n: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);
}

function timeLeft(iso: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return null;
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function VintageLotsFeed() {
  const [lots, setLots] = useState<Lot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('best');
  const [auctionsOnly, setAuctionsOnly] = useState(false);

  useEffect(() => {
    fetch('/api/feed/vintage-lots')
      .then(async r => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'Could not load vintage lots');
        setLots(data.lots || []);
      })
      .catch(e => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  const shown = useMemo(() => {
    const list = auctionsOnly ? lots.filter(l => l.buying_options.includes('AUCTION')) : [...lots];
    if (sortBy === 'ppc') list.sort((a, b) => a.price_per_card / a.ppc_limit - b.price_per_card / b.ppc_limit);
    if (sortBy === 'ending') list.sort((a, b) => (a.end_date ? new Date(a.end_date).getTime() : Infinity) - (b.end_date ? new Date(b.end_date).getTime() : Infinity));
    if (sortBy === 'newest') list.sort((a, b) => b.found_at.localeCompare(a.found_at));
    return list;
  }, [lots, sortBy, auctionsOnly]);

  async function hide(itemId: string) {
    setLots(prev => prev.filter(l => l.item_id !== itemId));
    await fetch('/api/feed/ebay-hits/hide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId }),
    }).catch(() => {});
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 600 }}>
          Baseball lots &amp; partial sets, 1953–1980 · scanned daily · priced per card · condition stated or checked from photos
        </span>
        <label style={{ marginLeft: 'auto', fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={auctionsOnly} onChange={e => setAuctionsOnly(e.target.checked)} /> Auctions only
        </label>
        <select value={sortBy} onChange={e => setSortBy(e.target.value as SortKey)} style={{ padding: '6px 8px', fontSize: 12, border: '1.5px solid var(--rule)', borderRadius: 6, background: 'var(--paper)', color: 'var(--plum)', fontWeight: 600 }}>
          <option value="best">Sort: Best deal</option>
          <option value="ppc">Sort: Lowest price per card</option>
          <option value="ending">Sort: Ending soon</option>
          <option value="newest">Sort: Newest</option>
        </select>
      </div>

      {loading && <div className="mono" style={{ fontSize: 12, color: 'var(--ink-mute)' }}>Loading vintage lots…</div>}
      {error && <div className="panel" style={{ padding: 16, color: 'var(--rust)', fontSize: 13 }}>{error}</div>}
      {!loading && !error && shown.length === 0 && (
        <div className="panel" style={{ padding: 24, textAlign: 'center', fontSize: 13, color: 'var(--ink-soft)' }}>
          No vintage lots to vet right now. The scan runs once a day.
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {shown.map(l => <LotItem key={l.item_id} lot={l} onHide={() => hide(l.item_id)} />)}
      </div>
    </div>
  );
}

function LotItem({ lot, onHide }: { lot: Lot; onHide: () => void }) {
  const isAuction = lot.buying_options.includes('AUCTION');
  const left = isAuction ? timeLeft(lot.end_date) : null;
  const pctOfLimit = Math.round((lot.price_per_card / lot.ppc_limit) * 100);
  const conditionText = lot.condition_source === 'photos'
    ? `Photos: ${lot.condition_label || 'passed'}`
    : lot.condition_label ? `Stated: ${lot.condition_label}` : 'Condition passed';

  return (
    <article className="panel" style={{ padding: 16, display: 'flex', gap: 16, alignItems: 'stretch' }}>
      <div style={{ width: 115, height: 115, flexShrink: 0, background: 'var(--paper)', border: '2px solid var(--plum)', borderRadius: 8, overflow: 'hidden', display: 'grid', placeItems: 'center' }}>
        {lot.image_url
          ? <img loading="lazy" decoding="async" src={lot.image_url} alt={lot.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          : <span className="eyebrow" style={{ fontSize: 9, color: 'var(--ink-mute)' }}>No photo</span>}
      </div>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          <span className="chip" style={{ fontSize: 10, background: 'var(--mustard)', color: 'var(--plum)', border: '1.5px solid var(--plum)', fontWeight: 700 }}>
            ◆ {money(lot.price_per_card)}/card · {pctOfLimit}% of limit
          </span>
          {lot.building_set && (
            <span className="chip" style={{ fontSize: 10, background: 'var(--plum)', color: 'var(--paper)', border: '1.5px solid var(--plum)', fontWeight: 700 }}>★ Set you're building</span>
          )}
          {lot.key_cards.length > 0 && (
            <span className="chip chip-rust" style={{ fontSize: 10 }}>Names {lot.key_cards.join(', ')}</span>
          )}
          {left && <span className="chip chip-navy" style={{ fontSize: 10 }}>Auction · ends {left}</span>}
        </div>
        <h3 className="display" style={{ fontSize: 17, margin: '2px 0 6px', color: 'var(--plum)', lineHeight: 1.25 }}>{lot.title}</h3>
        <div style={{ fontSize: 12, color: 'var(--ink-mute)', marginBottom: 8 }}>
          <strong>{conditionText}</strong>
          {lot.condition_notes && <> · {lot.condition_notes}</>}
          {' · '}{lot.card_count} cards · {money(lot.price)} + {money(lot.shipping)} ship
          {lot.seller && <> · <span className="mono">{lot.seller}</span></>}
        </div>
        <div style={{ marginTop: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="stat-num" style={{ fontSize: 24, color: 'var(--orange)' }}>{money(lot.price + lot.shipping)}</span>
          <a href={lot.item_url} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">View on eBay →</a>
          <button onClick={onHide} className="btn btn-ghost btn-sm" title="Never show this listing again">🚫 Hide</button>
        </div>
      </div>
    </article>
  );
}
