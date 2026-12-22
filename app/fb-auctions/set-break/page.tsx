'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import AuctionHeader from '@/components/AuctionHeader';
import SCLogo from '@/components/SCLogo';
import Thumb from '@/components/Thumb';
import { deleteAuctionAndRelease } from '@/lib/auctionDelete';
import { buildScanDraft } from '@/lib/scanOrder';
import { getSellerStatus } from '@/lib/sellerGuard';
import {
  MAX_STARS, commonCondition, parseBid, resolveBreakCards, setBreakComment, setBreakPost,
  type BreakCard, type BreakListing,
} from '@/lib/setBreak';
import { buildHighlight } from '@/lib/setBreakImage';
import type { SetRow } from '@/lib/setSlots';
import { createClient } from '@/lib/supabase/client';
import { fetchAll } from '@/lib/supabase/fetchAll';
import { uploadCardImageWithThumb } from '@/lib/upload-card-image';

type SetInfo = { slug: string; title: string | null; year: number | null; brand: string | null };
type Template = { id: string; name: string; post_header: string | null; post_footer: string | null; lot_template: string | null; is_default: boolean };
type Holder = { id: string; title: string };
type Group = { id: string; name: string };

const LISTING_COLS = 'id, title, description, year, brand, card_number, player, condition_type, raw_grade, grading_company, grade, photos, source_set_slug, source_card_number, source_row_id, listing_type';

export default function SetBreakPage() {
  return (
    <Suspense fallback={<Loading />}>
      <SetBreakInner />
    </Suspense>
  );
}

function Loading() {
  return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><SCLogo size={80} /></div>;
}

const asList = (nums: string[]) => nums.slice(0, 40).join(', ') + (nums.length > 40 ? ` and ${nums.length - 40} more` : '');

