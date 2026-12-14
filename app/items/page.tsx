'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { parseCsv, toCsv } from '@/lib/csv';
import SCLogo from '@/components/SCLogo';
import Thumb from '@/components/Thumb';
import MarketResearchModal from '@/components/MarketResearchModal';
import { cardValueKey, trendFromRows, type Trend } from '@/lib/cardValueHistory';
import { descriptorForItem } from '@/lib/cardDescriptor';
import { recordManualValueMark } from '@/lib/recordValueMark';
import { RAW_GRADES } from '@/lib/listingTitle';
import { cropScanPadding } from '@/lib/scanAutoCrop';
import { setImageStoragePath, uploadCardImageWithThumb, removeCardImageByUrl } from '@/lib/upload-card-image';
import { pruneCardImages } from '@/lib/image-cleanup';
import { ITEMS_SLUG } from '@/lib/itemsSource';
import {
  GRADING_COMPANIES, ITEM_TYPES, NUMERIC_GRADES, autoSlashDate, displayToIso, emptyItem, isoToDisplay,
  defaultOrderIds, itemTotals, parseItemRows, planReplaceImport, sortedIds, withValuePoint,
  type CollectionItem, type Condition, type ItemDraft, type ItemType, type ParsedItem, type SortKey, type SortState,
} from '@/lib/collectionItems';

// Singles, boxes, packs and anything else tracked outside a set. The columns
// follow the set tables (raw/graded, grade, cost, value, where and when it was
// bought, photos, a Sell action) minus what only makes sense for a set (Owned,
// targets). Edited inline like a spreadsheet; each row saves when you leave a
// cell. Changing a value logs a dated price point so the Collection Value
// tracker can look back.

