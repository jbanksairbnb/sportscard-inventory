'use client';

import CopyListingLink from '@/components/CopyListingLink';
import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { buildListingTitle, GRADE_LABELS as SHARED_GRADE_LABELS, RAW_GRADES as SHARED_RAW_GRADES } from '@/lib/listingTitle';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Papa from 'papaparse';
import { createClient } from '@/lib/supabase/client';
import { uploadCardImageWithThumb } from '@/lib/upload-card-image';
import { pruneCardImages } from '@/lib/image-cleanup';
import { fetchAll } from '@/lib/supabase/fetchAll';
import { getSellerStatus } from '@/lib/sellerGuard';
import { cropScanPadding } from '@/lib/scanAutoCrop';
import SCLogo from '@/components/SCLogo';
import Pagination from '@/components/Pagination';
import PurchaseDetailModal, { PurchaseDetail } from '@/components/PurchaseDetailModal';
import MarketResearchModal from '@/components/MarketResearchModal';
import PhotoEditor from '@/components/PhotoEditor';
import Thumb from '@/components/Thumb';
import { computeSetCompletion } from '@/lib/setSlots';

type ConditionType = 'raw' | 'graded';
type Status = 'draft' | 'active' | 'sold' | 'removed';

// Sold listings are split into sub-buckets by payment stage. For a marketplace
// sale the stage comes from the linked order/purchase:
//   Claimed = buyer committed but hasn't paid (purchase 'unpaid')
//   Sold    = paid, not yet shipped         (purchase 'paid')
//   Shipped = shipped or received           (purchase 'shipped'|'completed')
// FB sales (auction/claim) have no purchase, so the stage comes from the
// listing's mirrored `sold_state`: 'claimed' → Claimed, 'sold' → Sold. FB
// fulfilment isn't tracked here, so FB cards never land in Shipped.
type FilterTab = 'active' | 'draft' | 'claimed' | 'sold' | 'shipped' | 'all';
type SortKey = 'default' | 'cost' | 'asking_price' | 'card_number' | 'tag_number';
const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'default', label: 'Default (year, brand, card #)' },
  { key: 'cost', label: 'Cost' },
  { key: 'asking_price', label: 'Asking price' },
  { key: 'card_number', label: 'Card number' },
  { key: 'tag_number', label: 'Tag number' },
];
type SoldBucket = 'claimed' | 'sold' | 'shipped';
function soldBucketOf(
  l: { sold_channel?: string | null; sold_state?: string | null },
  p?: { status: string } | null,
): SoldBucket {
  // Marketplace: the purchase/order drives the bucket.
  if (p) {
    const s = p.status;
    if (s === 'paid') return 'sold';
    if (s === 'shipped' || s === 'completed') return 'shipped';
    return 'claimed';
  }
  // FB sale mirrored onto the listing.
  if (l.sold_state === 'sold') return 'sold';
  return 'claimed';
}

// `cost` is the price for the first card. `additional_cost` is added per
// additional card when multiple listings ship together (default 0). `cap`
// caps the total combined-shipping charge for that label (null/undefined =
// uncapped). Per-listing entries override the seller's defaults so heavier
// items can carry their own base/additional/cap.
type ShippingOption = { label: string; cost: number; additional_cost?: number; cap?: number | null };

type Listing = {
  id: string;
  user_id: string;
  set_id: string | null;
  title: string;
  description: string | null;
  year: number | null;
  brand: string | null;
  card_number: string | null;
  player: string | null;
  condition_type: ConditionType;
  raw_grade: string | null;
  grading_company: string | null;
  grade: string | null;
  asking_price: number | null;
  cost: number | null;
  tag_number: string | null;
  photos: string[];
  shipping_options: ShippingOption[];
  status: Status;
  sold_at: string | null;
  sold_price: number | null;
  sold_channel: 'marketplace' | 'auction' | 'claim' | null;
  sold_state: 'claimed' | 'sold' | null;
  source_set_slug: string | null;
  source_card_number: string | null;
  source_row_id: string | null;
  fb_post_url?: string | null;
  created_at: string;
};

const RAW_GRADES = SHARED_RAW_GRADES as readonly string[];
const COMPANIES = ['PSA', 'SGC', 'BGS', 'CGC', 'TAG', 'DEGREE'];
const NUMERIC_GRADES = Array.from({ length: 19 }, (_, i) => (10 - i * 0.5).toString().replace(/\.0$/, ''));
const GRADE_LABELS = SHARED_GRADE_LABELS;
const DEFAULT_SHIPPING_OPTIONS: ShippingOption[] = [
  { label: 'PWE (Plain White Envelope)', cost: 1.00 },
  { label: 'Bubble Mailer with Tracking', cost: 5.00 },
];
function emptyDraft(userId: string, defaults?: ShippingOption[]): Partial<Listing> {
  const ship = (defaults && defaults.length > 0) ? [...defaults] : [...DEFAULT_SHIPPING_OPTIONS];
  return {
    user_id: userId,
    title: '',
    description: '',
    year: null,
    brand: '',
    card_number: '',
    player: '',
    condition_type: 'raw',
    raw_grade: '',
    grading_company: '',
    grade: '',
    asking_price: null,
    cost: null,
    tag_number: null,
    photos: [],
    shipping_options: ship,
    status: 'draft',
  };
}
const buildTitle = buildListingTitle;
function fmtMoney(n: number | null) {
  if (n === null || n === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);
}

function conditionLabel(l: Listing | Partial<Listing>) {
  if (l.condition_type === 'graded') {
    const c = l.grading_company || '?';
    const g = l.grade || '?';
    return `${c} ${g}`;
  }
  return l.raw_grade || 'Raw';
}

// Every field on a listing gets its own CSV column so the export is a
// complete, round-trippable snapshot of the seller's inventory. Array/object
// columns (photos, shipping options) are flattened to text: photos as a
// pipe-separated list of URLs, shipping options as JSON so nothing is lost.
// `condition` is a derived, human-readable label on top of the raw
// condition_type/grade columns.
const INVENTORY_CSV_COLUMNS: { header: string; value: (l: Listing) => string | number }[] = [
  { header: 'ID', value: l => l.id },
  { header: 'Title', value: l => l.title ?? '' },
  { header: 'Status', value: l => l.status ?? '' },
  { header: 'Year', value: l => l.year ?? '' },
  { header: 'Brand', value: l => l.brand ?? '' },
  { header: 'Card Number', value: l => l.card_number ?? '' },
  { header: 'Player', value: l => l.player ?? '' },
  { header: 'Condition', value: l => conditionLabel(l) },
  { header: 'Condition Type', value: l => l.condition_type ?? '' },
  { header: 'Raw Grade', value: l => l.raw_grade ?? '' },
  { header: 'Grading Company', value: l => l.grading_company ?? '' },
  { header: 'Grade', value: l => l.grade ?? '' },
  { header: 'Asking Price', value: l => l.asking_price ?? '' },
  { header: 'Cost', value: l => l.cost ?? '' },
  { header: 'Tag Number', value: l => l.tag_number ?? '' },
  { header: 'Description', value: l => l.description ?? '' },
  { header: 'Sold At', value: l => l.sold_at ?? '' },
  { header: 'Sold Price', value: l => l.sold_price ?? '' },
  { header: 'Sold Channel', value: l => l.sold_channel ?? '' },
  { header: 'Sold State', value: l => l.sold_state ?? '' },
  { header: 'Photos', value: l => (l.photos ?? []).join(' | ') },
  { header: 'Shipping Options', value: l => JSON.stringify(l.shipping_options ?? []) },
  { header: 'Set ID', value: l => l.set_id ?? '' },
  { header: 'Source Set Slug', value: l => l.source_set_slug ?? '' },
  { header: 'Source Card Number', value: l => l.source_card_number ?? '' },
  { header: 'Source Row ID', value: l => l.source_row_id ?? '' },
  { header: 'Created At', value: l => l.created_at ?? '' },
];

function downloadInventoryCsv(rows: Listing[], filename: string) {
  const csv = Papa.unparse({
    fields: INVENTORY_CSV_COLUMNS.map(c => c.header),
    data: rows.map(l => INVENTORY_CSV_COLUMNS.map(c => c.value(l))),
  });
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const MAX_PHOTOS = 5;

function ShippingOptionsEditor({
  options, onChange,
}: { options: ShippingOption[]; onChange: (next: ShippingOption[]) => void }) {
  function update(idx: number, patch: Partial<ShippingOption>) {
    onChange(options.map((o, i) => i === idx ? { ...o, ...patch } : o));
  }
  function remove(idx: number) {
    onChange(options.filter((_, i) => i !== idx));
  }
  function add() {
    onChange([...options, { label: '', cost: 0, additional_cost: 0, cap: null }]);
  }
  const fieldStyle: React.CSSProperties = {
    border: '1.5px solid var(--plum)', borderRadius: 6,
    padding: '6px 10px', fontFamily: 'var(--font-body)', fontSize: 13,
    color: 'var(--plum)', background: 'var(--cream)', width: '100%', boxSizing: 'border-box',
  };
  const headStyle: React.CSSProperties = {
    fontSize: 9, color: 'var(--orange)', fontWeight: 700, letterSpacing: '0.08em',
    textTransform: 'uppercase', marginBottom: 2,
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {options.length === 0 && (
        <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontStyle: 'italic' }}>
          No shipping options. Click + Add to require one.
        </div>
      )}
      {options.map((opt, idx) => (
        <div key={idx} style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.6fr) 80px 80px 80px auto',
          gap: 6, alignItems: 'end',
          padding: '8px 10px', border: '1.5px dashed var(--rule)', borderRadius: 8,
        }}>
          <div>
            {idx === 0 && <div style={headStyle}>Label</div>}
            <input value={opt.label} onChange={e => update(idx, { label: e.target.value })}
              placeholder="e.g. Bubble Mailer" style={fieldStyle} />
          </div>
          <div>
            {idx === 0 && <div style={headStyle} title="Charge for the first card">Base $</div>}
            <input type="number" step="0.01" value={opt.cost ?? ''}
              onChange={e => update(idx, { cost: e.target.value ? Number(e.target.value) : 0 })}
              placeholder="0.00" style={fieldStyle} />
          </div>
          <div>
            {idx === 0 && <div style={headStyle} title="Added for each card beyond the first when shipped together">+ Each addl $</div>}
            <input type="number" step="0.01" value={opt.additional_cost ?? ''}
              onChange={e => update(idx, { additional_cost: e.target.value ? Number(e.target.value) : 0 })}
              placeholder="0.00" style={fieldStyle} />
          </div>
          <div>
            {idx === 0 && <div style={headStyle} title="Maximum total shipping charge for this label. Leave blank for no cap.">Max $ (cap)</div>}
            <input type="number" step="0.01" value={opt.cap ?? ''}
              onChange={e => update(idx, { cap: e.target.value ? Number(e.target.value) : null })}
              placeholder="—" style={fieldStyle} />
          </div>
          <button type="button" onClick={() => remove(idx)}
            className="btn btn-sm" style={{
              background: 'transparent', color: 'var(--ink-mute)',
              border: '1.5px solid var(--rule)', padding: '4px 8px',
              alignSelf: idx === 0 ? 'end' : 'center',
            }}>
            ×
          </button>
        </div>
      ))}
      <button type="button" onClick={add} className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }}>
        + Add option
      </button>
    </div>
  );
}

function ListingPhotoStrip({ photos }: { photos: string[] }) {
  const [lbStart, setLbStart] = useState<number | null>(null);
  return (
    <>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        {photos.slice(0, 3).map((p, i) => (
          <Thumb key={p + i} url={p} width={200} alt={`Photo ${i + 1}`} onClick={() => setLbStart(i)}
            style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8, border: '2px solid var(--plum)', cursor: 'pointer' }} />
        ))}
        {photos.length > 3 && (
          <div onClick={() => setLbStart(3)}
            style={{
              width: 72, height: 72, borderRadius: 8, border: '2px solid var(--plum)',
              background: 'var(--plum)', color: 'var(--mustard)',
              display: 'grid', placeItems: 'center', cursor: 'pointer',
              fontSize: 14, fontWeight: 700,
            }}>
            +{photos.length - 3}
          </div>
        )}
      </div>
      {lbStart !== null && <PhotoLightbox urls={photos} startIdx={lbStart} onClose={() => setLbStart(null)} />}
    </>
  );
}

function PhotoLightbox({ urls, startIdx, onClose }: { urls: string[]; startIdx: number; onClose: () => void }) {
  const [idx, setIdx] = useState(startIdx);
  const arrowBtn: React.CSSProperties = {
    background: 'rgba(42,20,52,0.7)', color: 'var(--cream)',
    border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 24,
    cursor: 'pointer', lineHeight: 1,
  };
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 250,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(42, 20, 52, 0.92)',
    }} onClick={onClose}>
      <div style={{ position: 'relative', padding: 16 }} onClick={(e) => e.stopPropagation()}>
        <img loading="lazy" decoding="async" src={urls[idx]} alt="Listing" style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: 12, display: 'block' }} />
        {urls.length > 1 && (
          <div style={{ position: 'absolute', top: '50%', left: 0, right: 0, transform: 'translateY(-50%)', display: 'flex', justifyContent: 'space-between', padding: '0 4px' }}>
            <button type="button" onClick={(e) => { e.stopPropagation(); setIdx(i => Math.max(0, i - 1)); }}
              style={{ ...arrowBtn, opacity: idx === 0 ? 0.25 : 1 }} disabled={idx === 0}>‹</button>
            <button type="button" onClick={(e) => { e.stopPropagation(); setIdx(i => Math.min(urls.length - 1, i + 1)); }}
              style={{ ...arrowBtn, opacity: idx === urls.length - 1 ? 0.25 : 1 }} disabled={idx === urls.length - 1}>›</button>
          </div>
        )}
        <button type="button" onClick={onClose} className="btn btn-sm" style={{ position: 'absolute', top: 4, right: 4 }}>✕ Close</button>
      </div>
    </div>
  );
}

export default function ListingsPage() {
  return (
    <Suspense fallback={
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <SCLogo size={80} />
      </div>
    }>
      <ListingsPageContent />
    </Suspense>
  );
}

function ListingsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [userId, setUserId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [listings, setListings] = useState<Listing[]>([]);
  const [filter, setFilter] = useState<FilterTab>('active');
  // ?focus=<listing-id> from a 🔗 View listing link on /set/[slug].
  // Highlights the card briefly + auto-switches the filter tab if the
  // listing is hidden behind the wrong status. Cleared after 3s.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // Sort control — works on top of the status tabs and search. 'default'
  // keeps the year → brand → card # → player order buyers see; the others
  // let sellers reorder by cost, card number, or tag number, ascending or
  // descending.
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  // Display pagination — defaults to 100 per page, expandable to 500.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [editing, setEditing] = useState<Partial<Listing> | null>(null);
  const [saving, setSaving] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [researchOpen, setResearchOpen] = useState(false);
  const [formError, setFormError] = useState('');
   const [importOpen, setImportOpen] = useState(false);
  const [newPickerOpen, setNewPickerOpen] = useState(false);
  const [scansPickerOpen, setScansPickerOpen] = useState(false);
  const [fbSalesPickerOpen, setFbSalesPickerOpen] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkWorking, setBulkWorking] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
    const [defaultShipping, setDefaultShipping] = useState<ShippingOption[]>([]);
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const [purchasesByListing, setPurchasesByListing] = useState<Record<string, PurchaseDetail & { buyer_name: string; buyer_email: string }>>({});
  const [openPurchaseId, setOpenPurchaseId] = useState<string | null>(null);
  useEffect(() => {
    const supabase = createClient();
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      { const _ss = await getSellerStatus(supabase, user.id); if (!_ss.canSell) { router.replace('/marketplace'); return; } if (!_ss.termsAccepted) { router.replace('/seller-terms'); return; } }
      setUserId(user.id);
      const { data: profile } = await supabase
        .from('user_profiles')
        .select('default_shipping_options')
        .eq('user_id', user.id)
        .maybeSingle();
      const defaults = (profile?.default_shipping_options as ShippingOption[] | null) || [];
      setDefaultShipping(defaults);
      // Fetch the full inventory, not just PostgREST's default first 1000 rows —
      // otherwise the oldest cards (by created_at) fall off the end and vanish
      // from the tab counts and the client-side search.
      const data = await fetchAll<Listing>((from, to) => supabase
        .from('listings')
        .select('*')
        .eq('user_id', user.id)
        .neq('status', 'removed')
        .order('created_at', { ascending: false })
        .range(from, to));
      setListings(data as Listing[]);

      // Self-heal Claimed → Sold drift for FB sales. A card can be sold with
      // sold_state='claimed' (won/committed) while its auction lot or claim item
      // is already 'paid' — the paid transition didn't always mirror onto the
      // listing (e.g. the bulk "mark sold (paid)" path). Reconcile straight from
      // the FB tables so the My Listings bucket matches what the auction/claim
      // section shows. Forward-only (never demotes) and bounded to the handful
      // of sold-but-unpaid FB listings, so it's a couple of cheap queries.
      const fbClaimed = (data as Listing[]).filter(l =>
        l.status === 'sold'
        && (l.sold_channel === 'auction' || l.sold_channel === 'claim')
        && l.sold_state !== 'sold');
      if (fbClaimed.length > 0) {
        const ids = fbClaimed.map(l => l.id);
        const [lotsRes, claimsRes] = await Promise.all([
          supabase.from('fb_auction_lots').select('listing_id').in('listing_id', ids).eq('status', 'paid'),
          supabase.from('fb_claim_sale_items').select('listing_id').in('listing_id', ids).eq('claim_status', 'paid'),
        ]);
        const paidIds = new Set<string>(
          [...(lotsRes.data || []), ...(claimsRes.data || [])]
            .map(r => (r as { listing_id: string | null }).listing_id)
            .filter((v): v is string => !!v));
        if (paidIds.size > 0) {
          const toFix = Array.from(paidIds);
          const { error: reconErr } = await supabase
            .from('listings').update({ sold_state: 'sold' }).in('id', toFix).eq('user_id', user.id);
          if (reconErr) console.error('[listings.reconcileSoldState] failed:', reconErr.message);
          else setListings(prev => prev.map(l => paidIds.has(l.id) ? { ...l, sold_state: 'sold' } : l));
        }
      }

      const { data: purchaseRows } = await supabase
        .from('purchases')
        .select('*, listing:listings(title, photos)')
        .eq('seller_id', user.id);
      const buyerIds = Array.from(new Set((purchaseRows || []).map(p => p.buyer_id)));
      const { data: buyerProfiles } = buyerIds.length > 0
        ? await supabase.from('user_profiles').select('user_id, display_name, handle, email').in('user_id', buyerIds)
        : { data: [] as { user_id: string; display_name: string | null; handle: string | null; email: string | null }[] };
      const buyerMap = new Map((buyerProfiles || []).map(p => [p.user_id, p]));
      const map: Record<string, PurchaseDetail & { buyer_name: string; buyer_email: string }> = {};
      for (const p of (purchaseRows || [])) {
        const profile = buyerMap.get(p.buyer_id);
        const email = profile?.email || '';
        map[p.listing_id] = {
          ...(p as PurchaseDetail),
          buyer_name: profile?.display_name || profile?.handle || (email ? email.split('@')[0] : '—'),
          buyer_email: email,
        };
      }
      setPurchasesByListing(map);

      setLoading(false);
    }
    load();
  }, [router]);

  // Honor ?focus=<id> after listings load: switch the filter tab so the
  // matching card is visible, scroll it into view, and trigger a 3s
  // highlight pulse. Runs only once per focus param value.
  useEffect(() => {
    const focusId = searchParams.get('focus');
    if (!focusId || loading || listings.length === 0) return;
    const target = listings.find(l => l.id === focusId);
    if (!target) return;
    if (filter !== 'all') {
      // Sold listings live in a sub-bucket (Claimed/Sold/Shipped) keyed off the
      // linked order, so resolve to that rather than the raw 'sold' status.
      const targetTab: FilterTab = target.status === 'removed'
        ? 'all'
        : target.status === 'sold'
          ? soldBucketOf(target, purchasesByListing[target.id])
          : (target.status as FilterTab);
      if (filter !== targetTab) setFilter(targetTab);
    }
    setFocusedId(focusId);
    // Wait a tick for the (possibly filter-switched) DOM to render before
    // scrolling. RAF nesting handles the "switch filter → next paint" hop.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(`listing-${focusId}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    const t = setTimeout(() => setFocusedId(null), 3000);
    return () => clearTimeout(t);
    // We only respond to the actual focus param + first load — not every
    // listings/filter update — so the highlight doesn't keep retriggering.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, loading]);

  useEffect(() => {
    if (!userId) return;
    if (searchParams?.get('prefill') !== '1') return;
    const draft = emptyDraft(userId, defaultShipping);
    const yearParam = searchParams.get('year');
    if (yearParam) draft.year = Number(yearParam) || null;
    draft.brand = searchParams.get('brand') || '';
    draft.card_number = searchParams.get('card') || '';
    draft.player = searchParams.get('player') || '';
    // Singles & Items carry a free-text description (a box, an autograph, a
    // variation) that has no home in the year/brand/card fields.
    const descParam = searchParams.get('description');
    if (descParam) draft.description = descParam;
    const ct = searchParams.get('condition_type');
    if (ct === 'graded') {
      draft.condition_type = 'graded';
      draft.grading_company = searchParams.get('grading_company') || '';
      draft.grade = searchParams.get('grade') || '';
    } else if (ct === 'raw') {
      draft.condition_type = 'raw';
      draft.raw_grade = searchParams.get('raw_grade') || '';
    }
    const costParam = searchParams.get('cost');
    if (costParam) {
      const c = Number(costParam);
      if (!Number.isNaN(c)) draft.cost = c;
    }
    const tagParam = searchParams.get('tag');
    if (tagParam) draft.tag_number = tagParam;
    // Source linkage — lets us flip Owned on the right specific set row
    // (instead of every row with the same Card #) when the listing sells
    // or gets cancelled. setSlug + rowId together uniquely identify the
    // source row.
    const srcSetSlug = searchParams.get('source_set_slug');
    const srcCardNum = searchParams.get('source_card_number');
    const srcRowId = searchParams.get('source_row_id');
    if (srcSetSlug) draft.source_set_slug = srcSetSlug;
    if (srcCardNum) draft.source_card_number = srcCardNum;
    if (srcRowId) draft.source_row_id = srcRowId;
    const photos = searchParams.getAll('photo').filter(Boolean).slice(0, MAX_PHOTOS);
    if (photos.length > 0) draft.photos = photos;
    setEditing(draft);
    router.replace('/listings');
  }, [userId, searchParams, router, defaultShipping]);

  const counts = useMemo(() => {
    const c = { draft: 0, active: 0, claimed: 0, sold: 0, shipped: 0 };
    for (const l of listings) {
      if (l.status === 'draft') c.draft++;
      else if (l.status === 'active') c.active++;
      else if (l.status === 'sold') c[soldBucketOf(l, purchasesByListing[l.id])]++;
    }
    return c;
  }, [listings, purchasesByListing]);
  const metrics = useMemo(() => {
    let activeTotal = 0;
    let soldTotal = 0;
    for (const l of listings) {
      if (l.status === 'active' && l.asking_price) activeTotal += l.asking_price;
      if (l.status === 'sold' && l.sold_price) soldTotal += l.sold_price;
    }
    return { activeTotal, soldTotal };
  }, [listings]);
  const filtered = useMemo(() => {
    let arr: Listing[];
    if (filter === 'all') arr = listings;
    else if (filter === 'active' || filter === 'draft') arr = listings.filter(l => l.status === filter);
    else arr = listings.filter(l => l.status === 'sold' && soldBucketOf(l, purchasesByListing[l.id]) === filter);
    const q = searchQuery.trim();
    if (q) {
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      // A bare 4-digit term is a YEAR, matched against the real year column —
      // never as a substring of the text blob. Without this, any listing whose
      // title/description/tag/etc. happens to contain "1971" (a price-guide
      // reference, a bulk-import artifact, a set-break range) would match a
      // search for "1971" even though its actual year is 1970. Remaining terms
      // match the identifying-fields blob as before. Mirrors the storefront
      // search fix in app/seller/[handle]/StorefrontListings.tsx.
      const yearTerms = terms.filter(t => /^\d{4}$/.test(t));
      const textTerms = terms.filter(t => !/^\d{4}$/.test(t));
      arr = arr.filter(l => {
        if (yearTerms.length && !yearTerms.every(t => String(l.year ?? '') === t)) return false;
        if (textTerms.length) {
          const hay = [
            l.title, l.player, l.brand, l.card_number,
            l.description, l.raw_grade, l.grading_company, l.grade, l.tag_number,
          ].filter(Boolean).join(' ').toLowerCase();
          if (!textTerms.every(t => hay.includes(t))) return false;
        }
        return true;
      });
    }
    // Default order: year → brand → card # (numeric so '5' < '11') → player.
    // Matches the marketplace + scan-batch sort so sellers see their listings
    // in the same order buyers do.
    const defaultCmp = (a: Listing, b: Listing) => {
      const yearDiff = (a.year || 0) - (b.year || 0);
      if (yearDiff !== 0) return yearDiff;
      const brandCmp = (a.brand || '').localeCompare(b.brand || '');
      if (brandCmp !== 0) return brandCmp;
      const cardCmp = (a.card_number || '').localeCompare(b.card_number || '', undefined, { numeric: true });
      if (cardCmp !== 0) return cardCmp;
      return (a.player || '').localeCompare(b.player || '');
    };
    const dir = sortDir === 'desc' ? -1 : 1;
    // Missing values (null cost/asking price, blank card/tag number) always
    // sort to the bottom regardless of direction so the meaningful rows stay
    // on top, then fall back to the default order to keep ties stable.
    arr = [...arr].sort((a, b) => {
      if (sortKey === 'cost' || sortKey === 'asking_price') {
        const av = sortKey === 'cost' ? a.cost : a.asking_price;
        const bv = sortKey === 'cost' ? b.cost : b.asking_price;
        const am = av === null || av === undefined;
        const bm = bv === null || bv === undefined;
        if (am && bm) return defaultCmp(a, b);
        if (am) return 1;
        if (bm) return -1;
        const diff = (av as number) - (bv as number);
        return diff !== 0 ? diff * dir : defaultCmp(a, b);
      }
      if (sortKey === 'card_number' || sortKey === 'tag_number') {
        const av = (sortKey === 'card_number' ? a.card_number : a.tag_number) || '';
        const bv = (sortKey === 'card_number' ? b.card_number : b.tag_number) || '';
        const am = av.trim() === '';
        const bm = bv.trim() === '';
        if (am && bm) return defaultCmp(a, b);
        if (am) return 1;
        if (bm) return -1;
        const cmp = av.localeCompare(bv, undefined, { numeric: true });
        return cmp !== 0 ? cmp * dir : defaultCmp(a, b);
      }
      return defaultCmp(a, b);
    });
    return arr;
  }, [listings, filter, searchQuery, purchasesByListing, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  // Changing tab or search resets to the first page; if the active page no
  // longer exists after filtering, snap back to the last valid one.
  useEffect(() => { setPage(1); }, [filter, searchQuery, sortKey, sortDir]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const paged = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  function openNew() {
    setFormError('');
    setNewPickerOpen(true);
  }
  function openBlankNew() {
    setFormError('');
    setNewPickerOpen(false);
    setEditing(emptyDraft(userId, defaultShipping));
  }
  function openInventoryNew() {
    setFormError('');
    setNewPickerOpen(false);
    setInventoryOpen(true);
  }
  function openEdit(l: Listing) {
    setFormError('');
    setEditing({ ...l });
  }
  function closeEdit() {
    setEditing(null);
    setFormError('');
  }

  async function saveListing() {
    if (!editing) return;
    setFormError('');
        if (!editing.year) { setFormError('Year is required.'); return; }
    if (!editing.brand?.trim()) { setFormError('Brand is required.'); return; }
    if (!editing.card_number?.trim()) { setFormError('Card # is required.'); return; }
    if (!editing.player?.trim()) { setFormError('Player is required.'); return; }
    if (editing.condition_type === 'graded' && (!editing.grading_company || !editing.grade)) {
      setFormError('Graded cards need a grading company and grade.');
      return;
    }
    if (editing.condition_type === 'raw' && !editing.raw_grade) {
      setFormError('Raw cards need a raw grade.');
      return;
    }
    setSaving(true);
    const supabase = createClient();
    const payload = {
      ...editing,
      title: buildTitle(editing),
      year: editing.year ? Number(editing.year) : null,
      asking_price: editing.asking_price !== null && editing.asking_price !== undefined && String(editing.asking_price) !== '' ? Number(editing.asking_price) : null,
      cost: editing.cost !== null && editing.cost !== undefined && String(editing.cost) !== '' ? Number(editing.cost) : null,
      updated_at: new Date().toISOString(),
      // Only sent once the seller has touched the field, so saves keep
      // working before the fb_post_url migration has been applied.
      ...(editing.fb_post_url !== undefined ? { fb_post_url: editing.fb_post_url?.trim() || null } : {}),
    };
    if (editing.id) {
      const { data, error } = await supabase.from('listings').update(payload).eq('id', editing.id).select().single();
      if (error) { setFormError(error.message); setSaving(false); return; }
      setListings(prev => prev.map(l => l.id === editing.id ? (data as Listing) : l));
    } else {
      const { data, error } = await supabase.from('listings').insert(payload).select().single();
      if (error) { setFormError(error.message); setSaving(false); return; }
      setListings(prev => [data as Listing, ...prev]);
    }
    setSaving(false);
    setEditing(null);
  }

  async function setStatus(id: string, status: Status, sold_price?: number) {
    setWorking(id);
    const supabase = createClient();
    const update: Partial<Listing> = { status };
    if (status === 'sold') {
      update.sold_at = new Date().toISOString();
      if (sold_price !== undefined) update.sold_price = sold_price;
    }
    const { data, error } = await supabase.from('listings').update(update).eq('id', id).select().single();
    setWorking(null);
    if (error) { alert('Update failed: ' + error.message); return; }
    if (status === 'removed') {
      setListings(prev => prev.filter(l => l.id !== id));
    } else {
      setListings(prev => prev.map(l => l.id === id ? (data as Listing) : l));
    }
  }

  async function uploadPhoto(file: File) {
    if (!editing?.id || !userId) { alert('Save the listing before adding photos.'); return; }
    if ((editing.photos?.length || 0) >= MAX_PHOTOS) { alert(`Max ${MAX_PHOTOS} photos.`); return; }
    const supabase = createClient();
    // Auto-trim scanner overscan before upload. The helper returns the
    // original file unchanged when no uniform mat is detectable.
    const trimmed = await cropScanPadding(file);
    const ext = (trimmed.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `${userId}/listings/${editing.id}/${Date.now()}.${ext}`;
    const { error: upErr } = await uploadCardImageWithThumb(supabase, path, trimmed);
    if (upErr) { alert('Upload failed: ' + upErr.message); return; }
    const { data } = supabase.storage.from('card-images').getPublicUrl(path);
    const url = data.publicUrl;
    const newPhotos = [...(editing.photos || []), url];
    const { error: updErr } = await supabase.from('listings').update({ photos: newPhotos }).eq('id', editing.id);
    if (updErr) { alert(updErr.message); return; }
    setEditing(prev => prev ? { ...prev, photos: newPhotos } : prev);
    setListings(prev => prev.map(l => l.id === editing.id ? { ...l, photos: newPhotos } : l));
  }

  async function deletePhoto(idx: number) {
    if (!editing?.id || !editing.photos) return;
    const url = editing.photos[idx];
    if (!url) return;
    const supabase = createClient();
    const newPhotos = editing.photos.filter((_, i) => i !== idx);
    const { error } = await supabase.from('listings').update({ photos: newPhotos }).eq('id', editing.id);
    if (error) { alert(error.message); return; }
    setEditing(prev => prev ? { ...prev, photos: newPhotos } : prev);
    setListings(prev => prev.map(l => l.id === editing.id ? { ...l, photos: newPhotos } : l));
    // Drop the reference first, then prune. Removing the object outright also
    // left its `.thumb.jpg` sibling behind, and blanked the photo on any set
    // row the listing was created from — both share this one object.
    if (userId) await pruneCardImages(supabase, userId, [url]);
  }

  async function replacePhoto(idx: number, blob: Blob) {
    if (!editing?.id || !userId || !editing.photos) return;
    const oldUrl = editing.photos[idx];
    const supabase = createClient();
    const path = `${userId}/listings/${editing.id}/${Date.now()}-edit.jpg`;
    const { error: upErr } = await uploadCardImageWithThumb(supabase, path, blob, { contentType: 'image/jpeg' });
    if (upErr) { alert('Upload failed: ' + upErr.message); return; }
    const url = supabase.storage.from('card-images').getPublicUrl(path).data.publicUrl;
    const newPhotos = editing.photos.map((u, i) => i === idx ? url : u);
    const { error: updErr } = await supabase.from('listings').update({ photos: newPhotos }).eq('id', editing.id);
    if (updErr) { alert(updErr.message); return; }
    setEditing(prev => prev ? { ...prev, photos: newPhotos } : prev);
    setListings(prev => prev.map(l => l.id === editing.id ? { ...l, photos: newPhotos } : l));
    if (oldUrl) await pruneCardImages(supabase, userId, [oldUrl]);
  }

  async function markSold(l: Listing) {
    const input = prompt('Final sale price:', l.asking_price ? String(l.asking_price) : '');
    if (input === null) return;
    const trimmed = input.trim();
    const price = trimmed === '' ? undefined : Number(trimmed.replace(/[^0-9.]/g, ''));
    if (price !== undefined && (Number.isNaN(price) || price < 0)) { alert('Invalid price.'); return; }
    await setStatus(l.id, 'sold', price);
  }

  async function deleteListing(l: Listing) {
    if (!confirm(`Delete listing "${l.title}"? This cannot be undone.`)) return;
    setWorking(l.id);
    const supabase = createClient();
    // A listing is blocked from hard delete if any other table still
    // references it via FK. Soft-delete (status='removed') in that case so
    // history is preserved.
    const [purchaseLink, claimLink, auctionLink] = await Promise.all([
      supabase.from('purchases').select('id').eq('listing_id', l.id).limit(1),
      supabase.from('fb_claim_sale_items').select('id').eq('listing_id', l.id).limit(1),
      supabase.from('fb_auction_lots').select('id').eq('listing_id', l.id).limit(1),
    ]);
    const isReferenced = (purchaseLink.data || []).length > 0
      || (claimLink.data || []).length > 0
      || (auctionLink.data || []).length > 0;
    if (isReferenced) {
      const { error } = await supabase.from('listings').update({ status: 'removed' }).eq('id', l.id);
      setWorking(null);
      if (error) { alert('Delete failed: ' + error.message); return; }
    } else {
      const { error } = await supabase.from('listings').delete().eq('id', l.id);
      setWorking(null);
      if (error) { alert('Delete failed: ' + error.message); return; }
      if (userId) await pruneCardImages(supabase, userId, l.photos || []);
    }
    setListings(prev => prev.filter(x => x.id !== l.id));
  }
  function toggleSelected(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function selectAllVisible() {
    setSelectedIds(new Set(filtered.map(l => l.id)));
  }
  function clearSelection() {
    setSelectedIds(new Set());
  }
  async function bulkSetStatus(status: 'active' | 'draft') {
    if (selectedIds.size === 0) return;
    setBulkWorking(true);
    const supabase = createClient();
    const ids = Array.from(selectedIds);
    // Chunk by 200 IDs to stay under PostgREST's URL length limit
    // (~8 KB). A flat .in('id', ids) with 600+ UUIDs returns 400 Bad
    // Request because the encoded list overflows the query string.
    const CHUNK = 200;
    const errors: string[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const slice = ids.slice(i, i + CHUNK);
      const { error } = await supabase.from('listings').update({ status }).in('id', slice);
      if (error) errors.push(error.message);
    }
    setBulkWorking(false);
    if (errors.length > 0) { alert('Bulk update failed: ' + errors[0]); return; }
    setListings(prev => prev.map(l => selectedIds.has(l.id) ? { ...l, status } : l));
    setSelectedIds(new Set());
  }

  // Promote any draft listings in `ids` to active (so they're pickable in the
  // FB sale picker), then route to the new auction or claim sale page with the
  // ids pre-selected via URL param. Each FB-new page reads `listing_ids`.
  async function sendListingsToFB(ids: string[], target: 'auction' | 'claim') {
    if (ids.length === 0) return;
    const idsInUse = listings.filter(l => ids.includes(l.id));
    const draftIds = idsInUse.filter(l => l.status === 'draft').map(l => l.id);
    if (draftIds.length > 0) {
      const supabase = createClient();
      const { error } = await supabase.from('listings').update({ status: 'active' }).in('id', draftIds);
      if (error) { alert('Could not activate the listing(s): ' + error.message); return; }
      setListings(prev => prev.map(l => draftIds.includes(l.id) ? { ...l, status: 'active' } : l));
    }
    const path = target === 'auction' ? '/fb-auctions/new' : '/fb-claim-sales/new';
    router.push(`${path}?listing_ids=${ids.join(',')}`);
  }
  async function bulkSendToFB(target: 'auction' | 'claim') {
    if (selectedIds.size === 0) return;
    await sendListingsToFB(Array.from(selectedIds), target);
  }

  // Apply a partial patch to every selected listing in a single Supabase
  // round trip. The caller assembles `patch` from the BulkEditModal's
  // per-field "Apply" toggles, so unchecked fields are simply absent from
  // the object and stay untouched. Title is recomputed when any title-
  // contributing field changes, otherwise left alone.
  async function applyBulkEdit(patch: Partial<Listing>, tagAutoNumber?: { prefix: string; start: number; width: number }) {
    if (selectedIds.size === 0 || (Object.keys(patch).length === 0 && !tagAutoNumber)) return;
    setBulkWorking(true);
    const supabase = createClient();
    const ids = Array.from(selectedIds);

    // Title is derived from year + brand + card_number + player + condition.
    // For bulk edits we recompute per-listing so each row's existing values
    // mix with the new ones. We fetch nothing extra — we already have the
    // current listing rows in local state.
    const titleAffecting = new Set(['year', 'brand', 'condition_type', 'raw_grade', 'grading_company', 'grade']);
    const titleNeedsRebuild = Object.keys(patch).some(k => titleAffecting.has(k));

    // Auto-numbering forces a per-row path. We walk the selected rows in
    // the same visible order the seller sees (year/brand/card#/player)
    // so the sequence feels natural when scanning the page top-to-bottom.
    const perRowTags = new Map<string, string>();
    if (tagAutoNumber) {
      const ordered = filtered.filter(l => selectedIds.has(l.id));
      ordered.forEach((l, i) => {
        const n = tagAutoNumber.start + i;
        const padded = String(n).padStart(tagAutoNumber.width, '0');
        perRowTags.set(l.id, `${tagAutoNumber.prefix}${padded}`);
      });
    }
    const needsPerRow = titleNeedsRebuild || tagAutoNumber;

    if (needsPerRow) {
      // Per-row update so we can recompute title and/or assign unique tags.
      // Payload per row is tiny; fire in parallel via Promise.all.
      const updates = listings.filter(l => selectedIds.has(l.id)).map(l => {
        const merged: Partial<Listing> = { ...l, ...patch };
        const row: Record<string, unknown> = { ...patch };
        if (titleNeedsRebuild) row.title = buildTitle(merged);
        if (perRowTags.has(l.id)) row.tag_number = perRowTags.get(l.id);
        return supabase.from('listings').update(row).eq('id', l.id);
      });
      const results = await Promise.all(updates);
      const firstErr = results.find(r => r.error);
      if (firstErr?.error) { setBulkWorking(false); alert('Bulk edit failed: ' + firstErr.error.message); return; }
    } else {
      // Chunk by 200 IDs — same PostgREST URL-length limit fix as
      // bulkSetStatus. Without this, selections of 500+ blow past the
      // query string cap and PostgREST returns 400.
      const CHUNK = 200;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        const { error } = await supabase.from('listings').update(patch).in('id', slice);
        if (error) { setBulkWorking(false); alert('Bulk edit failed: ' + error.message); return; }
      }
    }

    // Patch local state without a refetch.
    setListings(prev => prev.map(l => {
      if (!selectedIds.has(l.id)) return l;
      const merged = { ...l, ...patch } as Listing;
      if (titleNeedsRebuild) merged.title = buildTitle(merged);
      if (perRowTags.has(l.id)) merged.tag_number = perRowTags.get(l.id)!;
      return merged;
    }));
    setBulkWorking(false);
    setBulkEditOpen(false);
  }

  async function bulkDelete() {
    if (selectedIds.size === 0) return;
    const n = selectedIds.size;
    if (!confirm(`Delete ${n} listing${n === 1 ? '' : 's'}?\n\nListings linked to a sale (claim sale, auction lot, or purchase) will be archived (status set to "removed", kept for sales history). Listings with no sales history will be permanently deleted.`)) return;
    setBulkWorking(true);
    const supabase = createClient();
    const ids = Array.from(selectedIds);

    // PostgREST caps URL length around 8 KB. With UUIDs at 36 chars each,
    // anything over ~200 IDs in a single .in() overflows the query string
    // and returns 400 Bad Request. Chunk every multi-id call below.
    const CHUNK = 200;
    function chunks<T>(arr: T[]): T[][] {
      const out: T[][] = [];
      for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
      return out;
    }

    // Listings referenced by any other table (purchases, claim sale items,
    // auction lots) need a soft delete so we don't trip an FK constraint.
    const idChunks = chunks(ids);
    const blockedIds = new Set<string>();
    for (const slice of idChunks) {
      const [purchaseRes, claimRes, auctionRes] = await Promise.all([
        supabase.from('purchases').select('listing_id').in('listing_id', slice),
        supabase.from('fb_claim_sale_items').select('listing_id').in('listing_id', slice),
        supabase.from('fb_auction_lots').select('listing_id').in('listing_id', slice),
      ]);
      for (const r of purchaseRes.data || []) if (r.listing_id) blockedIds.add(r.listing_id);
      for (const r of claimRes.data || []) if (r.listing_id) blockedIds.add(r.listing_id);
      for (const r of auctionRes.data || []) if (r.listing_id) blockedIds.add(r.listing_id);
    }
    const softIds = ids.filter(id => blockedIds.has(id));
    const hardIds = ids.filter(id => !blockedIds.has(id));

    const hardPhotoUrls: string[] = [];
    for (const l of listings.filter(x => hardIds.includes(x.id))) {
      for (const url of l.photos || []) if (url) hardPhotoUrls.push(url);
    }

    for (const slice of chunks(softIds)) {
      const { error } = await supabase.from('listings').update({ status: 'removed' }).in('id', slice);
      if (error) { setBulkWorking(false); alert('Bulk delete failed (hide): ' + error.message); return; }
    }
    for (const slice of chunks(hardIds)) {
      const { error } = await supabase.from('listings').delete().in('id', slice);
      if (error) { setBulkWorking(false); alert('Bulk delete failed (remove): ' + error.message); return; }
    }
    // Prune once the listings are gone, so photos still referenced by a set
    // row or an archived listing are left in place.
    if (userId && hardPhotoUrls.length > 0) await pruneCardImages(supabase, userId, hardPhotoUrls);

    setBulkWorking(false);
    setListings(prev => prev.filter(l => !selectedIds.has(l.id)));
    setSelectedIds(new Set());
    if (softIds.length > 0 && hardIds.length > 0) {
      alert(`Done — ${hardIds.length} permanently deleted, ${softIds.length} archived (kept for sales history).`);
    } else if (softIds.length > 0) {
      alert(`Archived ${softIds.length} listing${softIds.length === 1 ? '' : 's'} (linked to a sale, kept for sales history).`);
    }
  }


  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <SCLogo size={80} />
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(248,236,208,0.96)', backdropFilter: 'blur(8px)',
        borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '10px 28px', display: 'flex', alignItems: 'center', gap: 20 }}>
          <Link href="/home" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', flexShrink: 0 }}>
            <SCLogo size={40} />
            <div style={{ lineHeight: 0.95 }}>
              <div className="wordmark" style={{ fontSize: 20, color: 'var(--orange)' }}>Sports</div>
              <div className="display" style={{ fontSize: 12, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
            </div>
          </Link>
          <div className="eyebrow" style={{ fontSize: 11, color: 'var(--orange)' }}>★ My Listings ★</div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button onClick={openNew} className="btn btn-primary btn-sm">+ New Listing</button>
            <button onClick={() => setScansPickerOpen(true)} className="btn btn-ghost btn-sm">📷 Scans</button>
            <button onClick={() => setFbSalesPickerOpen(true)} className="btn btn-ghost btn-sm">📣 FB Sales</button>
            <button onClick={() => setDefaultsOpen(true)} className="btn btn-ghost btn-sm">⚙ Default Shipping</button>
            <Link href="/sales-metrics" className="btn btn-ghost btn-sm">📊 Metrics</Link>
            <button onClick={() => router.push('/home')} className="btn btn-outline btn-sm">← Home</button>
          </div>
        </div>
      </header>

      <div style={{ maxWidth: 1280, margin: '0 auto', padding: '32px 28px 80px' }}>
        <section style={{ padding: '18px 22px', background: 'var(--paper)', border: '1.5px solid var(--rule)', borderRadius: 10, marginBottom: 24 }}>
          <div className="eyebrow" style={{ fontSize: 12, color: 'var(--orange)', fontWeight: 700, marginBottom: 8 }}>★ How it works ★</div>
          <ol style={{ margin: 0, paddingLeft: 22, fontSize: 13.5, lineHeight: 1.65, color: 'var(--ink-soft)' }}>
            <li>Click <strong>+ New Listing</strong> to add one card at a time, pick from your inventory, or bulk-import from a CSV.</li>
            <li>Hit <strong>⚙ Default Shipping</strong> to set the shipping options you offer — these get applied automatically to every new listing you create.</li>
            <li>Listings start out as <strong>Draft</strong> while you finish details and add photos. When you&apos;re ready to sell, switch them to <strong>Active</strong> so they appear in the Marketplace.</li>
            <li>Use the tabs below to filter by status. Tick the checkboxes on multiple listings and you can <strong>Activate</strong>, <strong>Pause</strong> (move back to Draft), or <strong>Delete</strong> them in bulk.</li>
            <li>When a card sells, it moves to the <strong>Sold</strong> tab automatically and the buyer&apos;s order shows up in their Purchases.</li>
          </ol>
        </section>
        <div style={{
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 18,
        }}>
          <ListingsMetricCard label="Active total" value={fmtMoney(metrics.activeTotal)} />
          <ListingsMetricCard label="Sold total" value={fmtMoney(metrics.soldTotal)} accent />
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 24 }}>
          {(['active', 'draft', 'claimed', 'sold', 'shipped', 'all'] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`btn btn-sm ${filter === f ? 'btn-primary' : 'btn-ghost'}`}
            >
              {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
              <span style={{ marginLeft: 6, opacity: 0.8 }}>
                ({f === 'all' ? listings.length : counts[f]})
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              const stamp = new Date().toISOString().slice(0, 10);
              downloadInventoryCsv(filtered, `sports-collective-inventory-${filter}-${stamp}.csv`);
            }}
            disabled={filtered.length === 0}
            title={filtered.length === 0 ? 'No listings to download' : `Download ${filtered.length} listing${filtered.length === 1 ? '' : 's'} as CSV`}
            className="btn btn-sm btn-ghost"
            style={{ marginLeft: 'auto' }}
          >
            ⬇ Download CSV
          </button>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px',
            border: '1.5px solid var(--plum)', borderRadius: 100, background: 'var(--cream)',
            flex: 1, minWidth: 240, maxWidth: 420,
          }}>
            <span style={{ fontSize: 13, color: 'var(--plum)', fontWeight: 700 }}>🔍</span>
            <input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search — multi-term (e.g. 1971 Topps Munson)"
              style={{
                border: 'none', outline: 'none', background: 'transparent',
                fontFamily: 'var(--font-body)', fontSize: 12.5, flex: 1, color: 'var(--plum)',
              }}
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} title="Clear search"
                style={{ background: 'transparent', border: 'none', color: 'var(--plum)', cursor: 'pointer', fontSize: 14, padding: 0 }}>×</button>
            )}
          </div>
          {searchQuery && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 600 }}>
              {filtered.length} match{filtered.length === 1 ? '' : 'es'}
            </span>
          )}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px',
            border: '1.5px solid var(--plum)', borderRadius: 100, background: 'var(--cream)',
          }}>
            <span style={{ fontSize: 11, color: 'var(--orange)', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>Sort</span>
            <select
              value={sortKey}
              onChange={e => setSortKey(e.target.value as SortKey)}
              style={{
                border: 'none', outline: 'none', background: 'transparent',
                fontFamily: 'var(--font-body)', fontSize: 12.5, color: 'var(--plum)',
                fontWeight: 600, cursor: 'pointer',
              }}
            >
              {SORT_OPTIONS.map(o => (
                <option key={o.key} value={o.key}>{o.label}</option>
              ))}
            </select>
            {sortKey !== 'default' && (
              <button
                type="button"
                onClick={() => setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))}
                title={sortDir === 'asc' ? 'Ascending — click for descending' : 'Descending — click for ascending'}
                style={{
                  background: 'transparent', border: 'none', color: 'var(--plum)',
                  cursor: 'pointer', fontSize: 14, padding: 0, fontWeight: 700, lineHeight: 1,
                }}
              >
                {sortDir === 'asc' ? '↑' : '↓'}
              </button>
            )}
          </div>
        </div>

        {selectedIds.size > 0 && (
          <div style={{
            position: 'sticky', top: 64, zIndex: 40,
            background: 'var(--plum)', color: 'var(--mustard)',
            padding: '10px 18px', marginBottom: 14,
            borderRadius: 12, border: '2px solid var(--plum)',
            boxShadow: '0 4px 0 var(--plum-deep, rgba(0,0,0,0.2))',
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          }}>
            <span className="eyebrow" style={{ color: 'var(--mustard)', fontSize: 11 }}>
              {selectedIds.size} selected
            </span>
            <button type="button" onClick={selectAllVisible}
              className="btn btn-sm" style={{ background: 'transparent', color: 'var(--mustard)', border: '1.5px solid var(--mustard)' }}>
              Select all visible ({filtered.length})
            </button>
            <button type="button" onClick={() => bulkSetStatus('active')} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--teal)', color: 'var(--cream)', border: '1.5px solid var(--teal)' }}>
              ✓ Activate
            </button>
            <button type="button" onClick={() => bulkSetStatus('draft')} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--mustard)', color: 'var(--plum)', border: '1.5px solid var(--mustard)' }}>
              ⏸ Pause
            </button>
            <button type="button" onClick={() => setBulkEditOpen(true)} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--cream)', color: 'var(--plum)', border: '1.5px solid var(--cream)' }}>
              🛠 Bulk Edit
            </button>
            <button type="button" onClick={() => bulkSendToFB('auction')} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--teal)', color: 'var(--cream)', border: '1.5px solid var(--teal)' }}>
              📣 Send to Auction
            </button>
            <button type="button" onClick={() => bulkSendToFB('claim')} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--orange)', color: 'var(--cream)', border: '1.5px solid var(--orange)' }}>
              🎯 Send to Claim Sale
            </button>
            <button type="button" onClick={bulkDelete} disabled={bulkWorking}
              className="btn btn-sm" style={{ background: 'var(--rust)', color: 'var(--cream)', border: '1.5px solid var(--rust)' }}>
              🗑 Delete
            </button>
            <button type="button" onClick={clearSelection}
              className="btn btn-sm" style={{ background: 'transparent', color: 'var(--mustard)', border: '1.5px solid var(--mustard)', marginLeft: 'auto' }}>
              Clear
            </button>
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="panel-bordered" style={{ padding: '48px 32px', textAlign: 'center' }}>
            <div className="display" style={{ fontSize: 22, color: 'var(--plum)', marginBottom: 8 }}>No {filter === 'all' ? '' : filter} listings</div>
            <p style={{ color: 'var(--ink-mute)', fontSize: 13 }}>Click <strong>+ New Listing</strong> to create one.</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Pagination
              total={filtered.length} page={page} pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={s => { setPageSize(s); setPage(1); }}
            />
            {paged.map(l => {
              const profit = l.status === 'sold' && l.sold_price !== null && l.cost !== null ? l.sold_price - l.cost : null;
              const statusBg = l.status === 'active' ? 'var(--teal)' : l.status === 'sold' ? 'var(--plum)' : 'var(--mustard)';
              const statusFg = l.status === 'draft' ? 'var(--plum)' : 'var(--cream)';
              const purchase = purchasesByListing[l.id];
              return (
                <div key={l.id} id={`listing-${l.id}`} className="panel-bordered"
                  style={{
                    padding: '18px 22px',
                    transition: 'box-shadow 0.4s ease, border-color 0.4s ease',
                    boxShadow: focusedId === l.id ? '0 0 0 4px var(--orange)' : undefined,
                    borderColor: focusedId === l.id ? 'var(--orange)' : undefined,
                    scrollMarginTop: 80,
                  }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, flexWrap: 'wrap' }}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(l.id)}
                      onChange={() => toggleSelected(l.id)}
                      style={{ width: 18, height: 18, marginTop: 4, accentColor: 'var(--plum)', cursor: 'pointer', flexShrink: 0 }}
                      aria-label="Select listing"
                    />
                    {l.photos && l.photos.length > 0 && (
                      <ListingPhotoStrip photos={l.photos} />
                    )}
                    <div style={{ flex: 1, minWidth: 280 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                        <div className="display" style={{ fontSize: 18, color: 'var(--plum)' }}>{l.title}</div>
                        <span style={{
                          fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', padding: '2px 8px', borderRadius: 100,
                          background: statusBg, color: statusFg,
                        }}>
                          {l.status.toUpperCase()}
                        </span>
                        {l.status === 'sold' && l.sold_channel && (
                          <span title="Where this card sold"
                            style={{
                              fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', padding: '2px 8px', borderRadius: 100,
                              background: l.sold_channel === 'auction' ? 'var(--teal)' : l.sold_channel === 'claim' ? 'var(--orange)' : 'var(--plum)',
                              color: 'var(--cream)',
                            }}>
                            {l.sold_channel === 'auction' ? 'AUCTION' : l.sold_channel === 'claim' ? 'CLAIM SALE' : 'MARKETPLACE'}
                          </span>
                        )}
                        {l.status === 'active' && (!l.asking_price || l.asking_price <= 0) && (
                          <span title="Hidden from the marketplace until a price is set"
                            style={{
                              fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', padding: '2px 8px', borderRadius: 100,
                              background: 'var(--mustard)', color: 'var(--plum)',
                            }}>
                            HIDDEN · NO PRICE
                          </span>
                        )}
                        {l.tag_number && (
                          <span title="Your inventory tag — private to you"
                            className="mono"
                            style={{
                              fontSize: 10, fontWeight: 700, letterSpacing: '0.05em', padding: '3px 8px', borderRadius: 6,
                              background: l.status === 'sold' ? 'var(--orange)' : 'var(--cream)',
                              color: l.status === 'sold' ? 'var(--cream)' : 'var(--plum)',
                              border: l.status === 'sold' ? '1.5px solid var(--orange)' : '1.5px solid var(--plum)',
                            }}>
                            🏷 {l.tag_number}
                          </span>
                        )}
                        {l.source_set_slug && (
                          <Link
                            href={l.source_set_slug === 'items'
                              ? '/items'
                              : `/set/${encodeURIComponent(l.source_set_slug)}${l.source_row_id ? `#row-${l.source_row_id}` : ''}`}
                            title={l.source_set_slug === 'items' ? 'Open this item in Singles & Items' : 'Open the source row in its set'}
                            style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--teal)', textDecoration: 'none', padding: '3px 6px', borderRadius: 4, border: '1px dashed var(--teal)' }}>
                            {l.source_set_slug === 'items' ? '↗ View in items' : '↗ View in set'}
                          </Link>
                        )}
                      </div>
                      {l.description && (
                        <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.5 }}>{l.description}</p>
                      )}
                      <div style={{ display: 'flex', gap: 22, fontSize: 13, marginTop: 10, flexWrap: 'wrap' }}>
                        <span><span className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginRight: 6 }}>Asking</span><strong>{fmtMoney(l.asking_price)}</strong></span>
                        <span><span className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginRight: 6 }}>Cost</span>{fmtMoney(l.cost)}</span>
                        {l.tag_number && l.tag_number.trim() && (
                          <span><span className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginRight: 6 }}>Item #</span>{l.tag_number}</span>
                        )}
                        {l.status === 'sold' && (
                          <>
                            <span><span className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginRight: 6 }}>Sold For</span><strong>{fmtMoney(l.sold_price)}</strong></span>
                            {profit !== null && (
                              <span style={{ color: profit >= 0 ? 'var(--teal)' : 'var(--rust)', fontWeight: 700 }}>
                                <span className="eyebrow" style={{ fontSize: 9, color: 'var(--orange)', marginRight: 6 }}>Profit</span>
                                {profit >= 0 ? '+' : ''}{fmtMoney(profit)}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      {l.status === 'sold' && purchase && (
                        <div style={{
                          marginTop: 10, padding: '8px 12px',
                          background: 'var(--paper)', border: '1.5px solid var(--rule)', borderRadius: 8,
                          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
                        }}>
                          <span style={{
                            fontSize: 9, fontWeight: 700, letterSpacing: '0.1em', padding: '2px 8px', borderRadius: 100,
                            background: purchase.status === 'paid' ? 'var(--mustard)' : purchase.status === 'shipped' ? 'var(--orange)' : purchase.status === 'completed' ? 'var(--teal)' : purchase.status === 'cancelled' ? 'var(--ink-mute)' : 'var(--rust)',
                            color: purchase.status === 'paid' ? 'var(--plum)' : 'var(--cream)',
                          }}>
                            {purchase.status.toUpperCase()}
                          </span>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 600 }}>
                            Buyer:{' '}
                            {purchase.buyer_email ? (
                              <a href={`mailto:${purchase.buyer_email}?subject=${encodeURIComponent(`Sports Collective: ${l.title}`)}`}
                                style={{ color: 'var(--orange)' }}>
                                {purchase.buyer_name}
                              </a>
                            ) : (
                              purchase.buyer_name
                            )}
                          </span>
                          {purchase.order_id ? (
                            <Link href={`/orders/${purchase.order_id}`}
                              className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }}>
                              View Invoice →
                            </Link>
                          ) : (
                            <button type="button" onClick={() => setOpenPurchaseId(purchase.id)}
                              className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }}>
                              View Details →
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0, minWidth: 130 }}>
                      <button onClick={() => openEdit(l)} className="btn btn-ghost btn-sm" style={{ justifyContent: 'center' }}>Edit</button>
                      {(l.status === 'active' || l.status === 'sold') && (
                        <CopyListingLink listingId={l.id} label="Public link" className="btn btn-outline btn-sm" style={{ justifyContent: 'center' }} />
                      )}
                      {(l.status === 'active' || l.status === 'draft') && (
                        <>
                          <button onClick={() => sendListingsToFB([l.id], 'auction')} className="btn btn-sm" style={{ justifyContent: 'center', background: 'var(--teal)', color: 'var(--cream)', border: '1.5px solid var(--teal)' }}>
                            📣 Auction
                          </button>
                          <button onClick={() => sendListingsToFB([l.id], 'claim')} className="btn btn-sm" style={{ justifyContent: 'center', background: 'var(--orange)', color: 'var(--cream)', border: '1.5px solid var(--orange)' }}>
                            🎯 Claim Sale
                          </button>
                        </>
                      )}
                      {l.status === 'draft' && (
                        <button onClick={() => setStatus(l.id, 'active')} disabled={working === l.id} className="btn btn-primary btn-sm" style={{ justifyContent: 'center' }}>
                          {working === l.id ? '…' : '✓ Activate'}
                        </button>
                      )}
                      {l.status === 'active' && (
                        <>
                          <button onClick={() => markSold(l)} disabled={working === l.id} className="btn btn-sm" style={{ justifyContent: 'center', background: 'var(--plum)', color: 'var(--mustard)', border: '2px solid var(--plum)' }}>
                            {working === l.id ? '…' : '$ Mark Sold'}
                          </button>
                          <button onClick={() => setStatus(l.id, 'draft')} disabled={working === l.id} className="btn btn-ghost btn-sm" style={{ justifyContent: 'center' }}>
                            Pause (→ Draft)
                          </button>
                        </>
                      )}
                      {l.status === 'sold' && (
                        <button onClick={() => setStatus(l.id, 'active')} disabled={working === l.id} className="btn btn-ghost btn-sm" style={{ justifyContent: 'center' }}>
                          Reactivate
                        </button>
                      )}
                      <button onClick={() => deleteListing(l)} disabled={working === l.id} className="btn btn-sm" style={{ justifyContent: 'center', background: 'transparent', color: 'var(--ink-mute)', border: '1.5px solid var(--rule)' }}>
                        🗑 Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            <Pagination
              total={filtered.length} page={page} pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={s => { setPageSize(s); setPage(1); }}
            />
          </div>
        )}
      </div>

      {bulkEditOpen && (
        <BulkEditModal
          count={selectedIds.size}
          working={bulkWorking}
          onCancel={() => setBulkEditOpen(false)}
          onApply={applyBulkEdit}
        />
      )}

      {editing && (
        <ListingEditor
          draft={editing}
          onChange={setEditing}
          onCancel={closeEdit}
          onSave={saveListing}
          saving={saving}
          error={formError}
          onUploadPhoto={uploadPhoto}
          onDeletePhoto={deletePhoto}
          onReplacePhoto={replacePhoto}
          onResearchPrice={() => setResearchOpen(true)}
        />
      )}
      <MarketResearchModal
        open={researchOpen && !!editing}
        onClose={() => setResearchOpen(false)}
        card={{
          year: editing?.year ?? null,
          brand: editing?.brand ?? null,
          card_number: editing?.card_number ?? null,
          player: editing?.player ?? null,
          grade: editing?.grade ?? null,
          grading_company: editing?.grading_company ?? null,
          raw_grade: editing?.raw_grade ?? null,
          listing_id: editing?.id ?? null,
        }}
        onApply={(v) => setEditing(prev => prev ? { ...prev, asking_price: Math.round(v * 100) / 100 } : prev)}
      />
      {importOpen && (
        <ImportListingsModal
          userId={userId}
          onClose={() => setImportOpen(false)}
          onComplete={(newListings) => {
            setListings(prev => [...newListings, ...prev]);
            setImportOpen(false);
          }}
        />
      )}

      {newPickerOpen && (
        <NewListingPicker
          onClose={() => setNewPickerOpen(false)}
          onChooseBlank={openBlankNew}
          onChooseInventory={openInventoryNew}
          onChooseBulk={() => { setNewPickerOpen(false); setImportOpen(true); }}
        />
      )}

      {scansPickerOpen && (
        <ChoicePicker
          title="Add Scans"
          subtitle="Pick where you want to attach card scans."
          choices={[
            {
              icon: '📷',
              label: 'Add Scans to Single Cards',
              hint: 'Match scans to individual listings — front and back per card.',
              onClick: () => { setScansPickerOpen(false); router.push('/listings/scan-inbox'); },
            },
            {
              icon: '🗂',
              label: 'Bulk Scan to Selected Listings',
              hint: 'Pick listings in scan order, drop fronts + backs, app pairs them positionally.',
              onClick: () => { setScansPickerOpen(false); router.push('/listings/scan-batch'); },
            },
            {
              icon: '📚',
              label: 'Add Scans to Set Inventory',
              hint: 'Bulk attach scans to rows in one of your sets.',
              onClick: () => { setScansPickerOpen(false); router.push('/listings/scan-from-set'); },
            },
            {
              icon: '🪟',
              label: 'Multi-Card Scan (2×3 grid)',
              hint: 'Upload one image of 6 fronts + one of 6 backs. Splits losslessly into 6 cards and assigns each to a row.',
              onClick: () => { setScansPickerOpen(false); router.push('/listings/scan-multi-card'); },
            },
          ]}
          onClose={() => setScansPickerOpen(false)}
        />
      )}

      {fbSalesPickerOpen && (
        <ChoicePicker
          title="FB Sales"
          subtitle="Which kind of Facebook sale do you want to manage?"
          choices={[
            {
              icon: '🔨',
              label: 'Auctions',
              hint: 'Bidding-style sales with current high bid per lot.',
              onClick: () => { setFbSalesPickerOpen(false); router.push('/fb-auctions'); },
            },
            {
              icon: '🏷',
              label: 'Claim Sales',
              hint: 'Fixed-price multi-lot posts where buyers claim in the comments.',
              onClick: () => { setFbSalesPickerOpen(false); router.push('/fb-claim-sales'); },
            },
          ]}
          onClose={() => setFbSalesPickerOpen(false)}
        />
      )}

      {inventoryOpen && (
        <InventoryListingWizard
          userId={userId}
          defaultShipping={defaultShipping}
          onClose={() => setInventoryOpen(false)}
          onComplete={(newListings) => {
            setListings(prev => [...newListings, ...prev]);
            setInventoryOpen(false);
          }}
        />
      )}

      {defaultsOpen && (
        <DefaultShippingModal
          userId={userId}
          initial={defaultShipping}
          onClose={() => setDefaultsOpen(false)}
          onSaved={(opts) => { setDefaultShipping(opts); setDefaultsOpen(false); }}
        />
      )}

      {openPurchaseId && (() => {
        const purchase = Object.values(purchasesByListing).find(p => p.id === openPurchaseId);
        if (!purchase) return null;
        return (
          <PurchaseDetailModal
            purchase={purchase}
            mode="seller"
            counterparty={{ name: purchase.buyer_name, email: purchase.buyer_email }}
            onClose={() => setOpenPurchaseId(null)}
            onUpdated={(updated) => {
              setPurchasesByListing(prev => ({
                ...prev,
                [updated.listing_id]: { ...prev[updated.listing_id], ...updated },
              }));
              if (updated.status === 'cancelled') {
                setListings(prev => prev.map(x => x.id === updated.listing_id ? { ...x, status: 'active' } : x));
              }
            }}
          />
        );
      })()}
    </div>
  );
}