function SetBreakInner() {
  const router = useRouter();
  const params = useSearchParams();
  const askedSet = params.get('set') || '';
  const askedCards = params.get('cards') || '';

  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState('');
  const [sets, setSets] = useState<SetInfo[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [holders, setHolders] = useState<Map<string, Holder>>(new Map()); // listing id → draft auction using it
  const [held, setHeld] = useState<{ holder: Holder; numbers: string[] }[]>([]);

  const [slug, setSlug] = useState('');
  const [source, setSource] = useState<{ rows: SetRow[]; listings: BreakListing[] } | null>(null);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [cards, setCards] = useState<BreakCard[]>([]);
  const [notes, setNotes] = useState<string[]>([]);

  const [bidText, setBidText] = useState('1');
  const [bidOverrides, setBidOverrides] = useState<Record<string, string>>({});
  const [stars, setStars] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [title, setTitle] = useState('');
  const [condition, setCondition] = useState('');
  const [postEdit, setPostEdit] = useState<string | null>(null); // null: follow the fields above

  const [highlight, setHighlight] = useState<{ key: string; blob: Blob; url: string; missing: number } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const set = sets.find(s => s.slug === slug) || null;
  const template = templates.find(t => t.id === templateId);

  const useCards = useCallback((info: SetInfo, src: { rows: SetRow[]; listings: BreakListing[] }, inDrafts: Map<string, Holder>, inc: string, exc: string) => {
    const r = resolveBreakCards({ set: info, rows: src.rows, listings: src.listings, busyIds: new Set(inDrafts.keys()), include: inc, exclude: exc });
    setCards(r.cards);
    setNotes([
      r.notFound.length ? `Not on this checklist: ${asList(r.notFound)}` : '',
      r.unavailable.length ? `No listing, and not marked owned: ${asList(r.unavailable)}` : '',
    ].filter(Boolean));
    const groups = new Map<string, { holder: Holder; numbers: string[] }>();
    for (const b of r.busy) {
      const holder = inDrafts.get(b.listingId)!;
      const g = groups.get(holder.id) ?? { holder, numbers: [] };
      g.numbers.push(b.number);
      groups.set(holder.id, g);
    }
    setHeld([...groups.values()]);
    setBidOverrides({});
    setStars([]);
    setPostEdit(null);
    setCondition(commonCondition(r.cards.map(c => (c.listing ? c.listing.raw_grade : String(c.row?.['Raw Grade'] ?? '')))));
  }, []);

  const openSet = useCallback(async (uid: string, info: SetInfo) => {
    const supabase = createClient();
    setError('');
    setSource(null); setCards([]); setNotes([]); setHeld([]);
    setTitle(`${info.title || [info.year, info.brand].filter(Boolean).join(' ')} Set Break`);
    const [{ data, error: err }, listings] = await Promise.all([
      supabase.from('sets').select('rows').eq('user_id', uid).eq('slug', info.slug).single(),
      fetchAll<BreakListing & { listing_type: string | null }>((from, to) => {
        const q = supabase.from('listings').select(LISTING_COLS).eq('user_id', uid).in('status', ['draft', 'active']);
        return (info.year ? q.eq('year', info.year) : q.eq('source_set_slug', info.slug)).order('id').range(from, to);
      }),
    ]);
    if (err || !data) { setError(`Could not open that set: ${err?.message || 'not found'}`); return null; }
    const src = { rows: (data.rows || []) as SetRow[], listings: listings.filter(l => l.listing_type !== 'set') };
    setSource(src);
    return src;
  }, []);

  useEffect(() => {
    let stale = false;
    async function load() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      const seller = await getSellerStatus(supabase, user.id);
      if (!seller.canSell) { router.replace('/marketplace'); return; }
      if (!seller.termsAccepted) { router.replace('/seller-terms'); return; }
      const [setsRes, tplRes, groupRes, draftRes] = await Promise.all([
        supabase.from('sets').select('slug, title, year, brand').eq('user_id', user.id).order('year'),
        supabase.from('fb_auction_templates').select('*').eq('user_id', user.id).eq('template_type', 'multi').order('updated_at', { ascending: false }),
        supabase.from('fb_groups').select('id, name').eq('user_id', user.id).order('name'),
        supabase.from('fb_auctions').select('id, title').eq('user_id', user.id).eq('status', 'draft'),
      ]);
      const drafts = new Map(((draftRes.data || []) as Holder[]).map(a => [a.id, a]));
      const draftIds = [...drafts.keys()];
      const { data: draftLots } = draftIds.length
        ? await supabase.from('fb_auction_lots').select('listing_id, auction_id').in('auction_id', draftIds)
        : { data: [] };
      if (stale) return;
      const allSets = (setsRes.data || []) as SetInfo[];
      const tpls = (tplRes.data || []) as Template[];
      const inDrafts = new Map((draftLots || []).map(l => [String(l.listing_id), drafts.get(String(l.auction_id))!]));
      setUserId(user.id);
      setSets(allSets);
      setTemplates(tpls);
      setTemplateId((tpls.find(t => t.is_default) || tpls[0])?.id || '');
      setGroups((groupRes.data || []) as Group[]);
      setHolders(inDrafts);
      const asked = allSets.find(s => s.slug === askedSet);
      if (asked) {
        setSlug(asked.slug);
        setInclude(askedCards);
        const src = await openSet(user.id, asked);
        if (src && askedCards && !stale) useCards(asked, src, inDrafts, askedCards, '');
      }
      setLoading(false);
    }
    load();
    return () => { stale = true; };
  }, [router, askedSet, askedCards, openSet, useCards]);

  // The card as its listing will describe it, before a draft exists.
  const listingFor = useCallback((c: BreakCard): BreakListing => {
    if (c.listing) return c.listing;
    const d = buildScanDraft(c.row!, { userId, slug, year: set?.year ? Number(set.year) : null, brand: set?.brand ?? null });
    return { ...d, id: '', description: null };
  }, [userId, slug, set]);

  const defaultBid = parseBid(bidText);
  const bidFor = (c: BreakCard) => (bidOverrides[c.number]?.trim() ? parseBid(bidOverrides[c.number]) : defaultBid);
  const badBids = cards.filter(c => bidFor(c) === null);
  const mixedBids = cards.some(c => bidFor(c) !== defaultBid);
  const autoPost = useMemo(() => setBreakPost({
    header: template?.post_header || '', footer: template?.post_footer || '',
    title, count: cards.length, condition, bid: defaultBid ?? 1, mixedBids,
  }), [template, title, cards.length, condition, defaultBid, mixedBids]);
  const postBody = postEdit ?? autoPost;

  const withPhotos = cards.filter(c => listingFor(c).photos?.[0]);
  const subtitle = [`${cards.length} CARD${cards.length === 1 ? '' : 'S'}`, condition].filter(Boolean).join(' · ');
  const highlightKey = JSON.stringify([title, subtitle, stars, withPhotos.map(c => c.number)]);

  const lastUrl = useRef('');
  useEffect(() => () => { if (lastUrl.current) URL.revokeObjectURL(lastUrl.current); }, []);

  async function makeHighlight(): Promise<Blob | null> {
    if (highlight?.key === highlightKey) return highlight.blob;
    if (withPhotos.length === 0) return null;
    const photo = (c: BreakCard) => listingFor(c).photos![0];
    const { blob, missing } = await buildHighlight({
      title, subtitle,
      bgColor: window.localStorage.getItem('sc-collage-bg') || '#ffffff',
      stars: withPhotos.filter(c => stars.includes(c.number)).map(photo),
      rest: withPhotos.filter(c => !stars.includes(c.number)).map(photo),
    });
    if (lastUrl.current) URL.revokeObjectURL(lastUrl.current);
    lastUrl.current = URL.createObjectURL(blob);
    setHighlight({ key: highlightKey, blob, url: lastUrl.current, missing });
    return blob;
  }

  async function previewHighlight() {
    setBusy('image'); setError('');
    try { await makeHighlight(); } catch (e) { setError(`Could not make the highlight image: ${(e as Error).message}`); }
    setBusy('');
  }

  async function create() {
    if (!set || cards.length === 0 || badBids.length > 0 || defaultBid === null || !title.trim()) return;
    setBusy('create'); setError('');
    const supabase = createClient();
    let auctionId = '';
    try {
      const picture = await makeHighlight();

      // Drafts for owned cards that have none. Kept in state, so trying again
      // after a failure further down uses them instead of making more.
      let ready = cards;
      const needed = cards.filter(c => !c.listing);
      if (needed.length > 0) {
        const drafts = needed.map(c => buildScanDraft(c.row!, { userId, slug, year: set.year ? Number(set.year) : null, brand: set.brand }));
        const { data, error: err } = await supabase.from('listings').insert(drafts).select(LISTING_COLS);
        if (err) throw new Error(`Could not make draft listings: ${err.message}`);
        const made = new Map((data as BreakListing[]).map(l => [String(l.source_card_number), l]));
        ready = cards.map(c => (c.listing ? c : { ...c, listing: made.get(c.number) ?? null }));
        setCards(ready);
        if (ready.some(c => !c.listing)) throw new Error('Some draft listings were not created. Reload the page and try again.');
      }

      let highlightUrl: string | null = null;
      if (picture) {
        const path = `${userId}/auction-highlights/${crypto.randomUUID()}.jpg`;
        const { error: err } = await uploadCardImageWithThumb(supabase, path, picture, { contentType: 'image/jpeg', maxDim: null });
        if (err) throw new Error(`Could not upload the highlight image: ${err.message}`);
        highlightUrl = supabase.storage.from('card-images').getPublicUrl(path).data.publicUrl;
      }

      const { data: auction, error: aucErr } = await supabase.from('fb_auctions').insert({
        user_id: userId, title: title.trim(), status: 'draft', kind: 'set_break',
        group_id: groupId || null, template_id: templateId || null,
        post_body: postBody, highlight_url: highlightUrl,
      }).select('id').single();
      if (aucErr || !auction) throw new Error(`Could not create the auction: ${aucErr?.message || 'no reply'}`);
      auctionId = auction.id as string;

      const { error: lotErr } = await supabase.from('fb_auction_lots').insert(ready.map((c, i) => ({
        auction_id: auctionId, user_id: userId, listing_id: c.listing!.id,
        lot_number: i + 1, starting_bid: bidFor(c), status: 'open',
      })));
      if (lotErr) throw new Error(`Could not add the cards: ${lotErr.message}`);
      router.push(`/fb-auctions/${auctionId}/post`);
    } catch (e) {
      // Never leave an auction behind without its cards.
      if (auctionId) await supabase.from('fb_auctions').delete().eq('id', auctionId);
      setError((e as Error).message);
      setBusy('');
    }
  }

  async function discardDraft(holder: Holder) {
    if (!set || !source) return;
    if (!confirm(`Delete the draft auction "${holder.title}"? Its cards can then be used here.`)) return;
    setBusy('discard'); setError('');
    try {
      await deleteAuctionAndRelease(createClient(), userId, holder.id);
      const left = new Map([...holders].filter(([, h]) => h.id !== holder.id));
      setHolders(left);
      useCards(set, source, left, include, exclude);
    } catch (e) { setError(`Could not delete that draft: ${(e as Error).message}`); }
    setBusy('');
  }

  if (loading) return <Loading />;

  const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)', display: 'block' };
  const field: React.CSSProperties = { width: '100%', marginTop: 4, fontSize: 14 };
  const sample = cards[0];

  return (
    <div style={{ minHeight: '100vh' }}>
      <AuctionHeader label="Set Break" />
      <div style={{ maxWidth: 1080, margin: '0 auto', padding: '28px 28px 80px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <section className="panel-bordered" style={{ padding: '18px 22px' }}>
          <div className="display" style={{ fontSize: 18, color: 'var(--plum)', marginBottom: 12 }}>1. Pick the cards</div>
          <form onSubmit={e => { e.preventDefault(); if (set && source) useCards(set, source, holders, include, exclude); }}
            style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ ...label, flex: '2 1 240px' }}>Set
              <select value={slug} className="input-sc" style={field}
                onChange={e => { setSlug(e.target.value); const s = sets.find(x => x.slug === e.target.value); if (s) openSet(userId, s); }}>
                <option value="">Choose a set…</option>
                {sets.map(s => <option key={s.slug} value={s.slug}>{s.title || s.slug}</option>)}
              </select>
            </label>
            <label style={{ ...label, flex: '1 1 150px' }}>Card numbers
              <input value={include} onChange={e => setInclude(e.target.value)} placeholder="1-100" className="input-sc" style={field} />
            </label>
            <label style={{ ...label, flex: '1 1 150px' }}>Except
              <input value={exclude} onChange={e => setExclude(e.target.value)} placeholder="14, 37" className="input-sc" style={field} />
            </label>
            <button type="submit" disabled={!source || !include.trim()} className="btn btn-primary btn-sm">
              {slug && !source && !error ? 'Loading…' : 'Use these cards'}
            </button>
          </form>
          {notes.map(n => <div key={n} style={{ marginTop: 10, fontSize: 12.5, color: 'var(--rust)', fontWeight: 600 }}>{n}</div>)}
          {held.map(({ holder, numbers }) => (
            <div key={holder.id} style={{ marginTop: 10, fontSize: 12.5, color: 'var(--rust)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>Already in the draft auction <Link href={`/fb-auctions/${holder.id}`} style={{ color: 'var(--teal)', textDecoration: 'underline' }}>{holder.title}</Link>: {asList(numbers)}</span>
              <button type="button" onClick={() => discardDraft(holder)} disabled={!!busy} className="btn btn-ghost btn-sm">
                {busy === 'discard' ? 'Deleting…' : 'Delete that draft'}
              </button>
            </div>
          ))}
        </section>

        {error && (
          <div role="alert" style={{ padding: '10px 14px', background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)', borderRadius: 8, fontSize: 13, color: 'var(--rust)', fontWeight: 600 }}>
            {error}
          </div>
        )}

        {cards.length > 0 && (
          <>
            <section className="panel-bordered" style={{ padding: '18px 22px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 18, flexWrap: 'wrap', marginBottom: 12 }}>
                <div className="display" style={{ fontSize: 18, color: 'var(--plum)', flex: 1 }}>2. Bids and key cards ({cards.length})</div>
                <label style={label}>Starting bid for every card ($)
                  <input value={bidText} onChange={e => setBidText(e.target.value)} inputMode="decimal" className="input-sc" style={{ ...field, width: 110, display: 'block' }} />
                </label>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 10 }}>
                Star up to {MAX_STARS} key cards to show them large in the highlight image. Type a bid only where it differs.
                {withPhotos.length < cards.length && <strong style={{ color: 'var(--rust)' }}> {cards.length - withPhotos.length} without a photo.</strong>}
                {badBids.length > 0 && <strong style={{ color: 'var(--rust)' }}> Check the bid on: {asList(badBids.map(c => c.number))}.</strong>}
              </div>
              <div style={{ maxHeight: 520, overflowY: 'auto', border: '1px solid var(--rule)', borderRadius: 6 }}>
                {cards.map(c => {
                  const l = listingFor(c);
                  const starred = stars.includes(c.number);
                  return (
                    <div key={c.number} data-card={c.number} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px', borderBottom: '1px solid var(--rule)', background: starred ? 'rgba(229,181,61,0.2)' : undefined }}>
                      <button type="button" aria-label={`Key card ${c.number}`} aria-pressed={starred}
                        disabled={!l.photos?.[0] || (!starred && stars.length >= MAX_STARS)}
                        onClick={() => setStars(s => (starred ? s.filter(n => n !== c.number) : [...s, c.number]))}
                        style={{ fontSize: 22, lineHeight: 1, color: starred ? 'var(--orange)' : 'var(--ink-mute)', opacity: !starred && (stars.length >= MAX_STARS || !l.photos?.[0]) ? 0.3 : 1 }}>
                        {starred ? '★' : '☆'}
                      </button>
                      <div style={{ width: 36, height: 50, flexShrink: 0, border: '1px solid var(--rule)', borderRadius: 3, overflow: 'hidden' }}>
                        {l.photos?.[0] && <Thumb url={l.photos[0]} width={80} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
                      </div>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--plum)' }}>
                        #{c.number} {c.player}
                        <span style={{ marginLeft: 8, fontWeight: 500, fontSize: 12, color: 'var(--ink-mute)' }}>
                          {l.condition_type === 'graded' ? `${l.grading_company} ${l.grade ?? ''}` : l.raw_grade || 'No condition'}
                        </span>
                      </div>
                      <input aria-label={`Starting bid ${c.number}`} value={bidOverrides[c.number] || ''} placeholder={bidText} inputMode="decimal"
                        onChange={e => setBidOverrides(b => ({ ...b, [c.number]: e.target.value }))}
                        className="input-sc" style={{ width: 90, fontSize: 13, padding: '6px 10px' }} />
                      <button type="button" aria-label={`Remove card ${c.number}`} title="Leave this card out"
                        onClick={() => { setCards(cs => cs.filter(x => x.number !== c.number)); setStars(s => s.filter(n => n !== c.number)); }}
                        style={{ color: 'var(--rust)', fontWeight: 700, padding: '0 6px' }}>✕</button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="panel-bordered" style={{ padding: '18px 22px' }}>
              <div className="display" style={{ fontSize: 18, color: 'var(--plum)', marginBottom: 12 }}>3. The post</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
                <label style={label}>Title<input value={title} onChange={e => setTitle(e.target.value)} className="input-sc" style={field} /></label>
                <label style={label}>Overall condition<input value={condition} onChange={e => setCondition(e.target.value)} className="input-sc" style={field} /></label>
                <label style={label}>Template
                  <select value={templateId} onChange={e => { setTemplateId(e.target.value); setPostEdit(null); }} className="input-sc" style={field}>
                    <option value="">None</option>
                    {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
                <label style={label}>Facebook group
                  <select value={groupId} onChange={e => setGroupId(e.target.value)} className="input-sc" style={field}>
                    <option value="">Not chosen</option>
                    {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </label>
              </div>
              <label style={label}>Post text
                <textarea value={postBody} onChange={e => setPostEdit(e.target.value)} rows={Math.min(20, postBody.split('\n').length + 1)}
                  className="input-sc" style={{ ...field, resize: 'vertical' }} />
              </label>
              {postEdit !== null && postEdit !== autoPost && (
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-soft)' }}>
                  You edited this, so changes to the title, bid or cards no longer update it.{' '}
                  <button type="button" onClick={() => setPostEdit(null)} style={{ color: 'var(--teal)', fontWeight: 700, textDecoration: 'underline' }}>Start over from the template</button>
                </div>
              )}
              {sample && (
                <div style={{ marginTop: 12, fontSize: 12.5, color: 'var(--ink-soft)' }}>
                  First comment: <strong style={{ color: 'var(--plum)' }}>{setBreakComment(template?.lot_template, listingFor(sample), 1, bidFor(sample))}</strong>
                </div>
              )}
            </section>

            <section className="panel-bordered" style={{ padding: '18px 22px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
                <div className="display" style={{ fontSize: 18, color: 'var(--plum)', flex: 1 }}>4. Highlight image</div>
                <button type="button" onClick={previewHighlight} disabled={!!busy || withPhotos.length === 0 || highlight?.key === highlightKey} className="btn btn-outline btn-sm">
                  {busy === 'image' ? 'Making it…' : highlight ? 'Update image' : 'Preview image'}
                </button>
              </div>
              {highlight
                ? <img src={highlight.url} alt="Highlight image preview" style={{ display: 'block', width: '100%', maxWidth: 560, margin: '0 auto', border: '1.5px solid var(--plum)', borderRadius: 6, opacity: highlight.key === highlightKey ? 1 : 0.45 }} />
                : <div style={{ fontSize: 12.5, color: 'var(--ink-mute)' }}>It&apos;s made for you when you create the auction. Preview it first if you like.</div>}
              {highlight && highlight.missing > 0 && <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--rust)', fontWeight: 600 }}>{highlight.missing} photo{highlight.missing === 1 ? '' : 's'} could not be loaded.</div>}
            </section>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, alignItems: 'center' }}>
              <Link href="/fb-auctions" className="btn btn-ghost">Cancel</Link>
              <button type="button" onClick={create} disabled={!!busy || badBids.length > 0 || defaultBid === null || !title.trim()} className="btn btn-primary">
                {busy === 'create' ? 'Creating…' : `Create auction (${cards.length} cards) →`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