const money = (n: number) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${money(Math.abs(n))}`;
const tone = (n: number) => (n > 0.5 ? 'var(--teal)' : n < -0.5 ? 'var(--rust)' : 'var(--ink-mute)');

const EMPTY_CARD = { year: null, brand: null, card_number: null, player: null, grade: null, grading_company: null, raw_grade: null };

// Columns after the frozen Type and Player blocks, in display order.
type Col = { key: SortKey | null; label: string; right?: boolean; center?: boolean };
const COLUMNS: Col[] = [
  { key: 'tag_number', label: 'Tag #' }, { key: 'year', label: 'Year' }, { key: 'brand', label: 'Brand' },
  { key: 'condition', label: 'Raw / Graded' }, { key: 'raw_grade', label: 'Raw Grade' },
  { key: 'grading_company', label: 'Grading Co.' }, { key: 'grade', label: 'Grade' },
  { key: 'qty', label: 'Qty', right: true }, { key: 'cost', label: 'Cost ea.', right: true },
  { key: 'invested', label: 'Invested', right: true }, { key: 'value', label: 'Value ea.', right: true },
  { key: 'total', label: 'Total', right: true }, { key: 'gain', label: 'Gain / loss', right: true },
  { key: 'sale_price', label: 'Sale Price', right: true }, { key: 'date_purchased', label: 'Date Purchased' },
  { key: 'purchased_from', label: 'Purchased From' },
  { key: null, label: 'Image 1', center: true }, { key: null, label: 'Image 2', center: true },
  { key: null, label: 'Sell', center: true }, { key: null, label: '' },
];

// The set tables' look: cream bordered inputs, plum/mustard sticky headers,
// striped rows, and the first columns frozen while the rest scroll.
const CELL_INPUT: React.CSSProperties = {
  background: 'var(--cream)', border: '1.5px solid var(--plum)',
  borderRadius: 6, padding: '3px 7px', fontSize: 12,
  fontFamily: 'var(--font-body)', color: 'var(--plum)', width: '100%', boxSizing: 'border-box',
};
const CELL_SELECT: React.CSSProperties = { ...CELL_INPUT, cursor: 'pointer' };
const TH_STYLE: React.CSSProperties = {
  padding: '10px 12px', textAlign: 'left', whiteSpace: 'nowrap',
  background: 'var(--plum)', color: 'var(--mustard)',
  fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700,
  letterSpacing: '0.15em', textTransform: 'uppercase',
  position: 'sticky', top: 0, zIndex: 10,
};
const TD: React.CSSProperties = { padding: '6px 8px', verticalAlign: 'top' };
const TD_NUM: React.CSSProperties = { ...TD, paddingTop: 10, textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 12.5, whiteSpace: 'nowrap', color: 'var(--plum)' };
const FROZEN_W = { type: 104, player: 300 };
const FROZEN_LEFT = { type: 0, player: FROZEN_W.type };
const FROZEN_RIGHT_BORDER: React.CSSProperties = { boxShadow: 'inset -2px 0 0 var(--plum)' };
const thFrozen = (left: number, width: number, extra: React.CSSProperties = {}): React.CSSProperties =>
  ({ ...TH_STYLE, left, width, minWidth: width, zIndex: 30, ...extra });
const tdFrozen = (left: number, width: number, bg: string, extra: React.CSSProperties = {}): React.CSSProperties =>
  ({ ...TD, position: 'sticky', left, width, minWidth: width, background: bg, zIndex: 5, ...extra });

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="panel" style={{ padding: '14px 18px' }}>
      <div className="eyebrow" style={{ fontSize: 9.5, color: 'var(--ink-mute)', marginBottom: 4 }}>{label}</div>
      <div className="display" style={{ fontSize: 26, fontWeight: 700, color: color || 'var(--plum)', lineHeight: 1.1 }}>{value}</div>
      {sub && <div className="mono" style={{ fontSize: 11, color: 'var(--ink-soft)', fontWeight: 600, marginTop: 3 }}>{sub}</div>}
    </div>
  );
}

// Excel cells can hold numbers, text, dates, formulas ({ result }) or rich text.
function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    return `${String(v.getUTCMonth() + 1).padStart(2, '0')}/${String(v.getUTCDate()).padStart(2, '0')}/${v.getUTCFullYear()}`;
  }
  if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: unknown; richText?: { text: string }[] };
    if (o.result !== undefined) return cellText(o.result);
    if (typeof o.text === 'string') return o.text;
    if (Array.isArray(o.richText)) return o.richText.map(t => t.text).join('');
    return '';
  }
  return String(v);
}

async function readSpreadsheet(file: File): Promise<string[][]> {
  if (/\.xlsx$/i.test(file.name)) {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    const ws = wb.worksheets[0];
    const out: string[][] = [];
    ws?.eachRow({ includeEmpty: false }, row => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (c, i) => { cells[i - 1] = cellText(c.value); });
      out.push(Array.from(cells, c => c ?? ''));
    });
    return out;
  }
  return parseCsv(await file.text());
}

// A database row as an item. Columns added after the table first shipped are
// absent until their migration runs, and read as their defaults until then.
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

// "#360 PSA 7" → "360": the card number written in a description, if any.
function cardNumberIn(desc: string | null): string {
  return /#\s*([A-Za-z0-9-]+)/.exec(desc ?? '')?.[1] ?? '';
}

const MIGRATION_HINT = 'This needs the 20261017_collection_items_details.sql migration. Run it in Supabase, then reload.';
const friendlyError = (msg: string) => (/column|schema cache/i.test(msg) ? `${msg} — ${MIGRATION_HINT}` : msg);

function ImageCell({ url, label, onUpload, onView, onRemove }: {
  url: string | null; label: string; onUpload: (file: File) => Promise<void>; onView: () => void;
  onRemove: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try { await onUpload(file); } finally { setUploading(false); }
  }
  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <input ref={inputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFile} />
      {url ? (
        <div style={{ position: 'relative', width: 56, height: 56 }}>
          <Thumb url={url} width={160} alt={label} title="Click to view"
            onClick={onView}
            style={{ width: 56, height: 56, borderRadius: 8, border: '2px solid var(--plum)', objectFit: 'cover', cursor: 'pointer' }} />
          <button type="button" onClick={onRemove} title="Delete photo" aria-label={`Delete ${label}`}
            style={{
              position: 'absolute', top: -7, right: -7, width: 20, height: 20, borderRadius: '50%',
              border: '1.5px solid var(--cream)', background: 'var(--plum)', color: 'var(--cream)',
              fontSize: 11, fontWeight: 700, lineHeight: '16px', padding: 0, cursor: 'pointer',
            }}>✕</button>
        </div>
      ) : (
        <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading}
          style={{
            width: 56, height: 56, borderRadius: 8, border: '2px dashed var(--rule)', background: 'var(--paper)',
            color: 'var(--ink-mute)', fontSize: 10, fontWeight: 700,
            cursor: uploading ? 'not-allowed' : 'pointer', opacity: uploading ? 0.5 : 1,
          }}>
          {uploading ? '…' : `+ ${label}`}
        </button>
      )}
    </div>
  );
}

export default function ItemsPage() {
  const router = useRouter();
  const [userId, setUserId] = useState('');
  const [canSell, setCanSell] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<CollectionItem[]>([]);
  const [typeFilter, setTypeFilter] = useState<'all' | ItemType>('all');
  const [ownedFilter, setOwnedFilter] = useState<'all' | 'owned' | 'gone'>('all');
  const [search, setSearch] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // A parsed file waiting to be confirmed. `replace` updates the items already
  // here in place (photos kept) and removes ones the file no longer has.
  const [importing, setImporting] = useState<{
    items: ParsedItem[]; skipped: number; columns: string[]; asOf: string; replace: boolean;
  } | null>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The item whose market value is being researched, and each item's price
  // trend (latest value vs the last different one) for the ▲/▼ badge.
  const [researchId, setResearchId] = useState<string | null>(null);
  const [trends, setTrends] = useState<Record<string, Trend>>({});
  // Listings created from items (by item id), for the Sell column's link.
  const [listingsByItem, setListingsByItem] = useState<Record<string, { id: string; status: string }>>({});
  // Photo being viewed full size.
  const [lightbox, setLightbox] = useState<{ id: string; slot: 1 | 2 } | null>(null);
  const lightboxFile = useRef<HTMLInputElement>(null);
  // Date text being typed, per row (the stored value is a real date).
  const [dateDraft, setDateDraft] = useState<Record<string, string>>({});
  // Column sort. The order is worked out when a header is clicked (and rows
  // added or removed), not on every keystroke, so a row you are typing in stays
  // put instead of jumping as its own value changes. Click a header again to
  // re-sort after editing.
  const [sort, setSort] = useState<SortState | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);

  // Rows with unsaved edits, and the latest rows for blur handlers (which would
  // otherwise close over a stale render).
  const dirty = useRef<Set<string>>(new Set());
  const rowsRef = useRef<CollectionItem[]>([]);
  rowsRef.current = rows;
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      setUserId(user.id);

      // Sellers (and admins) get the Sell action, same gate as the set tables.
      const { data: prof } = await supabase.from('user_profiles').select('can_sell, is_admin').eq('user_id', user.id).maybeSingle();
      setCanSell(!!prof?.can_sell || !!prof?.is_admin || user.email === 'jbanks@sports-collective.com');

      // Paged: the API returns at most 1000 rows per request.
      const data: any[] = [];
      let err: { message: string } | null = null;
      for (let from = 0; from < 50_000; from += 1000) {
        const res = await supabase.from('collection_items')
          .select('*').eq('user_id', user.id).order('sort_order').order('created_at').order('id')
          .range(from, from + 999);
        if (res.error) { err = res.error; break; }
        data.push(...(res.data || []));
        if ((res.data || []).length < 1000) break;
      }
      if (err) {
        setError(/relation|does not exist|schema cache/i.test(err.message)
          ? 'The items table doesn’t exist yet. Run the 20261016_collection_items.sql migration in Supabase, then reload.'
          : err.message);
      } else {
        const loaded = data.map(toItem);
        setRows(loaded);
        setOrder(defaultOrderIds(loaded));
        const { data: linked } = await supabase.from('listings')
          .select('id, status, source_row_id')
          .eq('user_id', user.id).eq('source_set_slug', ITEMS_SLUG).neq('status', 'removed');
        const map: Record<string, { id: string; status: string }> = {};
        for (const l of (linked || []) as { id: string; status: string; source_row_id: string | null }[]) {
          if (l.source_row_id) map[l.source_row_id] = { id: l.id, status: l.status };
        }
        setListingsByItem(map);
      }
      setLoading(false);
    })();
  }, [router]);

  const loadTrends = useCallback(async () => {
    if (!userId) return;
    const { data } = await createClient().from('card_value_history')
      .select('card_year, card_brand, card_number, card_grade, card_grading_company, card_raw_grade, market_value, created_at')
      .eq('user_id', userId).eq('set_slug', 'items');
    const groups: Record<string, { market_value: number; created_at: string }[]> = {};
    for (const r of (data || []) as Array<Record<string, any>>) {
      const key = cardValueKey({
        year: r.card_year, brand: r.card_brand, card_number: r.card_number,
        grade: r.card_grade, grading_company: r.card_grading_company, raw_grade: r.card_raw_grade,
      });
      (groups[key] ||= []).push({ market_value: Number(r.market_value), created_at: r.created_at });
    }
    const out: Record<string, Trend> = {};
    for (const k of Object.keys(groups)) { const t = trendFromRows(groups[k]); if (t) out[k] = t; }
    setTrends(out);
  }, [userId]);
  useEffect(() => { loadTrends(); }, [loadTrends]);

  const edit = useCallback((id: string, patch: Partial<ItemDraft>) => {
    dirty.current.add(id);
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  }, []);

  const persist = useCallback(async (id: string, patch?: Partial<ItemDraft>) => {
    if (!dirty.current.has(id)) return;
    const base = rowsRef.current.find(x => x.id === id);
    if (!base) return;
    // `patch` carries an edit made in the same tick, before React has re-rendered
    // and refreshed rowsRef.
    const r = { ...base, ...patch };
    dirty.current.delete(id);
    const history = withValuePoint(r.value_history, r.value);
    if (history !== r.value_history) {
      setRows(prev => prev.map(x => (x.id === id ? { ...x, value_history: history } : x)));
    }
    const { error: err } = await createClient().from('collection_items').update({
      item_type: r.item_type, first_name: r.first_name, last_name: r.last_name, year: r.year,
      brand: r.brand, description: r.description, qty: r.qty, cost: r.cost, value: r.value,
      condition: r.condition, raw_grade: r.raw_grade, grading_company: r.grading_company, grade: r.grade,
      date_purchased: r.date_purchased, purchased_from: r.purchased_from, notes: r.notes,
      tag_number: r.tag_number, sale_price: r.sale_price, image_1: r.image_1, image_2: r.image_2,
      owned: r.owned, value_history: history, updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (err) { dirty.current.add(id); setSaveError(friendlyError(err.message)); return; }
    setSaveError(null);
    // A changed value is also a mark on the item's price history, so its trend
    // badge and research history reflect typed prices too. A value that came
    // from the research modal already has its mark and is skipped there.
    if (history !== r.value_history && r.value > 0) {
      const ok = await recordManualValueMark(r.user_id, descriptorForItem(r), r.value);
      if (ok) loadTrends();
    }
  }, [loadTrends]);

  // Edit and save in one step, for selects and other cells with no "leave the
  // cell" moment.
  const commit = useCallback((id: string, patch: Partial<ItemDraft>) => {
    edit(id, patch);
    void persist(id, patch);
  }, [edit, persist]);

  async function addItem() {
    if (!userId) return;
    setAdding(true);
    const { data, error: err } = await createClient().from('collection_items')
      .insert({ user_id: userId, ...emptyItem(), item_type: typeFilter === 'all' ? 'single' : typeFilter, sort_order: rows.length })
      .select('*').single();
    setAdding(false);
    if (err || !data) { setSaveError(friendlyError(err?.message || 'Could not add the item')); return; }
    setRows(prev => [...prev, toItem(data)]);
  }

  async function removeItem(r: CollectionItem) {
    if (!confirm(`Delete "${[r.first_name, r.last_name, r.description].filter(Boolean).join(' ') || 'this item'}"? This cannot be undone.`)) return;
    const supabase = createClient();
    const { error: err } = await supabase.from('collection_items').delete().eq('id', r.id);
    if (err) { setSaveError(err.message); return; }
    dirty.current.delete(r.id);
    setRows(prev => prev.filter(x => x.id !== r.id));
    // Photos go with the item unless a listing (or anything else) still uses them.
    if (userId) await pruneCardImages(supabase, userId, [r.image_1, r.image_2]);
  }

  // Photos --------------------------------------------------------------------
  async function uploadImage(item: CollectionItem, slot: 1 | 2, file: File) {
    if (!userId) return;
    const supabase = createClient();
    const trimmed = await cropScanPadding(file);
    const ext = trimmed.name.split('.').pop() || 'jpg';
    // Keyed on the item's id with a fresh token per upload, so a re-scan never
    // overwrites an object a listing made from this item still points at.
    const path = setImageStoragePath({ userId, slug: ITEMS_SLUG, rowKey: item.id, slot, ext });
    const { error: err } = await uploadCardImageWithThumb(supabase, path, trimmed, { upsert: true });
    if (err) { alert('Image upload failed: ' + err.message); return; }
    const { data } = supabase.storage.from('card-images').getPublicUrl(path);
    const url = `${data.publicUrl}?t=${Date.now()}`;
    if (!rowsRef.current.some(r => r.id === item.id)) {
      // Deleted while the photo was uploading — drop the orphan.
      await removeCardImageByUrl(supabase, url);
      return;
    }
    commit(item.id, slot === 1 ? { image_1: url } : { image_2: url });
  }

  async function removeImage(item: CollectionItem, slot: 1 | 2) {
    const url = slot === 1 ? item.image_1 : item.image_2;
    if (!url) return;
    if (!confirm(`Delete the ${slot === 1 ? 'front' : 'back'} photo of this item?`)) return;
    const patch = slot === 1 ? { image_1: null } : { image_2: null };
    edit(item.id, patch);
    await persist(item.id, patch);
    // The file goes too, unless a listing (or another line) still uses it.
    if (userId) await pruneCardImages(createClient(), userId, [url]);
  }

  // Selling -------------------------------------------------------------------
  async function listItem(source: CollectionItem) {
    // Save any half-typed edit on the line first, so the copy below and the
    // listing carry it.
    await persist(source.id);
    let item = rowsRef.current.find(x => x.id === source.id) ?? source;

    if (item.qty > 1) {
      // List one unit: take it off this line (Qty − 1, the line stays owned) and
      // put it on a line of its own, qty 1, which the listing links to. Selling
      // or cancelling that listing then only touches the one unit.
      const supabase = createClient();
      const { id: _id, created_at: _c, updated_at: _u, ...fields } = item;
      const { data, error: err } = await supabase.from('collection_items')
        .insert({ ...fields, qty: 1, owned: false, sort_order: item.sort_order })
        .select('*').single();
      if (err || !data) { setSaveError(friendlyError(err?.message || 'Could not list one unit')); return; }
      const unit = toItem(data);
      const left = item.qty - 1;
      const { error: qtyErr } = await supabase.from('collection_items')
        .update({ qty: left, updated_at: new Date().toISOString() }).eq('id', item.id);
      if (qtyErr) {
        // Put things back as they were rather than leave a unit counted twice.
        await supabase.from('collection_items').delete().eq('id', unit.id);
        setSaveError(friendlyError(qtyErr.message));
        return;
      }
      setRows(prev => {
        const at = prev.findIndex(x => x.id === item.id);
        const next = prev.map(x => (x.id === item.id ? { ...x, qty: left } : x));
        next.splice(at + 1, 0, unit);
        return next;
      });
      item = unit;
    } else {
      // The last unit: mark the line not owned and save before leaving, as a set
      // row does when it goes to the marketplace. If the listing is cancelled the
      // item comes back.
      edit(item.id, { owned: false });
      await persist(item.id, { owned: false });
    }

    const params = new URLSearchParams({ prefill: '1' });
    if (item.year) params.set('year', String(item.year));
    if (item.brand) params.set('brand', item.brand);
    const card = cardNumberIn(item.description);
    if (card) params.set('card', card);
    const who = [item.first_name, item.last_name].map(s => (s ?? '').trim()).filter(Boolean).join(' ');
    if (who) params.set('player', who);
    if (item.description) params.set('description', item.description);
    params.set('source_row_id', item.id);
    params.set('source_set_slug', ITEMS_SLUG);
    // Flows that only carry a card number (auctions, claim sales) find the
    // item by this, the same way set rows are found by Card #.
    params.set('source_card_number', item.id);
    if (item.condition === 'graded' && item.grading_company) {
      params.set('condition_type', 'graded');
      params.set('grading_company', item.grading_company);
      if (item.grade) params.set('grade', item.grade);
    } else if (item.raw_grade) {
      params.set('condition_type', 'raw');
      params.set('raw_grade', item.raw_grade);
    }
    if (item.cost > 0) params.set('cost', String(item.cost));
    if (item.tag_number) params.set('tag', item.tag_number);
    if (item.image_1) params.append('photo', item.image_1);
    if (item.image_2) params.append('photo', item.image_2);
    router.push(`/listings?${params.toString()}`);
  }

  // Import / export -----------------------------------------------------------
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportMsg(null);
    try {
      const parsed = parseItemRows(await readSpreadsheet(file));
      if (parsed.error) { setImportMsg(parsed.error); return; }
      if (!parsed.items.length) { setImportMsg('No items found in that file.'); return; }
      setImporting({
        items: parsed.items, skipped: parsed.skipped, columns: parsed.columns,
        asOf: new Date().toISOString().slice(0, 10), replace: false,
      });
    } catch {
      setImportMsg('Couldn’t read that file. Use an .xlsx or a .csv saved from Excel.');
    }
  }

  // What a replace import would do, for the preview and the confirm step.
  const replacePlan = useMemo(() => (importing?.replace
    ? planReplaceImport(rows, importing.items, importing.columns, id => !!listingsByItem[id])
    : null), [importing, rows, listingsByItem]);

  async function confirmImport() {
    if (!importing || !userId) return;
    const at = new Date(`${importing.asOf}T12:00:00.000Z`).toISOString();
    const supabase = createClient();
    const newRow = (it: ParsedItem, i: number, base: number) => ({
      user_id: userId, ...it,
      value_history: it.value > 0 ? [{ at, value: it.value }] : [],
      sort_order: base + i,
    });

    if (!importing.replace) {
      setBusy(true);
      const payload = importing.items.map((it, i) => newRow(it, i, rows.length));
      const { data, error: err } = await supabase.from('collection_items').insert(payload).select('*');
      setBusy(false);
      if (err) { setImportMsg(friendlyError(err.message)); return; }
      const added = ((data || []) as any[]).map(toItem);
      setRows(prev => [...prev, ...added]);
      setOrder(defaultOrderIds([...rowsRef.current, ...added]));
      setSort(null);
      setImportMsg(`Imported ${added.length} item${added.length === 1 ? '' : 's'}.`);
      setImporting(null);
      return;
    }

    const plan = replacePlan;
    if (!plan) return;
    if (plan.deletes.length && !confirm(
      `Update ${plan.updates.length} item${plan.updates.length === 1 ? '' : 's'}, add ${plan.inserts.length}, ` +
      `and delete ${plan.deletes.length} that ${plan.deletes.length === 1 ? 'is' : 'are'} not in the file?` +
      '\n\nDeleted items lose their photos. This cannot be undone.')) return;
    setBusy(true);
    try {
      // 1. Update matched items in place. Photos, owned and any column the file
      // doesn't have are left as they are; a changed value gets a price point
      // dated "Prices as of".
      const now = new Date().toISOString();
      const updated: CollectionItem[] = plan.updates.map(({ item, patch }) => {
        const next = { ...item, ...patch };
        return { ...next, value_history: withValuePoint(item.value_history, next.value, at), updated_at: now };
      });
      for (let i = 0; i < updated.length; i += 200) {
        const chunk = updated.slice(i, i + 200).map(r => ({
          id: r.id, user_id: r.user_id, item_type: r.item_type, first_name: r.first_name, last_name: r.last_name,
          year: r.year, brand: r.brand, description: r.description, qty: r.qty, cost: r.cost, value: r.value,
          condition: r.condition, raw_grade: r.raw_grade, grading_company: r.grading_company, grade: r.grade,
          date_purchased: r.date_purchased, purchased_from: r.purchased_from, notes: r.notes,
          tag_number: r.tag_number, sale_price: r.sale_price, image_1: r.image_1, image_2: r.image_2,
          owned: r.owned, value_history: r.value_history, sort_order: r.sort_order, updated_at: r.updated_at,
        }));
        const { error: err } = await supabase.from('collection_items').upsert(chunk, { onConflict: 'id' });
        if (err) throw err;
      }
      // 2. Add rows the file has that matched nothing.
      let added: CollectionItem[] = [];
      if (plan.inserts.length) {
        const { data, error: err } = await supabase.from('collection_items')
          .insert(plan.inserts.map((it, i) => newRow(it, i, rows.length))).select('*');
        if (err) throw err;
        added = ((data || []) as any[]).map(toItem);
      }
      // 3. Only once the file is in, remove items it no longer has.
      const gone = plan.deletes.map(d => d.id);
      for (let i = 0; i < gone.length; i += 100) {
        const { error: err } = await supabase.from('collection_items').delete().in('id', gone.slice(i, i + 100));
        if (err) throw err;
      }
      if (plan.deletes.length) {
        await pruneCardImages(supabase, userId, plan.deletes.flatMap(d => [d.image_1, d.image_2]));
      }
      const byId = new Map(updated.map(u => [u.id, u]));
      const goneSet = new Set(gone);
      const merged = [...rowsRef.current.filter(r => !goneSet.has(r.id)).map(r => byId.get(r.id) ?? r), ...added];
      setRows(merged);
      for (const id of gone) dirty.current.delete(id);
      setOrder(defaultOrderIds(merged)); setSort(null);
      setImportMsg(
        `Updated ${updated.length}, added ${added.length}, removed ${gone.length}` +
        (plan.keptLinked.length ? `; kept ${plan.keptLinked.length} linked to a listing.` : '.') +
        ' Photos on updated items were kept.');
      setImporting(null);
      loadTrends();
    } catch (e) {
      setImportMsg(friendlyError((e as { message?: string })?.message || 'Import failed') +
        ' — nothing after the failed step was changed; reload to see the current state.');
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    const out: (string | number)[][] = [[
      'Type', 'First Name', 'Last Name', 'Year', 'Brand', 'Description', 'Tag #', 'Raw / Graded', 'Raw Grade',
      'Grading Company', 'Grade', 'Qty', 'Cost', 'Total Investment', 'Estimate Value', 'Total', 'Gain/Loss',
      'Sale Price', 'Date Purchased', 'Purchased From', 'Notes', 'Owned',
    ]];
    for (const r of rows) {
      const t = itemTotals(r);
      out.push([
        r.item_type, r.first_name ?? '', r.last_name ?? '', r.year ?? '', r.brand ?? '', r.description ?? '',
        r.tag_number ?? '', r.condition, r.raw_grade ?? '', r.grading_company ?? '', r.grade ?? '', r.qty, r.cost,
        t.invested, r.value, t.worth, t.gain, r.sale_price ?? '', isoToDisplay(r.date_purchased),
        r.purchased_from ?? '', r.notes ?? '', r.owned ? 'Yes' : 'No',
      ]);
    }
    const blob = new Blob([toCsv(out)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'collection-items.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function clickHeader(key: SortKey) {
    // asc → desc → back to the default year / brand / description order.
    const next: SortState | null = !sort || sort.key !== key ? { key, dir: 'asc' }
      : sort.dir === 'asc' ? { key, dir: 'desc' } : null;
    setSort(next);
    setOrder(next ? sortedIds(rowsRef.current, next) : defaultOrderIds(rowsRef.current));
  }

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter(r => {
      if (typeFilter !== 'all' && r.item_type !== typeFilter) return false;
      if (ownedFilter === 'owned' && !r.owned) return false;
      if (ownedFilter === 'gone' && r.owned) return false;
      if (!q) return true;
      return [r.first_name, r.last_name, r.brand, r.description, r.year, r.tag_number, r.purchased_from, r.notes]
        .some(v => String(v ?? '').toLowerCase().includes(q));
    });
    if (!order) return filtered;
    // Rows added since the sort (not in `order`) stay at the end, in entry order.
    const pos = new Map(order.map((id, i) => [id, i]));
    return filtered.slice().sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity));
  }, [rows, typeFilter, ownedFilter, search, order]);

  // Listed and sold items are out of the collection, so out of the totals too.
  const counted = useMemo(() => shown.filter(r => r.owned), [shown]);
  const totals = useMemo(() => counted.reduce((a, r) => {
    const t = itemTotals(r);
    return { units: a.units + r.qty, invested: a.invested + t.invested, worth: a.worth + t.worth };
  }, { units: 0, invested: 0, worth: 0 }), [counted]);
  const gain = totals.worth - totals.invested;
  const notCounted = shown.length - counted.length;
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows.length };
    for (const r of rows) c[r.item_type] = (c[r.item_type] || 0) + 1;
    return c;
  }, [rows]);

  const researchRow = rows.find(r => r.id === researchId) ?? null;
  // Memoized on the fields that define the card, so the modal's own effects
  // don't re-run when only the value changes underneath it.
  const researchCard = useMemo(
    () => (researchRow ? descriptorForItem(researchRow) : EMPTY_CARD),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [researchRow?.id, researchRow?.first_name, researchRow?.last_name, researchRow?.year, researchRow?.brand,
      researchRow?.description, researchRow?.condition, researchRow?.raw_grade, researchRow?.grading_company, researchRow?.grade],
  );

  const lightboxRow = lightbox ? rows.find(r => r.id === lightbox.id) ?? null : null;
  const lightboxUrl = lightboxRow ? (lightbox!.slot === 1 ? lightboxRow.image_1 : lightboxRow.image_2) : null;

  if (loading) {
    return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><SCLogo size={80} /></div>;
  }

  const pill = (id: 'all' | ItemType, label: string) => (
    <button key={id} type="button" onClick={() => setTypeFilter(id)}
      className={`btn btn-sm ${typeFilter === id ? 'btn-primary' : 'btn-ghost'}`}>
      {label} <span style={{ opacity: 0.7 }}>({counts[id] || 0})</span>
    </button>
  );
  const sortButton = (key: SortKey, label: string) => {
    const active = sort?.key === key;
    return (
      <button type="button" onClick={() => clickHeader(key)} title={`Sort by ${label}`}
        aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        style={{ color: 'inherit', textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: 3, fontWeight: active ? 900 : 700, letterSpacing: 'inherit', textTransform: 'inherit', font: 'inherit', background: 'none', border: 0, padding: 0, cursor: 'pointer' }}>
        {label} {active ? (sort!.dir === 'asc' ? '↑' : '↓') : ''}
      </button>
    );
  };
  const filtered = typeFilter !== 'all' || ownedFilter !== 'all' || !!search;

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(248, 236, 208, 0.94)',
        backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
        borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1600, margin: '0 auto', padding: '10px 28px', display: 'flex', alignItems: 'center', gap: 20 }}>
          <Link href="/home" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', flexShrink: 0 }}>
            <SCLogo size={40} />
            <div style={{ lineHeight: 0.95 }}>
              <div className="wordmark" style={{ fontSize: 20, color: 'var(--orange)' }}>Sports</div>
              <div className="display" style={{ fontSize: 12, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
            </div>
          </Link>
          <Link href="/home" className="btn btn-outline btn-sm" style={{ flexShrink: 0 }}>← Home</Link>
          <div className="display" style={{ fontSize: 17, color: 'var(--plum)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Singles &amp; Items
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
            <button type="button" className="btn btn-sm btn-outline" onClick={exportCsv} disabled={!rows.length}>Export CSV</button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => fileRef.current?.click()}
              title="Add items from a spreadsheet, or re-import it to update values and quantities">
              Import Excel / CSV
            </button>
            <Link href="/collection-value" className="btn btn-sm btn-outline">📈 Value tracker</Link>
          </div>
          <input ref={fileRef} type="file" accept=".xlsx,.csv,text/csv" onChange={onFile} style={{ display: 'none' }} />
        </div>
      </header>

      <div style={{ maxWidth: 1600, margin: '0 auto', padding: '28px 28px 80px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {error ? <p style={{ color: 'var(--rust)' }}>{error}</p> : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
              <Kpi label="Line items" value={counted.length.toLocaleString()} sub={`${totals.units.toLocaleString()} total units`} />
              <Kpi label="Total invested" value={money(totals.invested)} />
              <Kpi label="Estimated value" value={money(totals.worth)} />
              <Kpi label="Gain / loss" value={signed(gain)} color={tone(gain)}
                sub={totals.invested ? `${gain >= 0 ? '+' : '−'}${Math.abs((gain / totals.invested) * 100).toFixed(1)}% on cost` : undefined} />
            </div>

            {/* Controls */}
            <div className="panel-bordered" style={{ padding: '14px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {pill('all', 'All')}
                {ITEM_TYPES.map(t => pill(t.value, t.label + 's'))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', fontWeight: 700 }}>{shown.length} rows</span>
                <select value={ownedFilter} onChange={e => setOwnedFilter(e.target.value as 'all' | 'owned' | 'gone')}
                  style={{ ...CELL_SELECT, width: 'auto', padding: '5px 10px' }}>
                  <option value="all">Owned &amp; listed / sold</option>
                  <option value="owned">Owned only</option>
                  <option value="gone">Listed / sold only</option>
                </select>
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 Search name, brand, description…"
                  style={{ ...CELL_INPUT, width: 240, padding: '5px 10px' }} />
                <Link href="/items/view" className="btn btn-sm btn-outline">View Inventory</Link>
              </div>
            </div>

            {saveError && <p style={{ color: 'var(--rust)', fontSize: 12.5, margin: 0 }}>Couldn’t save: {saveError}</p>}
            {importMsg && <p style={{ color: 'var(--ink-soft)', fontSize: 12.5, margin: 0 }}>{importMsg}</p>}

            {importing && (
              <div className="panel-bordered" style={{ padding: '16px 22px', background: 'var(--paper)' }}>
                <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 6 }}>
                  {importing.items.length} item{importing.items.length === 1 ? '' : 's'} in this file
                  {importing.skipped > 0 && <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}> · {importing.skipped} blank row{importing.skipped === 1 ? '' : 's'} skipped</span>}
                </div>
                <div style={{ display: 'grid', gap: 8, margin: '10px 0 12px' }}>
                  {[
                    { replace: false, title: 'Add to my items', hint: 'Every row in the file becomes a new item. Nothing already here changes.' },
                    { replace: true, title: 'Replace my items with this file', hint: 'Updates the items you already have in place — values, quantities and the other columns in the file — and keeps their photos. Rows that match nothing are added; items no longer in the file are deleted, except ones linked to a listing.' },
                  ].map(o => (
                    <label key={String(o.replace)} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer',
                      padding: '10px 12px', borderRadius: 8, border: `1.5px solid ${importing.replace === o.replace ? 'var(--plum)' : 'var(--rule)'}`,
                      background: importing.replace === o.replace ? 'var(--cream)' : 'transparent' }}>
                      <input type="radio" name="import-mode" checked={importing.replace === o.replace}
                        onChange={() => setImporting({ ...importing, replace: o.replace })}
                        style={{ marginTop: 3, accentColor: 'var(--plum)' }} />
                      <span>
                        <span style={{ fontWeight: 700, color: 'var(--plum)', fontSize: 13 }}>{o.title}</span>
                        <span style={{ display: 'block', fontSize: 12, color: 'var(--ink-soft)', marginTop: 2 }}>{o.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
                {replacePlan && (
                  <div className="mono" style={{ fontSize: 12, color: 'var(--plum)', marginBottom: 10, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    <span>✎ {replacePlan.updates.length} updated (photos kept)</span>
                    <span>＋ {replacePlan.inserts.length} new</span>
                    <span style={{ color: replacePlan.deletes.length ? 'var(--rust)' : undefined }}>✕ {replacePlan.deletes.length} removed</span>
                    {replacePlan.keptLinked.length > 0 && <span>🔗 {replacePlan.keptLinked.length} kept (linked to a listing)</span>}
                  </div>
                )}
                <div style={{ fontSize: 12, color: 'var(--ink-soft)', marginBottom: 10 }}>
                  Cost and Estimate Value are read per unit; the Total columns are recalculated. Rows are matched to your items by
                  Tag #, then by name, year, brand and description. A grade written in the description (“PSA 7”) is read as graded
                  unless the file has its own grade columns. Changed values are recorded as your price on the date below, which is
                  what the Value tracker uses to look back.
                </div>
                <label style={{ fontSize: 12.5, color: 'var(--plum)', fontWeight: 600 }}>
                  Prices as of{' '}
                  <input type="date" value={importing.asOf} max={new Date().toISOString().slice(0, 10)}
                    onChange={e => setImporting({ ...importing, asOf: e.target.value })}
                    style={{ ...CELL_INPUT, width: 'auto' }} />
                </label>
                <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                  <button type="button" className="btn btn-primary btn-sm" onClick={confirmImport} disabled={busy || !importing.asOf}>
                    {busy ? 'Importing…' : importing.replace ? 'Replace items' : 'Import'}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setImporting(null)} disabled={busy}>Cancel</button>
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="panel-bordered" style={{ padding: '48px 32px', textAlign: 'center', borderStyle: 'dashed' }}>
                <div className="display" style={{ fontSize: 20, color: 'var(--plum)', marginBottom: 8 }}>No items yet</div>
                <p style={{ color: 'var(--ink-soft)', fontSize: 14, margin: '0 0 14px' }}>
                  Add an item, or import the spreadsheet you already keep.
                </p>
                <button type="button" className="btn btn-primary btn-sm" onClick={addItem} disabled={adding}>+ Add item</button>
              </div>
            ) : (
            <section className="panel-bordered" style={{ overflow: 'hidden', padding: 0 }}>
              <div style={{ maxHeight: '70vh', overflowY: 'auto', overflowX: 'auto' }}>
              <table style={{ minWidth: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={thFrozen(FROZEN_LEFT.type, FROZEN_W.type)}>{sortButton('item_type', 'Type')}</th>
                    <th style={thFrozen(FROZEN_LEFT.player, FROZEN_W.player, FROZEN_RIGHT_BORDER)}>
                      {sortButton('last_name', 'Player')} <span style={{ opacity: 0.5 }}>/</span> {sortButton('description', 'Desc.')}
                    </th>
                    {COLUMNS.map((c, i) => (
                      <th key={`${c.label}-${i}`} style={{ ...TH_STYLE, textAlign: c.right ? 'right' : c.center ? 'center' : 'left' }}>
                        {c.key ? sortButton(c.key, c.label) : c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr><td colSpan={COLUMNS.length + 2} style={{ padding: '28px 18px', textAlign: 'center', color: 'var(--ink-soft)', fontSize: 13, background: 'var(--cream)' }}>
                      No items match that filter.
                    </td></tr>
                  )}
                  {shown.map((r, i) => {
                    const t = itemTotals(r);
                    const graded = r.condition === 'graded';
                    const rowBg = i % 2 === 0 ? 'var(--cream)' : 'var(--paper)';
                    const text = (key: 'first_name' | 'last_name' | 'brand' | 'description' | 'tag_number' | 'notes' | 'purchased_from', width?: number | string, max?: number, placeholder?: string, extra?: React.CSSProperties) => (
                      <input value={r[key] ?? ''} style={{ ...CELL_INPUT, width, ...extra }} maxLength={max} placeholder={placeholder}
                        title={r[key] || undefined}
                        onChange={e => edit(r.id, { [key]: e.target.value || null })} onBlur={() => persist(r.id)} />
                    );
                    const num = (key: 'year' | 'qty' | 'cost' | 'value' | 'sale_price', w: number, step: string, placeholder?: string) => (
                      <input type="number" step={step} min={0} placeholder={placeholder}
                        value={r[key] ? r[key] as number : ''}
                        style={{ ...CELL_INPUT, width: w, textAlign: key === 'year' ? 'left' : 'right', fontFamily: 'var(--font-mono)' }}
                        onChange={e => {
                          const raw = e.target.value;
                          if (key === 'year') edit(r.id, { year: raw ? Number(raw) : null });
                          else if (key === 'qty') edit(r.id, { qty: raw ? Math.max(0, Math.round(Number(raw))) : 0 });
                          else if (key === 'sale_price') edit(r.id, { sale_price: raw ? Number(raw) : null });
                          else edit(r.id, { [key]: raw ? Number(raw) : 0 });
                        }}
                        onBlur={() => persist(r.id)} />
                    );
                    // A select that also lists a stored value outside the usual
                    // options (an imported "BVG"), so it never silently blanks.
                    const select = (value: string | null, options: readonly string[], onPick: (v: string) => void, opts: { width: number; disabled?: boolean }) => (
                      <select value={value ?? ''} disabled={opts.disabled}
                        style={{ ...CELL_SELECT, width: opts.width, opacity: opts.disabled ? 0.35 : 1, cursor: opts.disabled ? 'not-allowed' : 'pointer' }}
                        onChange={e => onPick(e.target.value)}>
                        <option value="" />
                        {value && !options.includes(value) && <option value={value}>{value}</option>}
                        {options.map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                    );
                    const linked = listingsByItem[r.id];
                    const tr = trends[cardValueKey(descriptorForItem(r))];
                    return (
                      <tr key={r.id} style={{ borderTop: '1.5px solid var(--cream-warm)', background: rowBg, opacity: r.owned ? 1 : 0.6 }}>
                        <td style={tdFrozen(FROZEN_LEFT.type, FROZEN_W.type, rowBg)}>
                          <select value={r.item_type} style={{ ...CELL_SELECT, width: 86 }}
                            onChange={e => commit(r.id, { item_type: e.target.value as ItemType })}>
                            {ITEM_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        </td>
                        <td style={tdFrozen(FROZEN_LEFT.player, FROZEN_W.player, rowBg, FROZEN_RIGHT_BORDER)}>
                          <div style={{ display: 'flex', gap: 4 }}>
                            {text('first_name', '42%', undefined, 'First')}
                            {text('last_name', '58%', undefined, 'Last')}
                          </div>
                          {text('description', '100%', undefined, 'Description', { marginTop: 4 })}
                          {text('notes', '100%', undefined, 'notes', { marginTop: 4, fontSize: 11.5, fontStyle: 'italic', color: 'var(--ink-soft)' })}
                        </td>
                        <td style={TD}>{text('tag_number', 80, undefined, '—')}</td>
                        <td style={TD}>{num('year', 70, '1')}</td>
                        <td style={TD}>{text('brand', 130)}</td>
                        <td style={TD}>
                          <select value={r.condition} style={{ ...CELL_SELECT, width: 88 }}
                            onChange={e => commit(r.id, { condition: e.target.value as Condition })}>
                            <option value="raw">Raw</option>
                            <option value="graded">Graded</option>
                          </select>
                        </td>
                        <td style={TD}>{select(r.raw_grade, RAW_GRADES, v => commit(r.id, { raw_grade: v || null }), { width: 100, disabled: graded })}</td>
                        <td style={TD}>{select(r.grading_company, GRADING_COMPANIES, v => commit(r.id, { grading_company: v || null }), { width: 84, disabled: !graded })}</td>
                        <td style={TD}>{select(r.grade, NUMERIC_GRADES, v => commit(r.id, { grade: v || null }), { width: 70, disabled: !graded })}</td>
                        <td style={TD}>{num('qty', 60, '1')}</td>
                        <td style={TD}>{num('cost', 90, 'any', '$0.00')}</td>
                        <td style={TD_NUM}>{money(t.invested)}</td>
                        <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            {num('value', 90, 'any', '$0.00')}
                            <button type="button" title="Research market price from sold comps" aria-label="Research market price"
                              onClick={() => setResearchId(r.id)}
                              style={{ background: 'transparent', border: 0, color: 'var(--teal)', cursor: 'pointer', fontSize: 14, padding: 2 }}>📈</button>
                            {tr && (
                              <span title={`Latest $${tr.latest.toFixed(2)} vs prior $${tr.previous.toFixed(2)}`}
                                style={{ fontSize: 10, fontWeight: 700, minWidth: 30,
                                  color: tr.direction === 'up' ? 'var(--teal)' : tr.direction === 'down' ? 'var(--rust)' : 'var(--ink-mute)' }}>
                                {tr.direction === 'up' ? '▲' : tr.direction === 'down' ? '▼' : '→'}{tr.pct !== null ? `${tr.pct >= 0 ? '+' : ''}${tr.pct.toFixed(0)}%` : ''}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ ...TD_NUM, fontWeight: 700 }}>{money(t.worth)}</td>
                        <td style={{ ...TD_NUM, color: tone(t.gain) }}>{r.cost || r.value ? signed(t.gain) : '—'}</td>
                        <td style={TD}>{num('sale_price', 90, 'any', '$0.00')}</td>
                        <td style={TD}>
                          <input value={dateDraft[r.id] ?? isoToDisplay(r.date_purchased)} placeholder="MM/DD/YYYY"
                            style={{ ...CELL_INPUT, width: 110 }} inputMode="numeric"
                            onChange={e => {
                              const text = autoSlashDate(e.target.value);
                              setDateDraft(d => ({ ...d, [r.id]: text }));
                              const iso = displayToIso(text);
                              if (iso) edit(r.id, { date_purchased: iso });
                              else if (!text) edit(r.id, { date_purchased: null });
                            }}
                            onBlur={() => {
                              // Whatever is stored wins over half-typed text.
                              setDateDraft(d => { const { [r.id]: _drop, ...rest } = d; return rest; });
                              void persist(r.id);
                            }} />
                        </td>
                        <td style={TD}>{text('purchased_from', 140, 50, 'Seller / site')}</td>
                        <td style={{ ...TD, verticalAlign: 'middle' }}>
                          <ImageCell url={r.image_1} label="Img 1" onUpload={f => uploadImage(r, 1, f)} onView={() => setLightbox({ id: r.id, slot: 1 })} onRemove={() => removeImage(r, 1)} />
                        </td>
                        <td style={{ ...TD, verticalAlign: 'middle' }}>
                          <ImageCell url={r.image_2} label="Img 2" onUpload={f => uploadImage(r, 2, f)} onView={() => setLightbox({ id: r.id, slot: 2 })} onRemove={() => removeImage(r, 2)} />
                        </td>
                        <td style={{ ...TD, verticalAlign: 'middle', textAlign: 'center' }}>
                          {linked ? (
                            <Link href={`/listings?focus=${linked.id}`} title={`Linked listing (${linked.status})`}
                              style={{ display: 'inline-block', padding: '4px 8px', borderRadius: 6, border: '1.5px dashed var(--teal)',
                                color: 'var(--teal)', fontSize: 11, fontWeight: 700, textDecoration: 'none', whiteSpace: 'nowrap' }}>
                              🔗 {linked.status === 'sold' ? 'Sold' : 'View listing'}
                            </Link>
                          ) : canSell && r.owned ? (
                            <button type="button" onClick={() => listItem(r)} className="btn btn-ghost btn-sm" style={{ whiteSpace: 'nowrap' }}>$ List</button>
                          ) : !r.owned ? (
                            <button type="button" onClick={() => commit(r.id, { owned: true })} className="btn btn-ghost btn-sm"
                              title="No listing is linked to this item — mark it owned again" style={{ whiteSpace: 'nowrap' }}>↩ Owned</button>
                          ) : <span style={{ color: 'var(--ink-mute)', fontSize: 11 }}>—</span>}
                        </td>
                        <td style={{ ...TD, verticalAlign: 'middle', padding: '6px 10px' }}>
                          <button type="button" onClick={() => removeItem(r)} title="Delete"
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink-mute)', fontSize: 14 }}>✕</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {shown.length > 0 && (() => {
                  const foot: React.CSSProperties = { position: 'sticky', bottom: 0, background: 'var(--cream-warm)', borderTop: '2px solid var(--plum)', zIndex: 6 };
                  return (
                    <tfoot>
                      <tr style={{ fontWeight: 700 }}>
                        <td colSpan={2} style={{ ...foot, ...tdFrozen(0, FROZEN_W.type + FROZEN_W.player, 'var(--cream-warm)', FROZEN_RIGHT_BORDER), zIndex: 7, padding: '10px 12px', fontSize: 12.5, color: 'var(--plum)' }}>
                          Total{filtered ? ' (filtered)' : ''}
                          {notCounted > 0 && <span style={{ fontWeight: 400, color: 'var(--ink-mute)' }}> · {notCounted} listed / sold not counted</span>}
                        </td>
                        <td colSpan={7} style={foot} />
                        <td style={{ ...foot, ...TD_NUM }}>{totals.units.toLocaleString()}</td>
                        <td style={foot} />
                        <td style={{ ...foot, ...TD_NUM }}>{money(totals.invested)}</td>
                        <td style={foot} />
                        <td style={{ ...foot, ...TD_NUM }}>{money(totals.worth)}</td>
                        <td style={{ ...foot, ...TD_NUM, color: tone(gain) }}>{signed(gain)}</td>
                        <td colSpan={7} style={foot} />
                      </tr>
                    </tfoot>
                  );
                })()}
              </table>
              </div>
              <div style={{ padding: '10px 14px', borderTop: '1.5px solid var(--rule)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" onClick={addItem} className="btn btn-ghost btn-sm" disabled={adding}>+ Add item</button>
                <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>
                  Cost and value are per unit; totals multiply by quantity. Listed or sold items drop out of the totals and are tracked in the{' '}
                  <Link href="/collection-value" style={{ color: 'var(--teal)' }}>Value tracker</Link>.
                </span>
              </div>
            </section>
            )}
          </>
        )}
      </div>

      {lightboxRow && lightbox && (
        <div onClick={() => setLightbox(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 220, background: 'rgba(42,20,52,0.88)', display: 'grid', placeItems: 'center', padding: 20 }}>
          <div onClick={e => e.stopPropagation()} style={{ maxWidth: 'min(92vw, 720px)', textAlign: 'center' }}>
            {lightboxUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={lightboxUrl} alt={`Image ${lightbox.slot}`} style={{ maxWidth: '100%', maxHeight: '72vh', borderRadius: 10, border: '3px solid var(--cream)' }} />
            ) : (
              <div style={{ color: 'var(--cream)', padding: 40 }}>No photo in this slot.</div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14, flexWrap: 'wrap' }}>
              {([1, 2] as const).map(s => (
                <button key={s} type="button" className={`btn btn-sm ${lightbox.slot === s ? 'btn-primary' : 'btn-outline'}`}
                  onClick={() => setLightbox({ id: lightbox.id, slot: s })}>{s === 1 ? 'Front' : 'Back'}</button>
              ))}
              <button type="button" className="btn btn-outline btn-sm" onClick={() => lightboxFile.current?.click()}>Replace</button>
              {lightboxUrl && (
                <button type="button" className="btn btn-outline btn-sm"
                  onClick={() => removeImage(lightboxRow, lightbox.slot)}>Delete photo</button>
              )}
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setLightbox(null)}>Close</button>
            </div>
            <input ref={lightboxFile} type="file" accept="image/*" style={{ display: 'none' }}
              onChange={async e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) await uploadImage(lightboxRow, lightbox.slot, f);
              }} />
          </div>
        </div>
      )}

      <MarketResearchModal
        open={!!researchRow}
        onClose={() => { setResearchId(null); loadTrends(); }}
        card={researchCard}
        onApply={(value) => {
          if (!researchRow) return;
          commit(researchRow.id, { value: Math.round(value * 100) / 100 });
        }}
      />
    </div>
  );
}
