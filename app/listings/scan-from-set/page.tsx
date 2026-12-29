'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import {
  uploadCardImageWithThumb,
  setImageStoragePath,
  rowStorageKey,
} from '@/lib/upload-card-image';
import { isSeller } from '@/lib/sellerGuard';
import { getScanQuota, BUYER_PHOTO_CAP, type ScanQuota } from '@/lib/scanQuota';
import { cropScanPadding } from '@/lib/scanAutoCrop';
import { RAW_GRADES } from '@/lib/listingTitle';
import { computeSetCompletion } from '@/lib/setSlots';
import {
  isGraded, selectByNumbers, declaredGap, pairScans, removePair, swapPair, markBackMissing, matchProblem, gradeToApply, buildScanDraft,
  type ScanMode, type ScanPair,
} from '@/lib/scanOrder';
import { saveScans, type ScanIO, type ScanJob } from '@/lib/scanSave';
import SCLogo from '@/components/SCLogo';

type CardRow = Record<string, unknown>;

type SetSummary = {
  user_id: string;
  slug: string;
  title: string | null;
  year: number | null;
  brand: string | null;
  row_count: number | null;
};

type FullSet = SetSummary & {
  rows: CardRow[];
};

type Phase = 'pick-set' | 'pick-cards' | 'scanning' | 'review';

function rowLabel(r: CardRow): string {
  const num = r['Card #'];
  const player = r['Player'];
  return [num ? `#${num}` : '', player || ''].filter(Boolean).join(' ').trim() || '(unnamed card)';
}

function shortList(items: string[]): string {
  return items.slice(0, 30).join(', ') + (items.length > 30 ? ` and ${items.length - 30} more` : '');
}

function rowHasImages(r: CardRow): boolean {
  return !!(String(r['Image 1'] || '').trim() || String(r['Image 2'] || '').trim());
}

