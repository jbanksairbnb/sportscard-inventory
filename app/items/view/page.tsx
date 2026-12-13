'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import SCLogo from '@/components/SCLogo';
import Thumb from '@/components/Thumb';
import SetValueStats, { type CardValueStat } from '@/components/SetValueStats';
import ValueDetailModal from '@/components/ValueDetailModal';
import ValueUpdateModal from '@/components/ValueUpdateModal';
import MarketResearchModal from '@/components/MarketResearchModal';
import { cardValueKey, trendFromRows, type Trend, type ValueHistoryRow } from '@/lib/cardValueHistory';
import { descriptorForItem } from '@/lib/cardDescriptor';
import { recordManualValueMark } from '@/lib/recordValueMark';
import {
  ITEM_TYPES, compareDefault, itemConditionLabel, itemTotals, withValuePoint,
  type CollectionItem, type ItemType,
} from '@/lib/collectionItems';

// Read-only browse of Singles & Items, laid out like a set's View Inventory:
// value stats, then every item as a photo tile (or a list row). The value is
// the one thing editable here — click it to type a price or research comps.
// Editing anything else happens on /items.

const fmtMoney = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);

type ImageItem = { url: string; label: string; side: 'Front' | 'Back' };

function toItem(r: any): CollectionItem {
  return {
    ...r,
    condition: r.condition === 'graded' ? 'graded' : 'raw',
    qty: Number(r.qty), cost: Number(r.cost), value: Number(r.value),
    sale_price: r.sale_price === null || r.sale_price === undefined ? null : Number(r.sale_price),
    owned: r.owned !== false,
    value_history: Array.isArray(r.value_history) ? r.value_history : [],
  } as CollectionItem;
}

const whoOf = (i: CollectionItem) =>
  [i.first_name, i.last_name].map(s => (s ?? '').trim()).filter(Boolean).join(' ');
const titleOf = (i: CollectionItem) => whoOf(i) || (i.description ?? '').trim() || 'Item';

function MovementBadge({ trend }: { trend: Trend }) {
  const color = trend.direction === 'up' ? 'var(--teal)' : trend.direction === 'down' ? 'var(--rust)' : 'var(--ink-mute)';
  const arrow = trend.direction === 'up' ? '▲' : trend.direction === 'down' ? '▼' : '→';
  const label = trend.pct !== null ? `${trend.pct >= 0 ? '+' : ''}${trend.pct.toFixed(0)}%` : '';
  return (
    <span title={`Latest $${trend.latest.toFixed(2)} vs prior $${trend.previous.toFixed(2)}`}
      style={{ fontSize: 11, fontWeight: 700, color, whiteSpace: 'nowrap' }}>
      {arrow}{label}
    </span>
  );
}

function ImageLightbox({ items, startIdx, onClose }: { items: ImageItem[]; startIdx: number; onClose: () => void }) {
  const [idx, setIdx] = useState(Math.max(0, Math.min(startIdx, items.length - 1)));
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowLeft') { setIdx(i => (i - 1 + items.length) % items.length); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { setIdx(i => (i + 1) % items.length); e.preventDefault(); }
      else if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items.length, onClose]);
  if (!items.length) return null;
  const current = items[idx];
  const arrowBtn: React.CSSProperties = {
    background: 'rgba(42,20,52,0.7)', color: 'var(--cream)', border: 'none', borderRadius: 8,
    padding: '8px 16px', fontSize: 24, cursor: 'pointer', lineHeight: 1, pointerEvents: 'auto',
  };
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(42, 20, 52, 0.88)' }}>
      <div style={{ position: 'relative', padding: 16 }} onClick={e => e.stopPropagation()}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={current.url} alt={current.side} style={{ maxWidth: '90vw', maxHeight: '78vh', borderRadius: 12, display: 'block' }} />
        <div style={{ marginTop: 12, padding: '8px 14px', background: 'rgba(248,236,208,0.96)', border: '2px solid var(--plum)', borderRadius: 8, color: 'var(--plum)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span className="display" style={{ fontSize: 14 }}>{current.label}</span>
          <span className="eyebrow" style={{ fontSize: 10, color: 'var(--orange)' }}>{current.side}</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>{idx + 1} / {items.length}</span>
        </div>
        {items.length > 1 && (
          <div style={{ position: 'absolute', top: '40%', left: 0, right: 0, display: 'flex', justifyContent: 'space-between', padding: '0 4px', pointerEvents: 'none' }}>
            <button type="button" style={arrowBtn} title="Previous (←)" onClick={() => setIdx(i => (i - 1 + items.length) % items.length)}>‹</button>
            <button type="button" style={arrowBtn} title="Next (→)" onClick={() => setIdx(i => (i + 1) % items.length)}>›</button>
          </div>
        )}
        <button type="button" onClick={onClose} className="btn btn-sm" style={{ position: 'absolute', top: 4, right: 4 }}>✕ Close</button>
      </div>
    </div>
  );
}