// Bulk edit a selection of listings. Every field has its own "Apply" toggle
// so the user can't accidentally wipe data they didn't intend to touch —
// only checked fields get included in the update payload. After the form
// passes validation we show a confirmation step that summarizes the diff
// before the actual write.
function BulkEditModal({
  count, working, onCancel, onApply,
}: {
  count: number;
  working: boolean;
  onCancel: () => void;
  onApply: (patch: Partial<Listing>, tagAutoNumber?: { prefix: string; start: number; width: number }) => Promise<void>;
}) {
  type ConditionPick = '' | 'raw' | 'graded';
  const [applyYear, setApplyYear] = useState(false);
  const [applyBrand, setApplyBrand] = useState(false);
  const [applyCondition, setApplyCondition] = useState(false);
  const [applyAsking, setApplyAsking] = useState(false);
  const [applyCost, setApplyCost] = useState(false);
  const [applyDescription, setApplyDescription] = useState(false);
  const [applyShipping, setApplyShipping] = useState(false);
  // Tag # is auto-numbered (never a single value) since each card needs
  // a unique tag. Stored as a separate apply flag + prefix/start string
  // inputs; width is inferred from the start input's digit count.
  const [applyTag, setApplyTag] = useState(false);
  const [tagPrefix, setTagPrefix] = useState<string>('');
  const [tagStart, setTagStart] = useState<string>('001');

  const [year, setYear] = useState<string>('');
  const [brand, setBrand] = useState<string>('');
  const [condition, setCondition] = useState<ConditionPick>('raw');
  const [rawGrade, setRawGrade] = useState<string>('');
  const [gradingCompany, setGradingCompany] = useState<string>('');
  const [grade, setGrade] = useState<string>('');
  const [asking, setAsking] = useState<string>('');
  const [cost, setCost] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [shipping, setShipping] = useState<ShippingOption[]>([]);

  const [step, setStep] = useState<'form' | 'review'>('form');
  const [error, setError] = useState<string>('');

  // Parse the Tag # auto-number config. Width comes from the start
  // input's literal character count so the user controls zero-padding
  // by typing leading zeros (e.g. '001' → 3-wide, '1' → no pad).
  function parseTagConfig(): { prefix: string; start: number; width: number } | null {
    if (!applyTag) return null;
    const trimmed = tagStart.trim();
    const n = Number(trimmed);
    if (!trimmed || Number.isNaN(n) || n < 0) return null;
    return { prefix: tagPrefix, start: n, width: trimmed.length };
  }

  // Build the patch from the toggled fields. Returned object is passed up
  // to the page's applyBulkEdit() which does the actual Supabase write.
  function buildPatch(): { patch: Partial<Listing>; summary: { label: string; value: string }[] } {
    const patch: Partial<Listing> = {};
    const summary: { label: string; value: string }[] = [];
    if (applyYear) {
      const n = year.trim() ? Number(year) : null;
      patch.year = n;
      summary.push({ label: 'Year', value: n === null ? '— (cleared)' : String(n) });
    }
    if (applyBrand) {
      const v = brand.trim() || null;
      patch.brand = v;
      summary.push({ label: 'Brand', value: v || '— (cleared)' });
    }
    if (applyCondition) {
      if (condition === 'raw') {
        patch.condition_type = 'raw';
        patch.raw_grade = rawGrade || null;
        patch.grading_company = null;
        patch.grade = null;
        summary.push({ label: 'Condition', value: rawGrade ? `Raw · ${rawGrade}` : 'Raw' });
      } else if (condition === 'graded') {
        patch.condition_type = 'graded';
        patch.grading_company = gradingCompany || null;
        patch.grade = grade || null;
        patch.raw_grade = null;
        summary.push({ label: 'Condition', value: `Graded${gradingCompany ? ' · ' + gradingCompany : ''}${grade ? ' ' + grade : ''}` });
      }
    }
    if (applyAsking) {
      const n = asking.trim() ? Number(asking) : null;
      patch.asking_price = n;
      summary.push({ label: 'Asking $', value: n === null ? '— (cleared)' : '$' + n.toFixed(2) });
    }
    if (applyCost) {
      const n = cost.trim() ? Number(cost) : null;
      patch.cost = n;
      summary.push({ label: 'Cost $', value: n === null ? '— (cleared)' : '$' + n.toFixed(2) });
    }
    if (applyDescription) {
      patch.description = description.trim() || null;
      summary.push({ label: 'Description', value: description.trim() ? `"${description.trim().slice(0, 60)}${description.trim().length > 60 ? '…' : ''}"` : '— (cleared)' });
    }
    if (applyShipping) {
      const cleaned = shipping
        .map(s => ({ ...s, label: s.label.trim(), cost: Number(s.cost) || 0 }))
        .filter(s => s.label && s.cost >= 0);
      patch.shipping_options = cleaned;
      summary.push({ label: 'Shipping', value: cleaned.length === 0 ? '— (cleared)' : cleaned.map(s => `${s.label} $${s.cost.toFixed(2)}`).join(', ') });
    }
    const tagCfg = parseTagConfig();
    if (tagCfg) {
      const first = `${tagCfg.prefix}${String(tagCfg.start).padStart(tagCfg.width, '0')}`;
      const last = `${tagCfg.prefix}${String(tagCfg.start + count - 1).padStart(tagCfg.width, '0')}`;
      summary.push({ label: `Tag # (auto)`, value: count === 1 ? first : `${first} → ${last} (${count} tags)` });
    }
    return { patch, summary };
  }

  function handleReview() {
    setError('');
    const anyChecked = applyYear || applyBrand || applyCondition || applyAsking || applyCost || applyDescription || applyShipping || applyTag;
    if (!anyChecked) { setError('Check at least one field to apply.'); return; }
    if (applyCondition && condition === 'raw' && !rawGrade) { setError('Pick a raw grade or uncheck Condition.'); return; }
    if (applyCondition && condition === 'graded' && (!gradingCompany || !grade)) { setError('Pick grading company and grade, or uncheck Condition.'); return; }
    if (applyAsking && asking.trim() && Number.isNaN(Number(asking))) { setError('Asking $ must be a number.'); return; }
    if (applyCost && cost.trim() && Number.isNaN(Number(cost))) { setError('Cost $ must be a number.'); return; }
    if (applyYear && year.trim() && Number.isNaN(Number(year))) { setError('Year must be a number.'); return; }
    if (applyTag && !parseTagConfig()) { setError('Starting number must be a non-negative integer.'); return; }
    setStep('review');
  }

  async function handleApply() {
    const { patch } = buildPatch();
    await onApply(patch, parseTagConfig() || undefined);
  }

  const fieldStyle: React.CSSProperties = {
    border: '1.5px solid var(--plum)', borderRadius: 6, padding: '6px 10px',
    fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--plum)',
    background: 'var(--cream)', width: '100%', boxSizing: 'border-box',
  };

  const { summary } = buildPatch();

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(42,20,52,0.55)', zIndex: 100,
      display: 'grid', placeItems: 'center', padding: 20,
    }} onClick={onCancel}>
      <div onClick={e => e.stopPropagation()}
        className="panel-bordered"
        style={{ width: '100%', maxWidth: 640, maxHeight: '92vh', overflowY: 'auto', background: 'var(--cream)', padding: '20px 24px' }}>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 12 }}>
          <div>
            <div className="display" style={{ fontSize: 22, color: 'var(--plum)' }}>
              {step === 'form' ? '🛠 Bulk Edit' : '✓ Confirm Bulk Edit'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-mute)', marginTop: 2 }}>
              {step === 'form'
                ? `Check the fields you want to change on ${count} listing${count === 1 ? '' : 's'}. Unchecked fields stay as they are.`
                : `Apply ${summary.length} change${summary.length === 1 ? '' : 's'} to ${count} listing${count === 1 ? '' : 's'}?`}
            </div>
          </div>
          <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm">Close</button>
        </div>

        {step === 'form' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <BulkRow active={applyYear} onToggle={() => setApplyYear(v => !v)} label="Year">
              <input type="number" value={year} onChange={e => setYear(e.target.value)}
                placeholder="e.g. 1968" style={{ ...fieldStyle, width: 120 }} disabled={!applyYear} />
            </BulkRow>

            <BulkRow active={applyBrand} onToggle={() => setApplyBrand(v => !v)} label="Brand">
              <input type="text" value={brand} onChange={e => setBrand(e.target.value)}
                placeholder="e.g. Topps" style={{ ...fieldStyle, maxWidth: 240 }} disabled={!applyBrand} />
            </BulkRow>

            <BulkRow active={applyCondition} onToggle={() => setApplyCondition(v => !v)} label="Condition">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {(['raw', 'graded'] as const).map(t => (
                  <button key={t} type="button" disabled={!applyCondition}
                    onClick={() => setCondition(t)}
                    className={`btn btn-sm ${condition === t ? 'btn-primary' : 'btn-ghost'}`}>
                    {t === 'raw' ? 'Raw' : 'Graded'}
                  </button>
                ))}
              </div>
              {applyCondition && condition === 'raw' && (
                <div style={{ marginTop: 8 }}>
                  <label className="input-label">Raw Grade *</label>
                  <select value={rawGrade} onChange={e => setRawGrade(e.target.value)}
                    style={{ ...fieldStyle, maxWidth: 200 }}>
                    <option value="">— pick —</option>
                    {RAW_GRADES.map(g => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
              )}
              {applyCondition && condition === 'graded' && (
                <div style={{ display: 'flex', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                  <div>
                    <label className="input-label">Grading Co. *</label>
                    <select value={gradingCompany} onChange={e => setGradingCompany(e.target.value)}
                      style={{ ...fieldStyle, width: 110 }}>
                      <option value="">— pick —</option>
                      {COMPANIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="input-label">Grade *</label>
                    <select value={grade} onChange={e => setGrade(e.target.value)}
                      style={{ ...fieldStyle, width: 110 }}>
                      <option value="">— pick —</option>
                      {NUMERIC_GRADES.map(g => <option key={g} value={g}>{g}{GRADE_LABELS[g] ? ` (${GRADE_LABELS[g]})` : ''}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </BulkRow>

            <BulkRow active={applyAsking} onToggle={() => setApplyAsking(v => !v)} label="Asking $">
              <input type="number" step="0.01" value={asking} onChange={e => setAsking(e.target.value)}
                placeholder="0.00" style={{ ...fieldStyle, width: 120 }} disabled={!applyAsking} />
            </BulkRow>

            <BulkRow active={applyCost} onToggle={() => setApplyCost(v => !v)} label="Cost $ (private)">
              <input type="number" step="0.01" value={cost} onChange={e => setCost(e.target.value)}
                placeholder="0.00" style={{ ...fieldStyle, width: 120 }} disabled={!applyCost} />
            </BulkRow>

            <BulkRow active={applyDescription} onToggle={() => setApplyDescription(v => !v)} label="Description">
              <textarea value={description} onChange={e => setDescription(e.target.value)}
                rows={3} placeholder="Additional details — centering, surface, any flaws, sale terms…"
                style={{ ...fieldStyle, resize: 'vertical' }} disabled={!applyDescription} />
            </BulkRow>

            <BulkRow active={applyShipping} onToggle={() => setApplyShipping(v => !v)} label="Shipping options (replaces all)">
              {applyShipping ? (
                <ShippingOptionsEditor options={shipping} onChange={setShipping} />
              ) : (
                <div style={{ fontSize: 12, color: 'var(--ink-mute)', fontStyle: 'italic', padding: '4px 0' }}>
                  Check to replace shipping options on all selected listings.
                </div>
              )}
            </BulkRow>

            <BulkRow active={applyTag} onToggle={() => setApplyTag(v => !v)} label="Tag # — auto-number (each card gets a unique tag)">
              {applyTag ? (
                <div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <div>
                      <label className="input-label">Prefix</label>
                      <input type="text" value={tagPrefix} onChange={e => setTagPrefix(e.target.value)}
                        placeholder="A-" maxLength={20}
                        style={{ ...fieldStyle, width: 110 }} />
                    </div>
                    <div>
                      <label className="input-label">Starting #</label>
                      <input type="text" value={tagStart} onChange={e => setTagStart(e.target.value.replace(/[^0-9]/g, ''))}
                        placeholder="001" maxLength={8}
                        style={{ ...fieldStyle, width: 110 }} />
                    </div>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', marginTop: 6 }}>
                    {(() => {
                      const cfg = parseTagConfig();
                      if (!cfg) return 'Enter a starting number above.';
                      const first = `${cfg.prefix}${String(cfg.start).padStart(cfg.width, '0')}`;
                      const last = `${cfg.prefix}${String(cfg.start + count - 1).padStart(cfg.width, '0')}`;
                      return count === 1 ? `Preview: ${first}` : `Preview: ${first} → ${last} (${count} tags). Width keeps leading zeros — type "001" for 3-digit, "1" for none.`;
                    })()}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--ink-mute)', fontStyle: 'italic', padding: '4px 0' }}>
                  Check to auto-number selected listings. Each card gets a unique sequential tag (current visible order).
                </div>
              )}
            </BulkRow>

            {error && (
              <div style={{
                marginTop: 8, background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)',
                borderRadius: 8, padding: '8px 12px', fontSize: 13, color: 'var(--rust)', fontWeight: 600,
              }}>{error}</div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
              <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm">Cancel</button>
              <button type="button" onClick={handleReview} className="btn btn-primary btn-sm">
                Review changes →
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div className="panel-bordered" style={{ padding: '14px 18px', background: 'var(--paper)', marginBottom: 14 }}>
              <div className="eyebrow" style={{ fontSize: 10, color: 'var(--orange)', marginBottom: 8 }}>
                Will apply to {count} listing{count === 1 ? '' : 's'}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, color: 'var(--plum)', lineHeight: 1.7 }}>
                {summary.map((s, i) => (
                  <li key={i}><strong>{s.label}</strong> → {s.value}</li>
                ))}
              </ul>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setStep('form')} disabled={working} className="btn btn-ghost btn-sm">
                ← Back
              </button>
              <button type="button" onClick={handleApply} disabled={working} className="btn btn-primary btn-sm">
                {working ? 'Applying…' : `✓ Apply ${summary.length} change${summary.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BulkRow({ active, onToggle, label, children }: {
  active: boolean; onToggle: () => void; label: string; children: React.ReactNode;
}) {
  return (
    <label style={{
      display: 'grid', gridTemplateColumns: '24px 1fr', gap: 10,
      padding: '10px 12px', borderRadius: 8,
      border: active ? '1.5px solid var(--plum)' : '1.5px solid var(--rule)',
      background: active ? 'var(--paper)' : 'transparent',
      cursor: 'pointer',
    }}>
      <input type="checkbox" checked={active} onChange={onToggle}
        style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--plum)', cursor: 'pointer' }} />
      <div>
        <div className="eyebrow" style={{ fontSize: 10, color: active ? 'var(--orange)' : 'var(--ink-mute)', marginBottom: 6, fontWeight: 700 }}>
          {label}
        </div>
        <div onClick={e => e.stopPropagation()}>
          {children}
        </div>
      </div>
    </label>
  );
}

function ListingEditor({
  draft, onChange, onCancel, onSave, saving, error, onUploadPhoto, onDeletePhoto, onReplacePhoto, onResearchPrice,
}: {
  draft: Partial<Listing>;
  onChange: (next: Partial<Listing>) => void;
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
  error: string;
  onUploadPhoto: (file: File) => Promise<void>;
  onDeletePhoto: (idx: number) => Promise<void>;
  onReplacePhoto: (idx: number, blob: Blob) => Promise<void>;
  onResearchPrice: () => void;
}) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [editingPhotoIdx, setEditingPhotoIdx] = useState<number | null>(null);
  const [lbStart, setLbStart] = useState<number | null>(null);
  const photos = draft.photos || [];
  const canUpload = !!draft.id && photos.length < MAX_PHOTOS;
   async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    await onUploadPhoto(file);
    setUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }  const fieldStyle: React.CSSProperties = {
    border: '2px solid var(--plum)', borderRadius: 8, padding: '8px 12px',
    fontFamily: 'var(--font-body)', fontSize: 13.5, color: 'var(--plum)',
    background: 'var(--cream)', width: '100%', boxSizing: 'border-box', outline: 'none',
  };
  const labelStyle: React.CSSProperties = { fontSize: 9.5, color: 'var(--orange)', marginBottom: 4 };

  function set<K extends keyof Listing>(key: K, value: Listing[K] | null) {
    onChange({ ...draft, [key]: value });
  }

  return (
    <div
      onClick={onCancel}
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '40px 20px', overflowY: 'auto',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="panel-bordered"
        style={{ width: '100%', maxWidth: 760, padding: 28, background: 'var(--cream)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
          <div className="display" style={{ fontSize: 24, color: 'var(--plum)', flex: 1 }}>
            {draft.id ? 'Edit Listing' : 'New Listing'}
          </div>
          <button type="button" onClick={onCancel} className="btn btn-outline btn-sm">✕ Close</button>
        </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr 130px', gap: 12 }}>
            <div>
              <div className="eyebrow" style={labelStyle}>Year *</div>
              <input type="number" value={draft.year ?? ''} onChange={e => set('year', e.target.value ? Number(e.target.value) : null)}
                placeholder="1953" style={fieldStyle} />
            </div>
            <div>
              <div className="eyebrow" style={labelStyle}>Brand *</div>
              <input value={draft.brand || ''} onChange={e => set('brand', e.target.value)}
                placeholder="Topps" style={fieldStyle} />
            </div>
            <div>
              <div className="eyebrow" style={labelStyle}>Card # *</div>
              <input value={draft.card_number || ''} onChange={e => set('card_number', e.target.value)}
                placeholder="82" style={fieldStyle} />
            </div>
          </div>

          <div>
            <div className="eyebrow" style={labelStyle}>Player *</div>
            <input value={draft.player || ''} onChange={e => set('player', e.target.value)}
              placeholder="Mickey Mantle" style={fieldStyle} />
            <div className="mono" style={{ fontSize: 10, color: 'var(--ink-mute)', fontWeight: 600, marginTop: 4 }}>
              Title preview: <span style={{ color: 'var(--plum)' }}>{buildTitle(draft) || '—'}</span>
            </div>
          </div>

          <div>
            <div className="eyebrow" style={labelStyle}>Tag # <span style={{ fontWeight: 600, color: 'var(--ink-mute)' }}>(optional, private)</span></div>
            <input value={draft.tag_number || ''} onChange={e => set('tag_number', e.target.value)}
              placeholder="e.g. A001 — your own inventory tag" style={fieldStyle} />
            <div className="mono" style={{ fontSize: 10, color: 'var(--ink-mute)', fontWeight: 600, marginTop: 4 }}>
              Internal only. Helps you find the physical card when it sells. Never shown to buyers.
            </div>
          </div>

          <div>            <div className="eyebrow" style={labelStyle}>Condition Type *</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['raw', 'graded'] as const).map(t => (
                <button
                  key={t}
                  type="button"
                  onClick={() => set('condition_type', t)}
                  className={`btn btn-sm ${draft.condition_type === t ? 'btn-primary' : 'btn-ghost'}`}
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  {t === 'raw' ? 'Raw' : 'Graded'}
                </button>
              ))}
            </div>
          </div>

          {draft.condition_type === 'raw' ? (
            <div>
              <div className="eyebrow" style={labelStyle}>Raw Grade *</div>
              <select value={draft.raw_grade || ''} onChange={e => set('raw_grade', e.target.value)} style={fieldStyle}>
                <option value="">— Select —</option>
                {RAW_GRADES.map(g => <option key={g} value={g}>{g}</option>)}
              </select>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <div className="eyebrow" style={labelStyle}>Grading Company *</div>
                <select value={draft.grading_company || ''} onChange={e => set('grading_company', e.target.value)} style={fieldStyle}>
                  <option value="">— Select —</option>
                  {COMPANIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <div className="eyebrow" style={labelStyle}>Grade *</div>
                <select value={draft.grade || ''} onChange={e => set('grade', e.target.value)} style={fieldStyle}>
                  <option value="">— Select —</option>
                  {NUMERIC_GRADES.map(g => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <div className="eyebrow" style={{ ...labelStyle, marginBottom: 0 }}>Asking Price ($)</div>
                <button type="button" onClick={onResearchPrice}
                  style={{ background: 'transparent', border: 0, color: 'var(--teal)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
                  📈 Research Prices
                </button>
              </div>
              <input type="number" step="0.01" value={draft.asking_price ?? ''} onChange={e => set('asking_price', e.target.value ? Number(e.target.value) : null)}
                placeholder="0.00" style={fieldStyle} />
            </div>
            <div>
              <div className="eyebrow" style={labelStyle}>Cost ($) — private</div>
              <input type="number" step="0.01" value={draft.cost ?? ''} onChange={e => set('cost', e.target.value ? Number(e.target.value) : null)}
                placeholder="0.00" style={fieldStyle} />
                                   </div>
          </div>

          <div>
            <div className="eyebrow" style={labelStyle}>Description (optional)</div>
            <textarea value={draft.description || ''} onChange={e => set('description', e.target.value)}
              rows={3} placeholder="Additional details — centering, surface, any flaws, sale terms…"
              style={{ ...fieldStyle, resize: 'vertical' }} />
          </div>
          <div>
            <div className="eyebrow" style={labelStyle}>Facebook post link (optional)</div>
            <input type="url" value={draft.fb_post_url || ''} onChange={e => set('fb_post_url', e.target.value)}
              placeholder="https://www.facebook.com/groups/…/posts/…" style={fieldStyle} />
            <div className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', marginTop: 4 }}>
              Shown as a &ldquo;View &amp; bid on Facebook&rdquo; button on this listing&apos;s public page.
            </div>
          </div>
          <div>
            <div className="eyebrow" style={labelStyle}>Shipping Options</div>
            <ShippingOptionsEditor
              options={draft.shipping_options || []}
              onChange={(opts) => set('shipping_options', opts as Listing['shipping_options'])}
            />
          </div>
                    <div>
            <div className="eyebrow" style={labelStyle}>Photos ({photos.length} / {MAX_PHOTOS})</div>
            {!draft.id ? (
              <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 600, fontStyle: 'italic' }}>
                Save the listing first, then re-open to add photos.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {photos.map((url, i) => (
                  <div key={url + i} style={{ position: 'relative' }}>
                    <img loading="lazy" decoding="async" src={url} alt={`Photo ${i + 1}`} onClick={() => setLbStart(i)}
                      style={{ width: 80, height: 80, objectFit: 'cover', borderRadius: 8, border: '2px solid var(--plum)', cursor: 'pointer' }} />
                    <button type="button" onClick={() => setEditingPhotoIdx(i)}
                      title="Rotate or crop"
                      style={{
                        position: 'absolute', bottom: -6, right: -6,
                        width: 22, height: 22, borderRadius: '50%',
                        background: 'var(--plum)', color: 'var(--mustard)',
                        border: '2px solid var(--cream)', cursor: 'pointer',
                        fontSize: 11, fontWeight: 700, lineHeight: 1, padding: 0,
                      }}>✎</button>
                    <button type="button" onClick={() => onDeletePhoto(i)}
                      style={{
                        position: 'absolute', top: -6, right: -6,
                        width: 22, height: 22, borderRadius: '50%',
                        background: 'var(--rust)', color: 'var(--cream)',
                        border: '2px solid var(--cream)', cursor: 'pointer',
                        fontSize: 11, fontWeight: 700, lineHeight: 1, padding: 0,
                      }}>×</button>
                  </div>
                ))}
                {canUpload && (
                  <>
                    <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading}
                      style={{
                        width: 80, height: 80, borderRadius: 8,
                        border: '2px dashed var(--plum)', background: 'var(--paper)',
                        color: 'var(--plum)', cursor: 'pointer', fontSize: 24, fontWeight: 700,
                      }}>
                      {uploading ? '…' : '+'}
                    </button>
                    <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFile} style={{ display: 'none' }} />
                  </>
                )}
              </div>
            )}
          </div>

          {error && (
            <div style={{
              background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)',
              borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--rust)', fontWeight: 600,
            }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button type="button" onClick={onSave} disabled={saving} className="btn btn-primary"
              style={{ flex: 1, justifyContent: 'center' }}>
              {saving ? 'Saving…' : draft.id ? 'Save Changes' : 'Create Listing'}
                        </button>
            <button type="button" onClick={onCancel} className="btn btn-outline">Cancel</button>
          </div>
        </div>
      </div>
      {lbStart !== null && photos.length > 0 && (
                <PhotoLightbox urls={photos} startIdx={lbStart} onClose={() => setLbStart(null)} />
      )}
      {editingPhotoIdx !== null && photos[editingPhotoIdx] && (
        <PhotoEditor
          url={photos[editingPhotoIdx]}
          onSave={async (blob) => { await onReplacePhoto(editingPhotoIdx, blob); }}
          onClose={() => setEditingPhotoIdx(null)}
        />
      )}
    </div>
  );
}

const REQUIRED_HEADERS = ['Year', 'Brand', 'Card #', 'Player', 'Condition Type', 'Asking Price'];
const ALL_HEADERS = [...REQUIRED_HEADERS, 'Raw Grade', 'Grading Company', 'Grade', 'Cost', 'Tag #'];

type ParsedRow = {
  rowIndex: number;
  data?: Partial<Listing>;
  error?: string;
};

function normalizeNumeric(s: string): string {
  const n = Number(s.trim());
  if (Number.isNaN(n)) return '';
  return NUMERIC_GRADES.includes(n.toString()) ? n.toString() : '';
}

function ImportListingsModal({
  userId, onClose, onComplete,
}: {
  userId: string;
  onClose: () => void;
  onComplete: (newListings: Listing[]) => void;
}) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [parsing, setParsing] = useState(false);
  const [parsed, setParsed] = useState<ParsedRow[] | null>(null);
  const [headerError, setHeaderError] = useState('');
  const [importing, setImporting] = useState(false);
  function downloadTemplate() {
    const lines = [
      'Enter cards in this format - delete this row before submitting',
      'Year,Brand,Card #,Player,Condition Type,Asking Price,Raw Grade,Grading Company,Grade,Cost,Tag #',
      '1954,Topps,1,TED WILLIAMS,Graded,850,,PSA,5,600,A-001',
      '1955,Topps,3,MONTE IRVIN,Graded,100,,SGC,5,50,A-002',
      '1956,Topps,10,JACKIE ROBINSON,Graded,750,,PSA,4.5,600,',
      '1970,Topps,128,HANK AARON,Raw,2500,VG,,,2000,',
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sports-collective-listings-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsing(true);
    setHeaderError('');
    setParsed(null);
    Papa.parse(file, {
      header: true, skipEmptyLines: true, transformHeader: (h) => h.trim(),
      complete: (result) => {
        setParsing(false);
        const fields = result.meta.fields || [];
        const missing = REQUIRED_HEADERS.filter(h => !fields.includes(h));
        if (missing.length > 0) {
          setHeaderError(`CSV is missing required columns: ${missing.join(', ')}`);
          return;
        }
        const rows: ParsedRow[] = (result.data as Record<string, string>[]).map((r, i) => {
          const rowIndex = i + 2;
          const yearStr = String(r['Year'] || '').trim();
          const brand = String(r['Brand'] || '').trim();
          const cardNum = String(r['Card #'] || '').trim();
          const player = String(r['Player'] || '').trim();
          const condTypeRaw = String(r['Condition Type'] || '').trim().toLowerCase();
          const askingStr = String(r['Asking Price'] || '').replace(/[^0-9.]/g, '');
          const costStr = String(r['Cost'] || '').replace(/[^0-9.]/g, '');
          const rawGrade = String(r['Raw Grade'] || '').trim();
          const gradingCo = String(r['Grading Company'] || '').trim().toUpperCase();
          const numGrade = String(r['Grade'] || '').trim();
          const tagNum = String(r['Tag #'] || '').trim();

          if (!yearStr || !brand || !cardNum || !player) return { rowIndex, error: 'Missing required field (Year, Brand, Card #, or Player).' };
          const year = Number(yearStr);
          if (Number.isNaN(year)) return { rowIndex, error: `Year is not a number: "${yearStr}".` };

          let condition_type: ConditionType;
          if (condTypeRaw === 'raw') condition_type = 'raw';
          else if (condTypeRaw === 'graded') condition_type = 'graded';
          else return { rowIndex, error: `Condition Type must be "Raw" or "Graded" (got "${r['Condition Type']}").` };

          if (!askingStr) return { rowIndex, error: 'Asking Price is required.' };
          const asking = Number(askingStr);
          if (Number.isNaN(asking) || asking < 0) return { rowIndex, error: `Asking Price invalid: "${r['Asking Price']}".` };

          let cost: number | null = null;
          if (costStr) { const c = Number(costStr); if (!Number.isNaN(c) && c >= 0) cost = c; }

          let chosenRaw = '';
          let chosenCo = '';
          let chosenGrade = '';
          if (condition_type === 'raw') {
            chosenRaw = RAW_GRADES.includes(rawGrade) ? rawGrade : '';
            if (!chosenRaw) return { rowIndex, error: `Raw Grade required for Raw cards. Allowed: ${RAW_GRADES.join(', ')}.` };
          } else {
            chosenCo = COMPANIES.includes(gradingCo) ? gradingCo : '';
            chosenGrade = normalizeNumeric(numGrade);
            if (!chosenCo) return { rowIndex, error: `Grading Company required for Graded cards. Allowed: ${COMPANIES.join(', ')}.` };
            if (!chosenGrade) return { rowIndex, error: `Grade required (1–10, half-points OK) for Graded cards.` };
          }

          const data: Partial<Listing> = {
            user_id: userId,
            year,
            brand,
            card_number: cardNum,
            player,
            condition_type,
            raw_grade: chosenRaw || null,
            grading_company: chosenCo || null,
            grade: chosenGrade || null,
            asking_price: asking,
            cost,
            tag_number: tagNum || null,
            photos: [],
            status: 'draft',
            description: null,
          };
          data.title = buildTitle(data);
          return { rowIndex, data };
        });
        setParsed(rows);
      },
      error: () => {
        setParsing(false);
        setHeaderError('Could not parse CSV file.');
      },
    });
  }

  async function handleImport() {
    if (!parsed) return;
    const valid = parsed.filter(r => r.data).map(r => r.data!);
    if (valid.length === 0) return;
    setImporting(true);
    const supabase = createClient();
    const { data, error } = await supabase.from('listings').insert(valid).select();
    setImporting(false);
    if (error) { alert('Import failed: ' + error.message); return; }
    onComplete((data || []) as Listing[]);
  }

  const validCount = parsed?.filter(r => r.data).length || 0;
  const invalidCount = parsed?.filter(r => r.error).length || 0;

  return (
    <div onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '40px 20px', overflowY: 'auto',
      }}>
      <div onClick={(e) => e.stopPropagation()} className="panel-bordered"
        style={{ width: '100%', maxWidth: 760, padding: 28, background: 'var(--cream)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <div className="display" style={{ fontSize: 24, color: 'var(--plum)', flex: 1 }}>Bulk Upload Listings</div>
          <button type="button" onClick={onClose} className="btn btn-outline btn-sm">✕ Close</button>
        </div>

        <div style={{ marginBottom: 18, fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.6 }}>
          Upload a CSV with these columns: <strong>{ALL_HEADERS.join(', ')}</strong>.<br/>
          Required: <strong>{REQUIRED_HEADERS.join(', ')}</strong> (and Raw Grade if Raw, Grading Company + Grade if Graded).
          All imported rows land as <strong>drafts</strong> for review.
        </div>

                <div style={{ marginBottom: 18, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={parsing}
            className="btn btn-primary btn-sm">
            {parsing ? 'Parsing…' : 'Choose CSV file…'}
          </button>
          <button type="button" onClick={downloadTemplate} className="btn btn-ghost btn-sm">
            ⬇ Download Template
          </button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={handleFile} style={{ display: 'none' }} />
        </div>

        {headerError && (
          <div style={{
            background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)',
            borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--rust)', fontWeight: 600, marginBottom: 16,
          }}>
            {headerError}
          </div>
        )}

        {parsed && (
          <>
            <div style={{ display: 'flex', gap: 14, marginBottom: 14, fontSize: 13 }}>
              <span style={{ color: 'var(--teal)', fontWeight: 700 }}>✓ {validCount} valid</span>
              {invalidCount > 0 && <span style={{ color: 'var(--rust)', fontWeight: 700 }}>✕ {invalidCount} invalid</span>}
            </div>

            <div style={{ maxHeight: 320, overflowY: 'auto', border: '1.5px solid var(--plum)', borderRadius: 8, marginBottom: 16 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead style={{ position: 'sticky', top: 0, background: 'var(--plum)', color: 'var(--mustard)' }}>
                  <tr>
                    <th style={{ padding: '8px 10px', textAlign: 'left' }}>Row</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left' }}>Title / Error</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Asking</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.map((r, i) => (
                    <tr key={i} style={{ borderTop: '1px solid var(--cream-warm)', background: r.error ? 'rgba(197,74,44,0.08)' : (i % 2 ? 'var(--paper)' : 'var(--cream)') }}>
                      <td className="mono" style={{ padding: '6px 10px', color: 'var(--ink-mute)' }}>{r.rowIndex}</td>
                      <td style={{ padding: '6px 10px' }}>
                        {r.data ? (
                          <span style={{ color: 'var(--plum)' }}>{r.data.title}</span>
                        ) : (
                          <span style={{ color: 'var(--rust)' }}>{r.error}</span>
                        )}
                      </td>
                      <td className="mono" style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--ink-soft)' }}>
                        {r.data ? fmtMoney(r.data.asking_price ?? null) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={handleImport} disabled={importing || validCount === 0}
                className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}>
                {importing ? 'Importing…' : `Import ${validCount} ${validCount === 1 ? 'Listing' : 'Listings'} as Drafts`}
              </button>
              <button type="button" onClick={onClose} className="btn btn-outline">Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function DefaultShippingModal({
  userId, initial, onClose, onSaved,
}: {
  userId: string;
  initial: ShippingOption[];
  onClose: () => void;
  onSaved: (opts: ShippingOption[]) => void;
}) {
  const [opts, setOpts] = useState<ShippingOption[]>(initial);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [applyResult, setApplyResult] = useState<string | null>(null);

  function cleanedOpts() {
    return opts.filter(o => o.label.trim() && (o.cost === 0 || o.cost > 0));
  }

  async function save() {
    setError('');
    setApplyResult(null);
    setSaving(true);
    const supabase = createClient();
    const cleaned = cleanedOpts();
    const { error: err } = await supabase
      .from('user_profiles')
      .update({ default_shipping_options: cleaned })
      .eq('user_id', userId);
    setSaving(false);
    if (err) { setError(err.message); return; }
    onSaved(cleaned);
  }

  // Backfill: write the current options onto every listing the user owns.
  // Saves defaults first so the profile + listings stay consistent. Useful
  // when the seller wants every existing listing to share a single shipping
  // option (e.g. so the marketplace cart can intersect them across cards).
  async function applyToAll() {
    setError('');
    setApplyResult(null);
    const cleaned = cleanedOpts();
    if (cleaned.length === 0) {
      setError('Add at least one shipping option before applying to listings.');
      return;
    }
    if (!confirm(`Overwrite shipping options on ALL of your listings with these ${cleaned.length} option${cleaned.length === 1 ? '' : 's'}? This affects active and sold listings and cannot be undone.`)) {
      return;
    }
    setApplying(true);
    const supabase = createClient();

    const { error: profileErr } = await supabase
      .from('user_profiles')
      .update({ default_shipping_options: cleaned })
      .eq('user_id', userId);
    if (profileErr) { setApplying(false); setError(profileErr.message); return; }

    const { data: updated, error: updErr } = await supabase
      .from('listings')
      .update({ shipping_options: cleaned })
      .eq('user_id', userId)
      .select('id');

    setApplying(false);
    if (updErr) { setError(updErr.message); return; }
    setApplyResult(`Updated ${updated?.length ?? 0} listing${(updated?.length ?? 0) === 1 ? '' : 's'}.`);
    onSaved(cleaned);
  }

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 200,
      background: 'rgba(42,20,52,0.82)',
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
      padding: '40px 20px', overflowY: 'auto',
    }}>
      <div onClick={(e) => e.stopPropagation()} className="panel-bordered"
        style={{ width: '100%', maxWidth: 720, padding: 28, background: 'var(--cream)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <div className="display" style={{ fontSize: 22, color: 'var(--plum)', flex: 1 }}>Default Shipping Options</div>
          <button type="button" onClick={onClose} className="btn btn-outline btn-sm">✕ Close</button>
        </div>

        <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.5 }}>
          These will be pre-filled on every <strong>new</strong> listing you create. <strong>Base $</strong> is the cost to ship a single card; <strong>+ Each addl $</strong> is added per additional card when a buyer combines several into one cart; <strong>Max $</strong> caps the total shipping. Existing listings are not affected unless you use <strong>Apply to all my listings</strong> below.
        </p>

        <ShippingOptionsEditor options={opts} onChange={setOpts} />

        {error && (
          <div style={{
            background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)',
            borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--rust)', fontWeight: 600, marginTop: 14,
          }}>
            {error}
          </div>
        )}
        {applyResult && (
          <div style={{
            background: 'rgba(45,122,110,0.1)', border: '1.5px solid var(--teal)',
            borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--teal)', fontWeight: 600, marginTop: 14,
          }}>
            {applyResult}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
          <button type="button" onClick={save} disabled={saving || applying}
            className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}>
            {saving ? 'Saving…' : 'Save Defaults'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-outline">Cancel</button>
        </div>

        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1.5px dashed var(--rule)' }}>
          <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--ink-mute)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--orange)' }}>Backfill:</strong> overwrite shipping options on every listing you own with the options above. Useful when you want all your cards to share a common shipping rate so buyers can combine them in one cart.
          </p>
          <button type="button" onClick={applyToAll} disabled={saving || applying}
            className="btn btn-outline btn-sm" style={{ width: '100%', justifyContent: 'center' }}>
            {applying ? 'Applying…' : 'Apply to all my listings'}
          </button>
        </div>
      </div>
    </div>
  );
}

function NewListingPicker({
  onClose, onChooseBlank, onChooseInventory, onChooseBulk,
}: {
  onClose: () => void;
  onChooseBlank: () => void;
  onChooseInventory: () => void;
  onChooseBulk: () => void;
}) {
  return (
    <ChoicePicker
      title="New Listing"
      subtitle="How would you like to start?"
      onClose={onClose}
      choices={[
        {
          icon: '✏️',
          label: 'Blank listing',
          hint: 'Type in a single card from scratch.',
          onClick: onChooseBlank,
        },
        {
          icon: '📚',
          label: 'From my inventory',
          hint: 'Pick one or many cards from a set you already track.',
          onClick: onChooseInventory,
        },
        {
          icon: '📁',
          label: 'Bulk Load (CSV)',
          hint: 'Import a bunch of listings at once from a CSV file.',
          onClick: onChooseBulk,
        },
      ]}
    />
  );
}

type Choice = { icon: string; label: string; hint: string; onClick: () => void };

function ChoicePicker({
  title, subtitle, choices, onClose,
}: {
  title: string;
  subtitle?: string;
  choices: Choice[];
  onClose: () => void;
}) {
  return (
    <div onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '60px 20px', overflowY: 'auto',
      }}>
      <div onClick={(e) => e.stopPropagation()} className="panel-bordered"
        style={{ width: '100%', maxWidth: 540, padding: 28, background: 'var(--cream)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
          <div className="display" style={{ fontSize: 22, color: 'var(--plum)', flex: 1 }}>{title}</div>
          <button type="button" onClick={onClose} className="btn btn-outline btn-sm">✕ Close</button>
        </div>
        {subtitle && <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 20 }}>{subtitle}</p>}
        <div style={{ display: 'grid', gap: 12 }}>
          {choices.map(c => (
            <button key={c.label} type="button" onClick={c.onClick}
              className="panel-bordered"
              style={{
                padding: '18px 20px', textAlign: 'left', background: 'var(--paper)',
                cursor: 'pointer', border: '1.5px solid var(--rule)', borderRadius: 12,
              }}>
              <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 4 }}>
                {c.icon} {c.label}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>{c.hint}</div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

type InventorySet = {
  id?: string | null;
  slug: string;
  year: number | null;
  brand: string | null;
  title: string | null;
  rows: Record<string, any>[];
};

function stripMoney(v: any): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ''));
  if (Number.isNaN(n) || n === 0) return null;
  return n;
}

function InventoryListingWizard({
  userId, defaultShipping, onClose, onComplete,
}: {
  userId: string;
  defaultShipping: ShippingOption[];
  onClose: () => void;
  onComplete: (newListings: Listing[]) => void;
}) {
  const [researchIdx, setResearchIdx] = useState<number | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [sets, setSets] = useState<InventorySet[]>([]);
  const [setsLoading, setSetsLoading] = useState(true);
  const [setSearch, setSetSearch] = useState('');
  const [chosenSlug, setChosenSlug] = useState<string | null>(null);
  const [cardSearch, setCardSearch] = useState('');
  const [ownedOnly, setOwnedOnly] = useState(true);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [drafts, setDrafts] = useState<Partial<Listing>[]>([]);
  const initialShip = (defaultShipping && defaultShipping.length > 0) ? defaultShipping : DEFAULT_SHIPPING_OPTIONS;
  const [sharedShipping, setSharedShipping] = useState<ShippingOption[]>([...initialShip]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const supabase = createClient();
    async function load() {
      const { data } = await supabase
        .from('sets')
        .select('id, slug, year, brand, title, rows')
        .eq('user_id', userId)
        .order('year', { ascending: false });
      setSets((data || []) as InventorySet[]);
      setSetsLoading(false);
    }
    load();
  }, [userId]);

  const chosenSet = sets.find(s => s.slug === chosenSlug) || null;

  const filteredSets = useMemo(() => {
    const q = setSearch.toLowerCase().trim();
    if (!q) return sets;
    return sets.filter(s => {
      const hay = [s.title, s.brand, s.year ? String(s.year) : ''].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [sets, setSearch]);

  const candidateRows = useMemo(() => {
    if (!chosenSet) return [] as { row: Record<string, any>; origIndex: number }[];
    const rows = (chosenSet.rows || []).map((row, origIndex) => ({ row, origIndex }));
    const q = cardSearch.toLowerCase().trim();
    return rows.filter(({ row }) => {
      if (ownedOnly && String(row['Owned'] || '') !== 'Yes') return false;
      if (!q) return true;
      const hay = [row['Card #'], row['Player'], row['Description']].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [chosenSet, ownedOnly, cardSearch]);

  function togglePick(origIndex: number) {
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(origIndex)) next.delete(origIndex); else next.add(origIndex);
      return next;
    });
  }

  function selectAllVisible() {
    setPicked(prev => {
      const next = new Set(prev);
      candidateRows.forEach(c => next.add(c.origIndex));
      return next;
    });
  }
  function clearPicked() { setPicked(new Set()); }

  function buildDraftFromRow(row: Record<string, any>): Partial<Listing> {
    const isGraded = String(row['Graded'] || '').toLowerCase() === 'yes';
    const company = String(row['Grading Company'] || '').toUpperCase();
    const grade = String(row['Grade'] || '');
    const rawGrade = String(row['Raw Grade'] || '');
    const photos: string[] = [];
    if (row['Image 1']) photos.push(String(row['Image 1']));
    if (row['Image 2']) photos.push(String(row['Image 2']));
    const cost = stripMoney(row['Cost']);
    const value = stripMoney(row['Value']);
    const sale = stripMoney(row['Sale Price']);
    const target = stripMoney(row['Target Price']);
    const askingPrice = sale ?? value ?? target ?? null;
    const draft: Partial<Listing> = {
      user_id: userId,
      set_id: chosenSet?.id || null,
      source_set_slug: chosenSet?.slug || null,
      source_card_number: String(row['Card #'] || '') || null,
      title: '',
      description: '',
      year: chosenSet?.year || null,
      brand: chosenSet?.brand || '',
      card_number: String(row['Card #'] || ''),
      player: String(row['Player'] || row['Description'] || ''),
      condition_type: isGraded ? 'graded' : 'raw',
      raw_grade: !isGraded && RAW_GRADES.includes(rawGrade) ? rawGrade : null,
      grading_company: isGraded && COMPANIES.includes(company) ? company : null,
      grade: isGraded ? grade : null,
      asking_price: askingPrice,
      cost: cost,
      photos,
      shipping_options: [...sharedShipping],
      status: 'draft',
    };
    draft.title = buildTitle(draft);
    return draft;
  }

  function goToReview() {
    if (!chosenSet) return;
    const ds = Array.from(picked).map(i => buildDraftFromRow(chosenSet.rows[i]));
    setDrafts(ds);
    setStep(3);
  }

  function updateDraft(i: number, patch: Partial<Listing>) {
    setDrafts(prev => prev.map((d, idx) => {
      if (idx !== i) return d;
      const next = { ...d, ...patch };
      next.title = buildTitle(next);
      return next;
    }));
  }
  function removeDraft(i: number) {
    setDrafts(prev => prev.filter((_, idx) => idx !== i));
  }
  function applySharedShippingToAll() {
    setDrafts(prev => prev.map(d => ({ ...d, shipping_options: [...sharedShipping] })));
  }
  function updateSharedShip(i: number, patch: Partial<ShippingOption>) {
    setSharedShipping(prev => prev.map((s, idx) => idx === i ? { ...s, ...patch } : s));
  }
  function addSharedShip() {
    setSharedShipping(prev => [...prev, { label: '', cost: 0 }]);
  }
  function removeSharedShip(i: number) {
    setSharedShipping(prev => prev.filter((_, idx) => idx !== i));
  }

  async function saveAll() {
    setError('');
    if (drafts.length === 0) { setError('No cards selected.'); return; }
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i];
      if (!d.year) { setError(`Row ${i + 1}: Year is required.`); return; }
      if (!d.brand?.trim()) { setError(`Row ${i + 1}: Brand is required.`); return; }
      if (!d.card_number?.toString().trim()) { setError(`Row ${i + 1}: Card # is required.`); return; }
      if (!d.player?.trim()) { setError(`Row ${i + 1}: Player is required.`); return; }
      if (d.condition_type === 'graded' && (!d.grading_company || !d.grade)) {
        setError(`Row ${i + 1}: Graded cards need a grading company and grade.`); return;
      }
      if (d.condition_type === 'raw' && !d.raw_grade) {
        setError(`Row ${i + 1}: Raw cards need a raw grade.`); return;
      }
    }
    setSaving(true);
    const supabase = createClient();
    const payload = drafts.map(d => ({
      ...d,
      title: buildTitle(d),
      year: d.year ? Number(d.year) : null,
      asking_price: d.asking_price !== null && d.asking_price !== undefined && String(d.asking_price) !== '' ? Number(d.asking_price) : null,
      cost: d.cost !== null && d.cost !== undefined && String(d.cost) !== '' ? Number(d.cost) : null,
    }));
    const { data, error: err } = await supabase.from('listings').insert(payload).select();
    setSaving(false);
    if (err) { setError(err.message); return; }
    onComplete((data || []) as Listing[]);
  }

  const SECTION_LABEL: React.CSSProperties = {
    fontSize: 11, letterSpacing: '0.16em', textTransform: 'uppercase',
    color: 'var(--orange)', fontWeight: 700, marginBottom: 8,
  };

  return (
    <div onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 200,
        background: 'rgba(42,20,52,0.82)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '40px 20px', overflowY: 'auto',
      }}>
      <div onClick={(e) => e.stopPropagation()} className="panel-bordered"
        style={{ width: '100%', maxWidth: 980, padding: 24, background: 'var(--cream)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <div className="display" style={{ fontSize: 22, color: 'var(--plum)', flex: 1 }}>
            New Listing — From Inventory
          </div>
          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)', fontWeight: 700 }}>
            Step {step} of 3
          </span>
          <button type="button" onClick={onClose} className="btn btn-outline btn-sm">✕ Close</button>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 18 }}>
          {[1, 2, 3].map(n => (
            <div key={n} style={{
              flex: 1, height: 4, borderRadius: 2,
              background: step >= n ? 'var(--orange)' : 'var(--rule)',
            }} />
          ))}
        </div>

        {step === 1 && (
          <div>
            <div style={SECTION_LABEL}>★ Choose a set ★</div>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '8px 12px', border: '1.5px solid var(--plum)',
              borderRadius: 100, background: 'var(--cream)', marginBottom: 12,
            }}>
              <span style={{ fontSize: 13, color: 'var(--plum)' }}>🔍</span>
              <input
                value={setSearch}
                onChange={(e) => setSetSearch(e.target.value)}
                placeholder="Search sets by year, brand, title…"
                autoFocus
                style={{
                  border: 'none', outline: 'none', background: 'transparent',
                  fontFamily: 'var(--font-body)', fontSize: 13, flex: 1, color: 'var(--plum)',
                }}
              />
            </div>
            {setsLoading ? (
              <div className="eyebrow" style={{ textAlign: 'center', padding: 30, color: 'var(--ink-mute)' }}>Loading sets…</div>
            ) : filteredSets.length === 0 ? (
              <div className="eyebrow" style={{ textAlign: 'center', padding: 30, color: 'var(--ink-mute)' }}>No sets found.</div>
            ) : (
              <div style={{ maxHeight: 420, overflowY: 'auto', display: 'grid', gap: 6 }}>
                {filteredSets.map(s => {
                  const ownedCount = computeSetCompletion(s.rows || []).ownedCount;
                  const isChosen = s.slug === chosenSlug;
                  return (
                    <button key={s.slug} type="button" onClick={() => setChosenSlug(s.slug)}
                      style={{
                        textAlign: 'left', padding: '12px 14px',
                        border: isChosen ? '2px solid var(--orange)' : '1.5px solid var(--rule)',
                        borderRadius: 10, background: isChosen ? 'rgba(184, 146, 58, 0.18)' : 'var(--paper)',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12,
                      }}>
                      <div style={{ flex: 1 }}>
                        <div className="display" style={{ fontSize: 15, color: 'var(--plum)' }}>
                          {s.title || `${s.year || ''} ${s.brand || ''}`.trim() || s.slug}
                        </div>
                        <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-mute)', marginTop: 2 }}>
                          {s.year || '—'} · {s.brand || '—'} · {(s.rows || []).length} rows · {ownedCount} owned
                        </div>
                      </div>
                      {isChosen && <span style={{ color: 'var(--orange)', fontSize: 18 }}>✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button type="button" onClick={onClose} className="btn btn-outline btn-sm">Cancel</button>
              <button type="button" disabled={!chosenSlug} onClick={() => setStep(2)} className="btn btn-primary btn-sm">
                Next: Pick cards →
              </button>
            </div>
          </div>
        )}

        {step === 2 && chosenSet && (
          <div>
            <div style={SECTION_LABEL}>★ Pick cards from {chosenSet.title || chosenSet.slug} ★</div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '8px 12px', border: '1.5px solid var(--plum)',
                borderRadius: 100, background: 'var(--cream)', flex: 1, minWidth: 220,
              }}>
                <span style={{ fontSize: 13, color: 'var(--plum)' }}>🔍</span>
                <input
                  value={cardSearch}
                  onChange={(e) => setCardSearch(e.target.value)}
                  placeholder="Search by card #, player…"
                  style={{
                    border: 'none', outline: 'none', background: 'transparent',
                    fontFamily: 'var(--font-body)', fontSize: 13, flex: 1, color: 'var(--plum)',
                  }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--plum)', fontWeight: 600 }}>
                <input type="checkbox" checked={ownedOnly} onChange={(e) => setOwnedOnly(e.target.checked)} />
                Owned only
              </label>
              <button type="button" onClick={selectAllVisible} className="btn btn-ghost btn-sm">Select all visible</button>
              <button type="button" onClick={clearPicked} className="btn btn-ghost btn-sm">Clear</button>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-mute)', fontWeight: 700 }}>
                {picked.size} selected · {candidateRows.length} shown
              </span>
            </div>

            <div style={{ maxHeight: 420, overflowY: 'auto', border: '1.5px solid var(--rule)', borderRadius: 10 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead style={{ position: 'sticky', top: 0, background: 'var(--plum)', color: 'var(--mustard)' }}>
                  <tr>
                    {['', 'Card #', 'Player', 'Condition', 'Cost', 'Value'].map(h => (
                      <th key={h} className="eyebrow" style={{
                        padding: '8px 12px', textAlign: 'left', fontSize: 10,
                        letterSpacing: '0.16em', fontWeight: 700,
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {candidateRows.length === 0 ? (
                    <tr><td colSpan={6} className="eyebrow" style={{ padding: 24, textAlign: 'center', color: 'var(--ink-mute)' }}>No matching cards.</td></tr>
                  ) : candidateRows.map(({ row, origIndex }, i) => {
                    const isGraded = String(row['Graded'] || '').toLowerCase() === 'yes';
                    const cond = isGraded
                      ? `${row['Grading Company'] || '?'} ${row['Grade'] || '?'}`
                      : (row['Raw Grade'] ? String(row['Raw Grade']) : '—');
                    const isPicked = picked.has(origIndex);
                    return (
                      <tr key={origIndex} onClick={() => togglePick(origIndex)} style={{
                        cursor: 'pointer',
                        borderTop: '1px solid var(--rule)',
                        background: isPicked ? 'rgba(184, 146, 58, 0.18)' : (i % 2 === 0 ? 'var(--cream)' : 'var(--paper)'),
                      }}>
                        <td style={{ padding: '8px 12px' }}>
                          <input type="checkbox" checked={isPicked} onChange={() => togglePick(origIndex)} onClick={(e) => e.stopPropagation()} />
                        </td>
                        <td className="mono" style={{ padding: '8px 12px', fontWeight: 700, color: 'var(--plum)' }}>
                          {row['Card #'] ? `#${row['Card #']}` : '—'}
                        </td>
                        <td className="display" style={{ padding: '8px 12px', color: 'var(--plum)' }}>
                          {row['Player'] || row['Description'] || '—'}
                        </td>
                        <td className="eyebrow" style={{ padding: '8px 12px', color: 'var(--orange)', fontSize: 10.5 }}>
                          {cond}
                        </td>
                        <td className="mono" style={{ padding: '8px 12px', color: 'var(--ink-soft)' }}>
                          {row['Cost'] ? String(row['Cost']) : '—'}
                        </td>
                        <td className="mono" style={{ padding: '8px 12px', color: 'var(--ink-soft)' }}>
                          {row['Value'] ? String(row['Value']) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 18 }}>
              <button type="button" onClick={() => setStep(1)} className="btn btn-outline btn-sm">← Back</button>
              <button type="button" disabled={picked.size === 0} onClick={goToReview} className="btn btn-primary btn-sm">
                Next: Review {picked.size} card{picked.size === 1 ? '' : 's'} →
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div>
            <div style={SECTION_LABEL}>★ Review & finalize ★</div>

            <div className="panel-bordered" style={{ padding: 14, background: 'var(--paper)', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div className="eyebrow" style={{ fontSize: 11, color: 'var(--orange)', fontWeight: 700, flex: 1 }}>
                  Shared shipping (applied to all)
                </div>
                <button type="button" onClick={addSharedShip} className="btn btn-ghost btn-sm">+ Add option</button>
                <button type="button" onClick={applySharedShippingToAll} className="btn btn-outline btn-sm">Apply to all rows</button>
              </div>
              {sharedShipping.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--ink-mute)' }}>No shipping options. Click + Add option.</div>
              ) : (
                <div style={{ display: 'grid', gap: 6 }}>
                  {sharedShipping.map((s, i) => (
                    <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        value={s.label}
                        onChange={(e) => updateSharedShip(i, { label: e.target.value })}
                        placeholder="Label (e.g. Bubble Mailer with Tracking)"
                        style={{
                          flex: 1, padding: '6px 10px', border: '1.5px solid var(--plum)',
                          borderRadius: 6, fontSize: 12.5, fontFamily: 'var(--font-body)', color: 'var(--plum)',
                          background: 'var(--cream)',
                        }}
                      />
                      <input
                        type="number" step="0.01" min="0"
                        value={s.cost}
                        onChange={(e) => updateSharedShip(i, { cost: Number(e.target.value) || 0 })}
                        placeholder="0.00"
                        style={{
                          width: 90, padding: '6px 10px', border: '1.5px solid var(--plum)',
                          borderRadius: 6, fontSize: 12.5, fontFamily: 'var(--font-mono)', color: 'var(--plum)',
                          background: 'var(--cream)',
                        }}
                      />
                      <button type="button" onClick={() => removeSharedShip(i)} className="btn btn-ghost btn-sm">✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {drafts.length === 0 ? (
              <div className="eyebrow" style={{ textAlign: 'center', padding: 30, color: 'var(--ink-mute)' }}>No cards left. Go back to pick some.</div>
            ) : (
              <div style={{ display: 'grid', gap: 10, maxHeight: 460, overflowY: 'auto' }}>
                {drafts.map((d, i) => (
                  <div key={i} className="panel-bordered" style={{ padding: 14, background: 'var(--paper)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      <div className="display" style={{ flex: 1, fontSize: 14, color: 'var(--plum)' }}>{d.title || '—'}</div>
                      <button type="button" onClick={() => removeDraft(i)} className="btn btn-ghost btn-sm">🗑 Remove</button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
                      <LabeledInput label="Year" type="number" value={d.year ?? ''}
                        onChange={(v) => updateDraft(i, { year: v === '' ? null : Number(v) })} />
                      <LabeledInput label="Brand" value={d.brand ?? ''}
                        onChange={(v) => updateDraft(i, { brand: String(v) })} />
                      <LabeledInput label="Card #" value={d.card_number ?? ''}
                        onChange={(v) => updateDraft(i, { card_number: String(v) })} />
                      <LabeledInput label="Player" value={d.player ?? ''}
                        onChange={(v) => updateDraft(i, { player: String(v) })} />
                      <LabeledSelect label="Condition" value={d.condition_type || 'raw'}
                        options={[{ v: 'raw', l: 'Raw' }, { v: 'graded', l: 'Graded' }]}
                        onChange={(v) => updateDraft(i, { condition_type: v as ConditionType })} />
                      {d.condition_type === 'raw' ? (
                        <LabeledSelect label="Raw Grade" value={d.raw_grade ?? ''}
                          options={[{ v: '', l: '—' }, ...RAW_GRADES.map(g => ({ v: g, l: g }))]}
                          onChange={(v) => updateDraft(i, { raw_grade: v || null })} />
                      ) : (
                        <>
                          <LabeledSelect label="Company" value={d.grading_company ?? ''}
                            options={[{ v: '', l: '—' }, ...COMPANIES.map(c => ({ v: c, l: c }))]}
                            onChange={(v) => updateDraft(i, { grading_company: v || null })} />
                          <LabeledSelect label="Grade" value={d.grade ?? ''}
                            options={[{ v: '', l: '—' }, ...NUMERIC_GRADES.map(g => ({ v: g, l: g }))]}
                            onChange={(v) => updateDraft(i, { grade: v || null })} />
                        </>
                      )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="eyebrow" style={{ fontSize: 9.5, color: 'var(--orange)', fontWeight: 700 }}>Asking Price</span>
                          <button type="button" onClick={() => setResearchIdx(i)}
                            style={{ background: 'transparent', border: 0, color: 'var(--teal)', fontSize: 10.5, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
                            📈 Research
                          </button>
                        </div>
                        <input type="number" value={d.asking_price ?? ''}
                          onChange={(e) => updateDraft(i, { asking_price: e.target.value === '' ? null : Number(e.target.value) })}
                          style={{ padding: '6px 8px', border: '1.5px solid var(--plum)', borderRadius: 4, background: 'var(--paper)', color: 'var(--plum)', fontFamily: 'var(--font-body)', fontSize: 13 }} />
                      </div>
                      <LabeledInput label="Cost" type="number" value={d.cost ?? ''}
                        onChange={(v) => updateDraft(i, { cost: v === '' ? null : Number(v) })} />
                    </div>
                    {(d.photos && d.photos.length > 0) && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                        {d.photos.map((p, pi) => (
                          <img key={pi} src={p} alt=""
                            style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, border: '1.5px solid var(--rule)' }} />
                        ))}
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-mute)', alignSelf: 'center', marginLeft: 4 }}>
                          {d.photos.length} photo{d.photos.length === 1 ? '' : 's'} from set
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {error && (
              <div style={{
                marginTop: 12, padding: '10px 12px', background: 'rgba(192,57,43,0.12)',
                border: '1.5px solid var(--rust)', borderRadius: 8, color: 'var(--rust)', fontSize: 12.5, fontWeight: 600,
              }}>{error}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 18 }}>
              <button type="button" onClick={() => setStep(2)} className="btn btn-outline btn-sm">← Back</button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">Cancel</button>
                <button type="button" disabled={saving || drafts.length === 0} onClick={saveAll} className="btn btn-primary btn-sm">
                  {saving ? 'Creating…' : `Create ${drafts.length} draft${drafts.length === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      <MarketResearchModal
        open={researchIdx !== null && researchIdx < drafts.length}
        onClose={() => setResearchIdx(null)}
        card={researchIdx !== null && drafts[researchIdx] ? {
          year: drafts[researchIdx].year ?? null,
          brand: drafts[researchIdx].brand ?? null,
          card_number: drafts[researchIdx].card_number ?? null,
          player: drafts[researchIdx].player ?? null,
          grade: drafts[researchIdx].grade ?? null,
          grading_company: drafts[researchIdx].grading_company ?? null,
          raw_grade: drafts[researchIdx].raw_grade ?? null,
        } : { year: null, brand: null, card_number: null, player: null, grade: null, grading_company: null, raw_grade: null }}
        onApply={(value) => {
          if (researchIdx !== null) updateDraft(researchIdx, { asking_price: Math.round(value * 100) / 100 });
        }}
      />
    </div>
  );
}

function LabeledInput({ label, value, onChange, type = 'text' }: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span className="eyebrow" style={{ fontSize: 9.5, color: 'var(--orange)', fontWeight: 700 }}>{label}</span>
      <input
        type={type}
        value={value as any}
        onChange={(e) => onChange(e.target.value)}
        style={{
          padding: '6px 10px', border: '1.5px solid var(--plum)',
          borderRadius: 6, fontSize: 12.5, fontFamily: 'var(--font-body)', color: 'var(--plum)',
          background: 'var(--cream)',
        }}
      />
    </label>
  );
}

function LabeledSelect({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: { v: string; l: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span className="eyebrow" style={{ fontSize: 9.5, color: 'var(--orange)', fontWeight: 700 }}>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          padding: '6px 10px', border: '1.5px solid var(--plum)',
          borderRadius: 6, fontSize: 12.5, fontFamily: 'var(--font-body)', color: 'var(--plum)',
          background: 'var(--cream)', cursor: 'pointer',
        }}
      >
        {options.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </label>
  );
}

function ListingsMetricCard({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="panel-bordered" style={{ padding: '12px 16px' }}>
      <div className="eyebrow" style={{ fontSize: 10, color: 'var(--orange)', marginBottom: 4 }}>{label}</div>
      <div className="display" style={{ fontSize: 22, color: accent ? 'var(--orange)' : 'var(--plum)', fontWeight: 700 }}>{value}</div>
    </div>
  );
}