export default function ScanFromSetPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string>('');
  // Scans are open to every approved member; selling-related UI inside the
  // page (the per-row 'Also create draft listing' toggle and the bulk
  // 'Create listings on all' button) is gated by canSell.
  const [canSell, setCanSell] = useState(false);
  const [quota, setQuota] = useState<ScanQuota | null>(null);

  const [sets, setSets] = useState<SetSummary[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const [currentSet, setCurrentSet] = useState<FullSet | null>(null);

  const [phase, setPhase] = useState<Phase>('pick-set');
  const [pickQuery, setPickQuery] = useState('');
  const [hideOwnedWithImages, setHideOwnedWithImages] = useState(true);
  const [ownedOnly, setOwnedOnly] = useState(true);
  const [hideGraded, setHideGraded] = useState(true); // slabs are scanned separately from the raw stack
  const [selectedOrder, setSelectedOrder] = useState<number[]>([]); // origIndex order
  const [numbersText, setNumbersText] = useState('');
  const [exceptText, setExceptText] = useState('');
  const [notFound, setNotFound] = useState<string[]>([]);
  const [scanMode, setScanMode] = useState<ScanMode>('interleaved');
  const [files, setFiles] = useState<File[]>([]);           // as dropped, sorted by name
  const [seq, setSeq] = useState<(File | null)[]>([]);      // files after the user's alignment fixes
  const [skipped, setSkipped] = useState<Set<number>>(new Set()); // picked cards with no scan
  const [ignoredFiles, setIgnoredFiles] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [batchGrade, setBatchGrade] = useState('');
  const [replaceGrades, setReplaceGrades] = useState(false);
  const [gradeOverrides, setGradeOverrides] = useState<Record<number, string>>({});
  const [drafts, setDrafts] = useState<Set<number>>(new Set()); // cards that also get a draft listing
  const [jobs, setJobs] = useState<ScanJob[] | null>(null); // null until the first save
  const [saving, setSaving] = useState(false);
  const [savedSummary, setSavedSummary] = useState<string>('');
  const [error, setError] = useState<string>('');

  // One preview URL per file, released when the scans are cleared.
  const previews = useRef(new Map<File, string>());
  function previewUrl(f: File): string {
    let url = previews.current.get(f);
    if (!url) { url = URL.createObjectURL(f); previews.current.set(f, url); }
    return url;
  }
  function releasePreviews() {
    for (const url of previews.current.values()) URL.revokeObjectURL(url);
    previews.current.clear();
  }
  useEffect(() => releasePreviews, []);

  useEffect(() => {
    if (!saving) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saving]);

  useEffect(() => {
    const supabase = createClient();
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      const sellerFlag = await isSeller(supabase, user.id);
      setCanSell(sellerFlag);
      setUserId(user.id);
      const [setsRes, q] = await Promise.all([
        supabase.from('sets')
          .select('user_id, slug, title, year, brand, row_count')
          .eq('user_id', user.id)
          .order('updated_at', { ascending: false }),
        getScanQuota(supabase, user.id, sellerFlag),
      ]);
      setSets((setsRes.data || []) as SetSummary[]);
      setQuota(q);
      setLoading(false);
    }
    load();
  }, [router]);

  async function pickSet(slug: string) {
    setError('');
    setSelectedSlug(slug);
    const supabase = createClient();
    const { data, error: err } = await supabase.from('sets')
      .select('user_id, slug, title, year, brand, row_count, rows')
      .eq('user_id', userId)
      .eq('slug', slug)
      .single();
    if (err || !data) { setError('Failed to load set: ' + (err?.message || 'not found')); return; }
    setCurrentSet(data as FullSet);
    setSelectedOrder([]);
    setNumbersText(''); setExceptText(''); setNotFound([]);
    setPhase('pick-cards');
  }

  function toggleCard(origIndex: number) {
    setSelectedOrder(prev => {
      if (prev.includes(origIndex)) return prev.filter(i => i !== origIndex);
      return [...prev, origIndex];
    });
  }
  function moveCard(idx: number, dir: -1 | 1) {
    setSelectedOrder(prev => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });
  }
  function removeFromOrder(idx: number) {
    setSelectedOrder(prev => prev.filter((_, i) => i !== idx));
  }

  function changeHideGraded(on: boolean) {
    setHideGraded(on);
    if (on && currentSet) setSelectedOrder(prev => prev.filter(i => !isGraded(currentSet.rows[i])));
  }

  function pickByNumbers() {
    if (!currentSet) return;
    const r = selectByNumbers(currentSet.rows, numbersText, exceptText, hideGraded);
    setSelectedOrder(r.indexes);
    setNotFound(r.notFound);
  }

  // Take the left-out cards off the typed stack, so it matches what was picked.
  function exceptGap() {
    if (!currentSet) return;
    const numbers = gap.map(i => String(currentSet.rows[i]['Card #'] ?? ''));
    setExceptText(prev => [prev.trim().replace(/,$/, ''), ...numbers].filter(Boolean).join(', '));
  }

  function clearScans() {
    releasePreviews();
    setFiles([]); setSeq([]); setSkipped(new Set()); setIgnoredFiles(0); setJobs(null); setError('');
  }

  function startScanning() {
    if (!currentSet || selectedOrder.length === 0 || gap.length > 0) return;
    setNotFound(selectByNumbers(currentSet.rows, numbersText, exceptText).notFound);
    clearScans();
    setGradeOverrides({});
    setDrafts(new Set());
    setPhase('scanning');
  }

  const cards = useMemo(() => selectedOrder.filter(i => !skipped.has(i)), [selectedOrder, skipped]);
  const pairs = useMemo(() => pairScans(seq, scanMode), [seq, scanMode]);
  const gap = useMemo(
    () => (currentSet ? declaredGap(currentSet.rows, numbersText, exceptText, selectedOrder, hideGraded) : []),
    [currentSet, numbersText, exceptText, selectedOrder, hideGraded]);
  const gradedLeftOut = useMemo(
    () => (currentSet && hideGraded ? selectByNumbers(currentSet.rows, numbersText, exceptText, true).graded : []),
    [currentSet, numbersText, exceptText, hideGraded]);
  const gapNumbers = gap.map(i => `#${String(currentSet?.rows[i]['Card #'] ?? '')}`);
  const problem = gap.length > 0
    ? `In your typed stack but left out: ${shortList(gapNumbers)}. Go back and fix the stack.`
    : matchProblem(cards.length, pairs);
  const imageCount = seq.filter(Boolean).length;
  const skippedNumbers = selectedOrder.filter(i => skipped.has(i)).map(i => `#${String(currentSet?.rows[i]['Card #'] ?? '')}`);
  const locked = jobs !== null; // part of the batch may already be saved, so matches can't move

  function loadFiles(picked: File[]) {
    const images = picked.filter(f => /^image\/(jpeg|png)$/.test(f.type) || /\.(jpe?g|png)$/i.test(f.name));
    setIgnoredFiles(picked.length - images.length);
    images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setFiles(images);
    setSeq(images);
  }
  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    loadFiles(Array.from(e.dataTransfer.files));
  }
  function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    loadFiles(Array.from(e.target.files || []));
    e.target.value = '';
  }
  function changeMode(m: ScanMode) {
    setScanMode(m);
    setSeq(files); // fixes made in one mode mean nothing in the other
    setSkipped(new Set());
  }
  function setSkip(origIndex: number, on: boolean) {
    setSkipped(prev => { const n = new Set(prev); if (on) n.add(origIndex); else n.delete(origIndex); return n; });
  }
  function setDraft(indexes: number[], on: boolean) {
    setDrafts(prev => { const n = new Set(prev); for (const i of indexes) { if (on) n.add(i); else n.delete(i); } return n; });
  }

  function saveIO(slug: string, images: Map<string, ScanPair<File>>): ScanIO {
    const supabase = createClient();
    return {
      async upload(job, slot) {
        const pair = images.get(job.key);
        const file = slot === 1 ? pair?.front : pair?.back;
        if (!file) throw new Error('The scan is missing.');
        const trimmed = await cropScanPadding(file);
        const path = setImageStoragePath({
          userId, slug, slot,
          rowKey: rowStorageKey({ _id: job.rowId }, job.index),
          ext: trimmed.name.split('.').pop() || 'jpg',
        });
        const { error: upErr } = await uploadCardImageWithThumb(supabase, path, trimmed, { upsert: true });
        if (upErr) throw new Error(`${slot === 1 ? 'Front' : 'Back'} upload failed: ${upErr.message}`);
        return `${supabase.storage.from('card-images').getPublicUrl(path).data.publicUrl}?t=${Date.now()}`;
      },
      async readRows() {
        const { data, error: err } = await supabase.from('sets').select('rows, updated_at')
          .eq('user_id', userId).eq('slug', slug).single();
        if (err) throw new Error(err.message);
        return { rows: (data.rows || []) as CardRow[], version: data.updated_at };
      },
      async writeRows(rows, version) {
        const { rowCount, ownedCount, ownedPct } = computeSetCompletion(rows);
        const q = supabase.from('sets').update({
          rows, row_count: rowCount, owned_count: ownedCount, owned_pct: ownedPct,
          updated_at: Math.max(Date.now(), Number(version || 0) + 1),
        }).eq('user_id', userId).eq('slug', slug);
        // Only write over the version we read, so an edit in another tab is kept.
        const { data, error: err } = await (version === null
          ? q.is('updated_at', null) : q.eq('updated_at', version as number)).select('slug');
        if (err) throw new Error(err.message);
        return (data || []).length > 0;
      },
      async listedRowIds(ids) {
        const { data, error: err } = await supabase.from('listings').select('source_row_id')
          .eq('user_id', userId).in('source_row_id', ids).in('status', ['draft', 'active']);
        if (err) throw new Error(err.message);
        return new Set((data || []).map(r => String(r.source_row_id)));
      },
      async insertDrafts(rows) {
        const ctx = { userId, slug, year: currentSet?.year ?? null, brand: currentSet?.brand ?? null };
        const { error: err } = await supabase.from('listings').insert(rows.map(r => buildScanDraft(r, ctx)));
        if (err) throw new Error(err.message);
      },
    };
  }

  async function save() {
    if (!currentSet || !userId || saving || problem) return;
    setError('');
    // Buyer-only quota; sellers have an Infinity max so this is a no-op.
    if (!jobs && quota && !quota.hasRoom(files.length)) {
      setError(
        `You'd be over the ${BUYER_PHOTO_CAP}-photo limit (currently ${quota.used} stored, this would add ${files.length}). ` +
        `Apply to sell from your home page to unlock unlimited scans.`
      );
      return;
    }
    const images = new Map(cards.map((origIndex, i) => [String(origIndex), pairs[i]]));
    let current: ScanJob[] = jobs ?? cards.map((origIndex, i) => {
      const row = currentSet.rows[origIndex];
      return {
        key: String(origIndex),
        rowId: String(row['_id'] ?? ''),
        index: origIndex,
        cardNumber: String(row['Card #'] ?? ''),
        hasFront: !!pairs[i].front,
        hasBack: !!pairs[i].back,
        override: gradeOverrides[origIndex] || '',
        wantDraft: canSell && drafts.has(origIndex),
        status: 'pending',
      };
    });
    setJobs(current);
    setSaving(true);
    try {
      await saveScans(current, { batch: batchGrade, replace: replaceGrades }, saveIO(currentSet.slug, images), (key, patch) => {
        current = current.map(j => (j.key === key ? { ...j, ...patch } : j));
        setJobs(current);
      });
      if (current.every(j => j.status === 'saved')) finish(current);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  function finish(list: ScanJob[]) {
    const saved = list.filter(j => j.status === 'saved');
    const withDraft = saved.filter(j => j.wantDraft).length;
    const parts = [`${saved.length} card${saved.length === 1 ? '' : 's'} saved to the set`];
    if (withDraft) parts.push(`${withDraft} with a draft listing`);
    if (saved.length < list.length) parts.push(`${list.length - saved.length} not finished`);
    setSavedSummary(parts.join(' · '));
    setPhase('review');
  }

  function startOver() {
    setCurrentSet(null);
    setSelectedSlug('');
    setSelectedOrder([]);
    clearScans();
    setSavedSummary('');
    setError('');
    setPhase('pick-set');
  }

  if (loading) {
    return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><SCLogo size={80} /></div>;
  }

  const filteredSets = sets.filter(s => {
    const q = pickQuery.trim().toLowerCase();
    if (!q) return true;
    const hay = [s.title, s.brand, s.year ? String(s.year) : ''].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });

  const visibleRows = (currentSet?.rows || [])
    .map((r, origIndex) => ({ row: r, origIndex }))
    .filter(({ row }) => !ownedOnly || String(row['Owned'] || '').toLowerCase() === 'yes')
    .filter(({ row }) => !hideOwnedWithImages || !rowHasImages(row))
    .filter(({ row }) => !hideGraded || !isGraded(row));

  // Say why a typed card isn't in the stack when the list filters explain it.
  const gapHasImages = hideOwnedWithImages && gap.length > 0 && gap.every(i => rowHasImages(currentSet!.rows[i]));
  const one = gap.length === 1;
  const gapMessage = `${one ? 'Card' : 'Cards'} ${shortList(gapNumbers)} ${one ? 'is' : 'are'} in the numbers you typed but not in the scan order`
    + `${gapHasImages ? `, because ${one ? 'it already has' : 'they already have'} images and the list below hides ${one ? 'it' : 'them'}` : ''}. `
    + `Your remaining scans would shift by ${one ? 'one card' : `${gap.length} cards`}.`;

  return (
    <div style={{ minHeight: '100vh' }}>
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(248,236,208,0.96)', backdropFilter: 'blur(8px)',
        borderBottom: '3px solid var(--plum)',
      }}>
        <div style={{ maxWidth: 1280, margin: '0 auto', padding: '10px 28px', display: 'flex', alignItems: 'center', gap: 20 }}>
          <Link href="/home" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
            <SCLogo size={40} />
            <div style={{ lineHeight: 0.95 }}>
              <div className="wordmark" style={{ fontSize: 20, color: 'var(--orange)' }}>Sports</div>
              <div className="display" style={{ fontSize: 12, color: 'var(--plum)', letterSpacing: '0.04em' }}>COLLECTIVE</div>
            </div>
          </Link>
          <div className="eyebrow" style={{ fontSize: 11, color: 'var(--orange)' }}>★ Scan from Set ★</div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <Link href="/listings/scan-inbox" className="btn btn-ghost btn-sm">↔ Loose pairs</Link>
            <Link href="/listings" className="btn btn-ghost btn-sm">My Listings</Link>
            <Link href="/home" className="btn btn-outline btn-sm">← Home</Link>
          </div>
        </div>
      </header>

      <div style={{ maxWidth: 1280, margin: '0 auto', padding: '32px 28px 80px' }}>
        <section style={{ padding: '18px 22px', background: 'var(--paper)', border: '1.5px solid var(--rule)', borderRadius: 10, marginBottom: 24 }}>
          <div className="eyebrow" style={{ fontSize: 12, color: 'var(--orange)', fontWeight: 700, marginBottom: 8 }}>★ How it works ★</div>
          <ol style={{ margin: 0, paddingLeft: 22, fontSize: 13.5, lineHeight: 1.65, color: 'var(--ink-soft)' }}>
            <li>Pick a set (e.g. 1971 Topps Baseball).</li>
            <li>Enter the card numbers in your stack, like <strong>1-100</strong>, and any you&apos;re missing.</li>
            <li>Scan the stack in number order. Turn off blank page removal in your scanner software.</li>
            <li>Drop in the JPGs and choose one condition for the batch.</li>
            <li>Check that each scan sits beside the right card, then save.</li>
          </ol>
        </section>

        {error && (
          <div style={{ padding: '10px 14px', background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)', borderRadius: 8, fontSize: 13, color: 'var(--rust)', fontWeight: 600, marginBottom: 16 }}>
            {error}
          </div>
        )}

        {/* PHASE: pick-set */}
        {phase === 'pick-set' && (
          <section className="panel-bordered" style={{ padding: '20px 24px' }}>
            <div className="display" style={{ fontSize: 18, color: 'var(--plum)', marginBottom: 12 }}>1. Pick a set</div>
            <input value={pickQuery} onChange={e => setPickQuery(e.target.value)}
              placeholder="Filter by title, brand, year…"
              className="input-sc" style={{ width: '100%', maxWidth: 420, marginBottom: 14, fontSize: 14 }} />
            {sets.length === 0 ? (
              <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-mute)', fontSize: 13 }}>
                You don&apos;t have any sets yet. <Link href="/set/new" style={{ color: 'var(--teal)', fontWeight: 700 }}>Create one →</Link>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
                {filteredSets.map(s => (
                  <button key={s.slug} onClick={() => pickSet(s.slug)}
                    style={{
                      textAlign: 'left', padding: '12px 14px',
                      background: 'var(--paper)', border: '1.5px solid var(--rule)', borderRadius: 8,
                      cursor: 'pointer', transition: 'border-color 0.15s ease',
                    }}
                    onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--orange)')}
                    onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--rule)')}>
                    <div className="display" style={{ fontSize: 15, color: 'var(--plum)', marginBottom: 2 }}>
                      {s.title || s.slug}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>
                      {s.year || '—'} · {s.brand || '—'} · {s.row_count || 0} cards
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* PHASE: pick-cards */}
        {phase === 'pick-cards' && currentSet && (
          <>
            <section className="panel-bordered" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <div className="display" style={{ fontSize: 16, color: 'var(--plum)' }}>{currentSet.title || currentSet.slug}</div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>
                {currentSet.year || '—'} · {currentSet.brand || '—'} · {currentSet.rows.length} cards
              </div>
              <div style={{ flex: 1 }} />
              <button onClick={startOver} className="btn btn-ghost btn-sm">← Pick a different set</button>
            </section>

            <section className="panel-bordered" style={{ padding: '16px 20px', marginBottom: 14 }}>
              <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 10 }}>2. Which cards are in the stack?</div>
              <form onSubmit={e => { e.preventDefault(); pickByNumbers(); }}
                style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <label style={{ flex: '1 1 220px', fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)' }}>
                  Card numbers
                  <input value={numbersText} onChange={e => setNumbersText(e.target.value)} placeholder="1-100"
                    className="input-sc" style={{ width: '100%', marginTop: 4, fontSize: 14 }} />
                </label>
                <label style={{ flex: '1 1 220px', fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)' }}>
                  Except
                  <input value={exceptText} onChange={e => setExceptText(e.target.value)} placeholder="14, 37"
                    className="input-sc" style={{ width: '100%', marginTop: 4, fontSize: 14 }} />
                </label>
                <button type="submit" disabled={!numbersText.trim()} className="btn btn-primary btn-sm">Use these cards</button>
              </form>
              {notFound.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--rust)', fontWeight: 600 }}>
                  Not on this checklist: {shortList(notFound)}
                </div>
              )}
              {gradedLeftOut.length > 0 && (
                <div role="status" style={{ marginTop: 10, fontSize: 12.5, color: 'var(--ink-soft)', fontWeight: 600 }}>
                  Left out {gradedLeftOut.length} graded card{gradedLeftOut.length === 1 ? '' : 's'}: {shortList(gradedLeftOut.map(i => `#${String(currentSet.rows[i]['Card #'] ?? '')}`))}.
                  Uncheck <strong>Hide graded cards</strong> to include {gradedLeftOut.length === 1 ? 'it' : 'them'}.
                </div>
              )}
              {selectedOrder.length > 0 && gap.length > 0 && (
                <div role="alert" style={{ marginTop: 12, padding: '10px 14px', background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)', borderRadius: 8, fontSize: 13, color: 'var(--rust)', fontWeight: 600 }}>
                  {gapMessage}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    <button type="button" onClick={pickByNumbers} className="btn btn-primary btn-sm">Use exactly the cards I typed</button>
                    <button type="button" onClick={exceptGap} className="btn btn-outline btn-sm">
                      {gap.length === 1 ? 'It isn\u2019t in my stack' : 'They aren\u2019t in my stack'}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 360px', gap: 14, alignItems: 'start' }}>
              <section className="panel-bordered" style={{ padding: '16px 20px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
                  <div className="display" style={{ fontSize: 16, color: 'var(--plum)' }}>Or click cards in scan order</div>
                  <button type="button"
                    onClick={() => setSelectedOrder(prev => {
                      const visibleIdxs = visibleRows.map(v => v.origIndex);
                      // Append any visible cards not already selected, preserving prior order.
                      const toAdd = visibleIdxs.filter(i => !prev.includes(i));
                      return [...prev, ...toAdd];
                    })}
                    disabled={visibleRows.length === 0}
                    className="btn btn-ghost btn-sm" style={{ fontSize: 11 }}>
                    ✓ Select all visible
                  </button>
                  {selectedOrder.length > 0 && (
                    <button type="button" onClick={() => setSelectedOrder([])}
                      className="btn btn-ghost btn-sm" style={{ fontSize: 11, color: 'var(--rust)', border: '1.5px solid var(--rust)' }}>
                      ✕ Clear
                    </button>
                  )}
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ink-soft)', fontWeight: 600, cursor: 'pointer', marginLeft: 'auto' }}>
                    <input type="checkbox" checked={ownedOnly} onChange={e => setOwnedOnly(e.target.checked)} />
                    Owned only
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ink-soft)', fontWeight: 600, cursor: 'pointer' }}>
                    <input type="checkbox" checked={hideOwnedWithImages} onChange={e => setHideOwnedWithImages(e.target.checked)} />
                    Hide cards that already have images
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ink-soft)', fontWeight: 600, cursor: 'pointer' }}>
                    <input type="checkbox" checked={hideGraded} onChange={e => changeHideGraded(e.target.checked)} />
                    Hide graded cards
                  </label>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-mute)', marginBottom: 8 }}>
                  “Hide graded cards” also applies to the card numbers above. The other two only change this list.
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 540, overflowY: 'auto', border: '1px solid var(--rule)', borderRadius: 6 }}>
                  {visibleRows.length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', color: 'var(--ink-mute)', fontSize: 13 }}>
                      No cards match the current filters. Uncheck <strong>Owned only</strong>, <strong>Hide cards that already have images</strong> or <strong>Hide graded cards</strong> to include more.
                    </div>
                  ) : visibleRows.map(({ row, origIndex }) => {
                    const orderIdx = selectedOrder.indexOf(origIndex);
                    const isSelected = orderIdx >= 0;
                    return (
                      <button key={origIndex} onClick={() => toggleCard(origIndex)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px',
                          background: isSelected ? 'rgba(184,146,58,0.18)' : 'transparent',
                          border: 'none', textAlign: 'left', cursor: 'pointer',
                          borderBottom: '1px solid var(--rule)',
                        }}>
                        {isSelected ? (
                          <span className="mono" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 12, background: 'var(--orange)', color: 'var(--cream)', fontSize: 11, fontWeight: 700, flexShrink: 0 }}>{orderIdx + 1}</span>
                        ) : (
                          <span style={{ display: 'inline-block', width: 24, height: 24, borderRadius: 12, border: '1.5px dashed var(--rule)', flexShrink: 0 }} />
                        )}
                        <div style={{ flex: 1, fontSize: 13, color: 'var(--plum)', fontWeight: 600 }}>
                          {rowLabel(row)}
                        </div>
                        {rowHasImages(row) && <span className="mono" style={{ fontSize: 9.5, color: 'var(--ink-mute)' }}>has photos</span>}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="panel-bordered" style={{ padding: '16px 20px', position: 'sticky', top: 80 }}>
                <div className="display" style={{ fontSize: 15, color: 'var(--plum)', marginBottom: 8 }}>
                  Scan order ({selectedOrder.length})
                </div>
                {selectedOrder.length === 0 ? (
                  <div style={{ padding: 16, textAlign: 'center', color: 'var(--ink-mute)', fontSize: 12, fontStyle: 'italic' }}>
                    Enter card numbers above, or click cards on the left.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflowY: 'auto' }}>
                    {selectedOrder.map((origIndex, i) => {
                      const row = currentSet.rows[origIndex];
                      return (
                        <div key={origIndex} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', background: 'var(--paper)', borderRadius: 4, fontSize: 12 }}>
                          <span className="mono" style={{ minWidth: 22, color: 'var(--orange)', fontWeight: 700 }}>{i + 1}</span>
                          <span style={{ flex: 1, color: 'var(--plum)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {rowLabel(row)}
                          </span>
                          <button onClick={() => moveCard(i, -1)} disabled={i === 0}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--plum)', fontWeight: 700, padding: '0 4px', opacity: i === 0 ? 0.3 : 1 }}>↑</button>
                          <button onClick={() => moveCard(i, 1)} disabled={i === selectedOrder.length - 1}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--plum)', fontWeight: 700, padding: '0 4px', opacity: i === selectedOrder.length - 1 ? 0.3 : 1 }}>↓</button>
                          <button onClick={() => removeFromOrder(i)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--rust)', fontWeight: 700, padding: '0 4px' }}>✕</button>
                        </div>
                      );
                    })}
                  </div>
                )}
                <button onClick={startScanning} disabled={selectedOrder.length === 0 || gap.length > 0}
                  className="btn btn-primary" style={{ width: '100%', marginTop: 12 }}>
                  Start Scanning ({selectedOrder.length} card{selectedOrder.length === 1 ? '' : 's'}) →
                </button>
              </section>
            </div>
          </>
        )}

        {/* PHASE: scanning */}
        {phase === 'scanning' && currentSet && (
          <>
            <section className="panel-bordered" style={{ padding: '14px 18px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <div className="display" style={{ fontSize: 16, color: 'var(--plum)' }}>3. Drop scans and check the match</div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--ink-mute)' }}>
                {cards.length} cards · {files.length} images loaded
              </div>
              <div style={{ flex: 1 }} />
              {!locked && <button onClick={() => setPhase('pick-cards')} className="btn btn-ghost btn-sm">← Back to selection</button>}
            </section>

            {!locked && (
              <section className="panel-bordered" style={{ padding: '16px 20px', marginBottom: 14 }}>
                <div className="eyebrow" style={{ fontSize: 11, color: 'var(--orange)', marginBottom: 8 }}>How you scanned</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                  {(['interleaved', 'fronts-then-backs'] as const).map(m => (
                    <button key={m} onClick={() => changeMode(m)}
                      className={scanMode === m ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}>
                      {m === 'interleaved' ? 'Both sides at once' : 'Fronts, then backs'}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)', fontStyle: 'italic' }}>
                  {scanMode === 'interleaved'
                    ? 'Images come out front, back, front, back.'
                    : 'You scanned all the fronts, flipped the stack, then scanned all the backs.'}
                </div>
              </section>
            )}

            {files.length === 0 ? (
              <section className="panel-bordered" style={{ padding: '20px 24px' }}>
                <div onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                  style={{
                    border: `2px dashed ${dragOver ? 'var(--orange)' : 'var(--plum)'}`,
                    borderRadius: 12,
                    background: dragOver ? 'rgba(218, 121, 64, 0.08)' : 'var(--paper)',
                    padding: '40px 24px', textAlign: 'center',
                    transition: 'all 0.15s ease',
                  }}>
                  <div style={{ fontSize: 32, marginBottom: 8 }}>📥</div>
                  <div className="display" style={{ fontSize: 16, color: 'var(--plum)', marginBottom: 6 }}>Drag & drop scan files here</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-mute)', marginBottom: 12 }}>
                    JPG or PNG, in file name order. {cards.length * 2} images expected.
                  </div>
                  {ignoredFiles > 0 && (
                    <div style={{ fontSize: 12.5, color: 'var(--rust)', fontWeight: 600, marginBottom: 12 }}>
                      Those files aren&apos;t JPG or PNG. Set your scanner to save as JPG.
                    </div>
                  )}
                  <input type="file" multiple accept="image/jpeg,image/png" onChange={handleFiles} aria-label="Choose scan files"
                    style={{ display: 'inline-block', padding: '8px 12px', border: '2px solid var(--plum)', borderRadius: 10, background: 'var(--cream)', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--plum)', cursor: 'pointer' }} />
                </div>
              </section>
            ) : (
              <>
                {!locked && (
                  <section className="panel-bordered" style={{ padding: '14px 18px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', fontSize: 12.5, color: 'var(--ink-soft)', fontWeight: 600 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      Condition for the batch
                      <select value={batchGrade} onChange={e => setBatchGrade(e.target.value)} className="input-sc" style={{ fontSize: 13 }}>
                        <option value="">Don&apos;t set</option>
                        {RAW_GRADES.map(g => <option key={g} value={g}>{g}</option>)}
                      </select>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <input type="checkbox" checked={replaceGrades} onChange={e => setReplaceGrades(e.target.checked)} />
                      Replace grades already entered
                    </label>
                    {canSell && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input type="checkbox" checked={cards.length > 0 && cards.every(i => drafts.has(i))}
                          onChange={e => setDraft(selectedOrder, e.target.checked)} />
                        Create draft listings for all
                      </label>
                    )}
                  </section>
                )}

                <section className="panel-bordered" style={{ padding: '14px 18px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', position: 'sticky', top: 66, zIndex: 20, background: 'var(--cream)' }}>
                  <div role="status" className="mono" style={{ fontSize: 12, color: !jobs && problem ? 'var(--rust)' : 'var(--teal)', fontWeight: 700 }}>
                    {jobs
                      ? `${jobs.filter(j => j.status === 'saved').length} of ${jobs.length} saved${jobs.some(j => j.status === 'failed') ? ` · ${jobs.filter(j => j.status === 'failed').length} failed` : ''}`
                      : problem ? `⚠ ${problem}` : `✓ ${cards.length} cards and scans match`}
                    {!jobs && (
                      <div style={{ color: 'var(--ink-soft)', marginTop: 3 }}>
                        Stack: {cards.length} card{cards.length === 1 ? '' : 's'} · Images: {imageCount} of {cards.length * 2}
                        {skippedNumbers.length > 0 && ` · No scan: ${shortList(skippedNumbers)}`}
                        {notFound.length > 0 && ` · Not on this checklist: ${shortList(notFound)}`}
                      </div>
                    )}
                    {!jobs && ignoredFiles > 0 && ` · ${ignoredFiles} file${ignoredFiles === 1 ? '' : 's'} ignored (not JPG or PNG)`}
                  </div>
                  <div style={{ flex: 1 }} />
                  {quota && quota.isCapped && (
                    <span className="mono" title="Buyers are capped at 100 photos. Sellers are uncapped."
                      style={{
                        fontSize: 11, fontWeight: 700,
                        color: quota.remaining === 0 ? 'var(--rust)' : quota.remaining < 20 ? 'var(--orange)' : 'var(--ink-mute)',
                        padding: '4px 10px', border: '1.5px solid var(--rule)', borderRadius: 100,
                      }}>
                      {quota.used} / {BUYER_PHOTO_CAP} photos
                    </span>
                  )}
                  {!locked && <button onClick={clearScans} className="btn btn-ghost btn-sm">Clear files</button>}
                  {jobs && !saving && <button onClick={() => finish(jobs)} className="btn btn-ghost btn-sm">Finish without the rest</button>}
                  <button onClick={save} disabled={saving || !!problem} className="btn btn-primary">
                    {saving ? 'Saving…' : jobs ? 'Retry failed' : `✓ Save ${cards.length} cards`}
                  </button>
                </section>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selectedOrder.map(origIndex => {
                    const row = currentSet.rows[origIndex];
                    const small: React.CSSProperties = { fontSize: 10.5, padding: '4px 9px' };
                    if (skipped.has(origIndex)) {
                      return (
                        <div key={origIndex} data-card={String(row['Card #'] ?? '')} className="panel-bordered"
                          style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 12, opacity: 0.75, fontSize: 12.5, color: 'var(--ink-mute)' }}>
                          <span style={{ flex: 1 }}>{rowLabel(row)} · no scan, will not be saved</span>
                          {!locked && <button type="button" onClick={() => setSkip(origIndex, false)} className="btn btn-ghost btn-sm" style={small}>Put back</button>}
                        </div>
                      );
                    }
                    const i = cards.indexOf(origIndex);
                    const pair = pairs[i];
                    const job = jobs?.[i];
                    const slabbed = isGraded(row);
                    const newGrade = gradeToApply(row, { batch: batchGrade, override: gradeOverrides[origIndex] || '', replace: replaceGrades });
                    return (
                      <div key={origIndex} data-card={String(row['Card #'] ?? '')} className="panel-bordered"
                        style={{ padding: '10px 14px', display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', borderColor: job?.status === 'failed' || !pair ? 'var(--rust)' : undefined }}>
                        <div className="mono" style={{ width: 30, fontSize: 15, color: 'var(--orange)', fontWeight: 700, textAlign: 'center' }}>{i + 1}</div>
                        <ScanThumb file={pair?.front ?? null} label="Front" urlFor={previewUrl} />
                        <ScanThumb file={pair?.back ?? null} label="Back" urlFor={previewUrl} />
                        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                          <div style={{ fontSize: 15, color: 'var(--plum)', fontWeight: 700 }}>{rowLabel(row)}</div>
                          {rowHasImages(row) && !job && (
                            <div style={{ fontSize: 11.5, color: 'var(--rust)', fontWeight: 600 }}>Replaces the photos already on this card</div>
                          )}
                          {!pair && <div style={{ fontSize: 12, color: 'var(--rust)', fontWeight: 600 }}>No scan left for this card</div>}
                          {job && (
                            <div style={{ fontSize: 12, fontWeight: 600, color: job.status === 'failed' ? 'var(--rust)' : job.status === 'saved' ? 'var(--teal)' : 'var(--ink-mute)' }}>
                              {job.status === 'failed' ? job.error : job.status === 'saved' ? '✓ Saved' : job.status === 'saving' ? 'Saving…' : 'Waiting'}
                            </div>
                          )}
                          {!locked && (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                              <button type="button" onClick={() => setSkip(origIndex, true)} className="btn btn-ghost btn-sm" style={small}>No scan for this card</button>
                              {pair && <button type="button" onClick={() => setSeq(s => removePair(s, pair))} className="btn btn-ghost btn-sm" style={small}>Remove this scan</button>}
                              {pair && !(pair.backPos !== null && pair.back === null) && (
                                <button type="button" onClick={() => setSeq(s => markBackMissing(s, pair, scanMode))} className="btn btn-ghost btn-sm" style={small}>Back is missing</button>
                              )}
                              {pair?.front && pair.back && (
                                <button type="button" onClick={() => setSeq(s => swapPair(s, pair))} className="btn btn-ghost btn-sm" style={small}>↔ Swap</button>
                              )}
                            </div>
                          )}
                        </div>
                        <div style={{ width: 190, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5, color: 'var(--ink-soft)' }}>
                          {slabbed ? (
                            <span>{String(row['Grading Company'])} {String(row['Grade'] || '')} (unchanged)</span>
                          ) : locked ? (
                            <span>{newGrade || String(row['Raw Grade'] || 'No condition')}</span>
                          ) : (
                            <select aria-label={`Condition for ${rowLabel(row)}`} value={gradeOverrides[origIndex] || ''}
                              onChange={e => setGradeOverrides(prev => ({ ...prev, [origIndex]: e.target.value }))}
                              className="input-sc" style={{ fontSize: 12 }}>
                              <option value="">{gradeToApply(row, { batch: batchGrade, override: '', replace: replaceGrades }) || String(row['Raw Grade'] || 'No condition')}</option>
                              {RAW_GRADES.map(g => <option key={g} value={g}>{g} (this card)</option>)}
                            </select>
                          )}
                          {canSell && !locked && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                              <input type="checkbox" checked={drafts.has(origIndex)} onChange={e => setDraft([origIndex], e.target.checked)} />
                              Create draft listing
                            </label>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {pairs.slice(cards.length).map((pair, i) => (
                    <div key={`extra-${i}`} data-extra className="panel-bordered" style={{ padding: '10px 14px', display: 'flex', gap: 14, alignItems: 'center', borderColor: 'var(--rust)' }}>
                      <div style={{ width: 30 }} />
                      <ScanThumb file={pair.front} label="Front" urlFor={previewUrl} />
                      <ScanThumb file={pair.back} label="Back" urlFor={previewUrl} />
                      <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--rust)' }}>
                        Extra scan. If the cards slipped earlier, remove the scan that doesn&apos;t belong there. Otherwise remove this one.
                      </div>
                      {!locked && <button type="button" onClick={() => setSeq(s => removePair(s, pair))} className="btn btn-ghost btn-sm">Remove this scan</button>}
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {/* PHASE: review (after save) */}
        {phase === 'review' && (
          <section className="panel-bordered" style={{ padding: '24px 28px', textAlign: 'center' }}>
            <div style={{ fontSize: 36, marginBottom: 8 }}>✓</div>
            <div className="display" style={{ fontSize: 20, color: 'var(--plum)', marginBottom: 8 }}>Saved</div>
            <div style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 18 }}>{savedSummary}</div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              {canSell && currentSet && jobs && jobs.some(j => j.status === 'saved') && (
                <Link className="btn btn-primary"
                  href={`/fb-auctions/set-break?set=${encodeURIComponent(currentSet.slug)}&cards=${encodeURIComponent(jobs.filter(j => j.status === 'saved').map(j => j.cardNumber).join(','))}`}>
                  Build set break →
                </Link>
              )}
              <button onClick={startOver} className="btn btn-outline">Scan another set</button>
              {currentSet && (
                <Link href={`/set/${currentSet.slug}`} className="btn btn-outline">View set →</Link>
              )}
              <Link href="/listings" className="btn btn-ghost">My listings</Link>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function ScanThumb({ file, label, urlFor }: { file: File | null; label: string; urlFor: (f: File) => string }) {
  const box: React.CSSProperties = { width: 92, height: 128, borderRadius: 4, flexShrink: 0 };
  if (!file) {
    return (
      <div style={{ ...box, background: 'var(--cream)', border: '1.5px dashed var(--rule)', display: 'grid', placeItems: 'center', fontSize: 10.5, color: 'var(--ink-mute)' }}>
        No {label.toLowerCase()}
      </div>
    );
  }
  return (
    <a href={urlFor(file)} target="_blank" rel="noreferrer" title={`${label}: ${file.name}`} style={{ flexShrink: 0 }}>
      <img loading="lazy" decoding="async" src={urlFor(file)} alt={`${label} scan ${file.name}`}
        style={{ ...box, objectFit: 'contain', background: 'var(--paper)', border: '1.5px solid var(--plum)', display: 'block' }} />
    </a>
  );
}