export default function ItemsInventoryView() {
  const router = useRouter();
  const [userId, setUserId] = useState<string | null>(null);
  const [rows, setRows] = useState<CollectionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listView, setListView] = useState(false);
  const [ownedOnly, setOwnedOnly] = useState(true);
  const [typeFilter, setTypeFilter] = useState<'all' | ItemType>('all');
  const [search, setSearch] = useState('');
  const [historyByKey, setHistoryByKey] = useState<Record<string, ValueHistoryRow[]>>({});
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [researchId, setResearchId] = useState<string | null>(null);

  const loadHistory = useCallback(async (uid: string) => {
    const supabase = createClient();
    const hist: ValueHistoryRow[] = [];
    for (let from = 0; from < 50_000; from += 1000) {
      const { data: page, error } = await supabase.from('card_value_history').select('*')
        .eq('user_id', uid).eq('set_slug', 'items').order('created_at', { ascending: true })
        .range(from, from + 999);
      if (error || !page) break;
      hist.push(...(page as unknown as ValueHistoryRow[]));
      if (page.length < 1000) break;
    }
    const groups: Record<string, ValueHistoryRow[]> = {};
    for (const h of hist) {
      const key = cardValueKey({
        year: h.card_year, brand: h.card_brand, card_number: h.card_number,
        grade: h.card_grade, grading_company: h.card_grading_company, raw_grade: h.card_raw_grade,
      });
      (groups[key] ||= []).push(h);
    }
    setHistoryByKey(groups);
  }, []);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      setUserId(user.id);
      const all: CollectionItem[] = [];
      for (let from = 0; from < 50_000; from += 1000) {
        const { data, error } = await supabase.from('collection_items').select('*')
          .eq('user_id', user.id).order('sort_order').order('created_at').order('id').range(from, from + 999);
        if (error || !data) break;
        all.push(...(data as any[]).map(toItem));
        if (data.length < 1000) break;
      }
      setRows(all.sort(compareDefault));
      await loadHistory(user.id);
      setLoading(false);
    })();
  }, [router, loadHistory]);

  const keyOf = useCallback((i: CollectionItem) => cardValueKey(descriptorForItem(i)), []);
  const chronoOf = useCallback((i: CollectionItem) =>
    (historyByKey[keyOf(i)] || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at)), [historyByKey, keyOf]);
  const trendOf = useCallback((i: CollectionItem) =>
    trendFromRows(chronoOf(i).map(h => ({ market_value: h.market_value, created_at: h.created_at }))), [chronoOf]);

  const displayed = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (ownedOnly && !r.owned) return false;
      if (typeFilter !== 'all' && r.item_type !== typeFilter) return false;
      if (!q) return true;
      return [r.first_name, r.last_name, r.brand, r.description, r.year, r.tag_number]
        .some(v => String(v ?? '').toLowerCase().includes(q));
    });
  }, [rows, ownedOnly, typeFilter, search]);

  // Value roll-up over owned items, one entry per item (quantity included).
  const stats: CardValueStat[] = useMemo(() => rows.filter(r => r.owned && r.value > 0).map(r => {
    const chrono = chronoOf(r);
    return {
      key: r.id,
      name: titleOf(r),
      conditionLabel: itemConditionLabel(r),
      latest: itemTotals(r).worth,
      trend: trendOf(r),
      latestMarkAt: chrono.length ? chrono[chrono.length - 1].created_at : null,
      onClick: chrono.length ? () => setHistoryId(r.id) : undefined,
    };
  }), [rows, chronoOf, trendOf]);

  const lightboxItems: ImageItem[] = useMemo(() => displayed.flatMap(r => [
    ...(r.image_1 ? [{ url: r.image_1, label: titleOf(r), side: 'Front' as const }] : []),
    ...(r.image_2 ? [{ url: r.image_2, label: titleOf(r), side: 'Back' as const }] : []),
  ]), [displayed]);
  const openLightbox = (url: string) => setLightboxIdx(Math.max(0, lightboxItems.findIndex(x => x.url === url)));

  // Save a new per-unit value: the item row (with a dated point) plus a
  // manual mark on its price history. Photos and everything else untouched.
  const saveValue = useCallback(async (id: string, value: number, recordMark: boolean) => {
    const r = rows.find(x => x.id === id);
    if (!r || !userId) return;
    const v = Math.round(value * 100) / 100;
    const history = withValuePoint(r.value_history, v);
    setRows(prev => prev.map(x => (x.id === id ? { ...x, value: v, value_history: history } : x)));
    const { error } = await createClient().from('collection_items')
      .update({ value: v, value_history: history, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { alert('Couldn’t save the value: ' + error.message); return; }
    if (recordMark && v > 0) await recordManualValueMark(userId, descriptorForItem(r), v);
    await loadHistory(userId);
  }, [rows, userId, loadHistory]);

  const editRow = rows.find(r => r.id === editId) ?? null;
  const historyRow = rows.find(r => r.id === historyId) ?? null;
  const researchRow = rows.find(r => r.id === researchId) ?? null;
  const researchCard = useMemo(
    () => (researchRow ? descriptorForItem(researchRow)
      : { year: null, brand: null, card_number: null, player: null, grade: null, grading_company: null, raw_grade: null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [researchRow?.id],
  );

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <SCLogo size={80} />
          <p className="eyebrow" style={{ marginTop: 20, color: 'var(--ink-mute)' }}>Loading inventory…</p>
        </div>
      </div>
    );
  }

  const valueButton = (r: CollectionItem, big: boolean) => (
    <button type="button" onClick={() => setEditId(r.id)} title="Update value — type a number or research the market"
      style={{ background: 'transparent', border: 0, padding: 0, cursor: 'pointer',
        color: r.value > 0 ? 'var(--orange)' : 'var(--ink-mute)',
        fontFamily: big ? 'var(--font-display)' : 'var(--font-mono)', fontSize: big ? 16 : 13, fontWeight: big ? undefined : 700,
        textDecoration: 'underline', textDecorationThickness: 1, textUnderlineOffset: 2 }}>
      {r.value > 0 ? fmtMoney(r.value) : '＋ Set value'}
    </button>
  );
  const thumbs = (r: CollectionItem, size: number) => (
    <div style={{ display: 'flex', gap: 8 }}>
      {[r.image_1, r.image_2].map((url, i) => url && (
        <Thumb key={i} url={url} width={size * 2.5} alt={i ? 'Back' : 'Front'} onClick={() => openLightbox(url)}
          style={{ width: size, height: size, objectFit: 'cover', borderRadius: 8, border: '2px solid var(--plum)', cursor: 'pointer' }} />
      ))}
    </div>
  );

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50, background: 'rgba(248, 236, 208, 0.94)',
        backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1400, margin: '0 auto', padding: '10px 28px', display: 'flex', alignItems: 'center', gap: 20 }}>
          <Link href="/home" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', flexShrink: 0 }}>
            <SCLogo size={40} />
            <div style={{ lineHeight: 0.95 }}>
              <div className="wordmark" style={{ fontSize: 20, color: 'var(--orange)' }}>Sports</div>
              <div className="display" style={{ fontSize: 12, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
            </div>
          </Link>
          <Link href="/items" className="btn btn-outline btn-sm" style={{ flexShrink: 0 }}>← Edit</Link>
          <div className="display" style={{ fontSize: 18, color: 'var(--plum)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Singles &amp; Items
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <button type="button" onClick={() => setListView(v => !v)} className={`btn btn-sm ${listView ? 'btn-primary' : 'btn-ghost'}`}>
              {listView ? 'Grid' : 'List'}
            </button>
            <button type="button" onClick={() => setOwnedOnly(v => !v)} className={`btn btn-sm ${ownedOnly ? 'btn-primary' : 'btn-ghost'}`}>
              {ownedOnly ? 'Owned Only' : 'All Items'}
            </button>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', fontWeight: 700 }}>{displayed.length} items</span>
          </div>
        </div>
      </header>

      <div style={{ maxWidth: 1400, margin: '0 auto', padding: '28px 28px 80px' }}>
        <SetValueStats stats={stats} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '4px 0 12px' }}>
          <div className="display" style={{ fontSize: 20, color: 'var(--plum)', marginRight: 8 }}>The Collection</div>
          {([{ value: 'all', label: 'All' }, ...ITEM_TYPES.map(t => ({ value: t.value, label: t.label + 's' }))] as { value: 'all' | ItemType; label: string }[]).map(t => (
            <button key={t.value} type="button" onClick={() => setTypeFilter(t.value)}
              className={`btn btn-sm ${typeFilter === t.value ? 'btn-primary' : 'btn-ghost'}`}>{t.label}</button>
          ))}
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search…"
            style={{ marginLeft: 'auto', background: 'var(--cream)', border: '1.5px solid var(--plum)', borderRadius: 6, padding: '5px 10px', fontSize: 12, color: 'var(--plum)', width: 220 }} />
        </div>

        {displayed.length === 0 ? (
          <div className="panel-bordered" style={{ padding: '48px 32px', textAlign: 'center' }}>
            <div className="display" style={{ fontSize: 22, color: 'var(--plum)', marginBottom: 8 }}>No items to display</div>
            <p style={{ color: 'var(--ink-soft)', fontSize: 14, margin: 0 }}>
              {rows.length ? 'Nothing matches that filter.' : <>Nothing here yet — add or import items on the <Link href="/items" style={{ color: 'var(--teal)' }}>Singles page</Link>.</>}
            </p>
          </div>
        ) : listView ? (
          <div className="panel-bordered" style={{ overflow: 'hidden', padding: 0 }}>
            <table style={{ minWidth: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--plum)' }}>
                  {['Year · Brand', 'Player', 'Description', 'Condition', 'Qty', 'Value ea.', 'Total', 'Images'].map(h => (
                    <th key={h} style={{ padding: '10px 14px', textAlign: 'left', fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--mustard)', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody style={{ background: 'var(--cream)' }}>
                {displayed.map(r => {
                  const trend = trendOf(r);
                  return (
                    <tr key={r.id} style={{ borderTop: '1.5px solid var(--cream-warm)', opacity: r.owned ? 1 : 0.6 }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--cream-warm)')}
                      onMouseLeave={e => (e.currentTarget.style.background = '')}>
                      <td className="eyebrow" style={{ padding: '10px 14px', fontSize: 10.5, color: 'var(--orange)', whiteSpace: 'nowrap' }}>{[r.year, r.brand].filter(Boolean).join(' · ')}</td>
                      <td className="display" style={{ padding: '10px 14px', fontSize: 12, color: 'var(--plum)' }}>{whoOf(r)}</td>
                      <td style={{ padding: '10px 14px', fontSize: 12.5, color: 'var(--ink-soft)' }}>{r.description}</td>
                      <td className="eyebrow" style={{ padding: '10px 14px', fontSize: 11, color: 'var(--ink-mute)', whiteSpace: 'nowrap' }}>{itemConditionLabel(r)}</td>
                      <td className="mono" style={{ padding: '10px 14px', fontSize: 12, color: 'var(--ink-soft)' }}>{r.qty}</td>
                      <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{valueButton(r, false)}{trend && <MovementBadge trend={trend} />}</div>
                      </td>
                      <td className="mono" style={{ padding: '10px 14px', fontSize: 12, fontWeight: 700, color: 'var(--plum)' }}>{fmtMoney(itemTotals(r).worth)}</td>
                      <td style={{ padding: '10px 14px' }}>{thumbs(r, 72)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
            {displayed.map(r => {
              const trend = trendOf(r);
              const details = [itemConditionLabel(r), r.qty > 1 ? `Qty ${r.qty}` : '', r.tag_number ? `Tag ${r.tag_number}` : ''].filter(Boolean).join('  ·  ');
              return (
                <div key={r.id} className="panel" style={{ padding: '14px 16px', position: 'relative', opacity: r.owned ? 1 : 0.6 }}>
                  <div style={{ position: 'absolute', top: 10, right: 10, background: r.owned ? 'var(--teal)' : 'var(--ink-mute)', color: 'var(--cream)', fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', padding: '2px 7px', borderRadius: 100 }}>
                    {r.owned ? 'OWNED' : 'LISTED / SOLD'}
                  </div>
                  <div className="eyebrow" style={{ fontSize: 10.5, color: 'var(--orange)', marginBottom: 4, paddingRight: 70 }}>
                    {[r.year, r.brand].filter(Boolean).join(' · ') || ITEM_TYPES.find(t => t.value === r.item_type)?.label}
                  </div>
                  <div className="display" style={{ fontSize: 14, color: 'var(--plum)', marginBottom: 2 }}>{titleOf(r)}</div>
                  {whoOf(r) && r.description && (
                    <div style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 4 }}>{r.description}</div>
                  )}
                  {details && <div className="eyebrow" style={{ fontSize: 11, color: 'var(--ink-soft)', marginBottom: 6 }}>{details}</div>}
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                    <span className="eyebrow" style={{ fontSize: 9.5, color: 'var(--ink-mute)' }}>VALUE</span>
                    {valueButton(r, true)}
                    {trend && <MovementBadge trend={trend} />}
                  </div>
                  {(r.image_1 || r.image_2) && <div style={{ marginTop: 8 }}>{thumbs(r, 128)}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {lightboxIdx !== null && lightboxItems.length > 0 && (
        <ImageLightbox items={lightboxItems} startIdx={lightboxIdx} onClose={() => setLightboxIdx(null)} />
      )}

      <ValueDetailModal open={!!historyRow} onClose={() => setHistoryId(null)}
        cardTitle={historyRow ? titleOf(historyRow) : ''} conditionLabel={historyRow ? itemConditionLabel(historyRow) : ''}
        history={historyRow ? historyByKey[keyOf(historyRow)] || [] : []} />

      <ValueUpdateModal open={!!editRow} onClose={() => setEditId(null)}
        cardTitle={editRow ? titleOf(editRow) : ''} conditionLabel={editRow ? itemConditionLabel(editRow) : ''}
        currentValue={editRow && editRow.value > 0 ? editRow.value : null}
        imageFront={editRow?.image_1} imageBack={editRow?.image_2}
        hasHistory={!!editRow && chronoOf(editRow).length > 0}
        onSave={v => { if (editRow) saveValue(editRow.id, v, true); }}
        onResearch={() => { if (editRow) setResearchId(editRow.id); }}
        onViewHistory={() => { if (editRow) setHistoryId(editRow.id); }} />

      <MarketResearchModal open={!!researchRow}
        onClose={() => { setResearchId(null); if (userId) loadHistory(userId); }}
        card={researchCard}
        onApply={v => { if (researchRow) saveValue(researchRow.id, v, false); }} />
    </div>
  );
}
