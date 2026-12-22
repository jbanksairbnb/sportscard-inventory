'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import AuctionHeader from '@/components/AuctionHeader';
import SCLogo from '@/components/SCLogo';
import { setListingsOwned, type ListingSource } from '@/lib/auctionInventory';
import { cardPhoto, downloadBlob, toClipboardPng, toPostJpeg } from '@/lib/cardImages';
import type { AuctionListing } from '@/lib/fbAuctionText';
import { syncAuctionListings } from '@/lib/listingStatusSync';
import { getSellerStatus } from '@/lib/sellerGuard';
import { photoFileName, postKit, setBreakComment } from '@/lib/setBreak';
import { createClient } from '@/lib/supabase/client';

type Listing = AuctionListing & ListingSource & { photos: string[] | null };
type Lot = { id: string; lot_number: number; listing_id: string | null; starting_bid: number | null; current_bid: number | null; status: 'open' | 'sold' | 'no_sale' | 'paid'; posted_at: string | null; photo_url: string | null; listing: Listing | null };
type Auction = {
  id: string; title: string; status: 'draft' | 'live' | 'ended' | 'settled'; kind: string | null;
  post_url: string | null; post_body: string | null; highlight_url: string | null;
  fb_groups?: { name: string; url: string | null } | null;
  fb_auction_templates?: { lot_template: string | null } | null;
};

const MAIN = -1; // the main post, before the first card
const PACK_AT_ONCE = 4;

export default function PostingPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [userId, setUserId] = useState('');
  const [auction, setAuction] = useState<Auction | null>(null);
  const [lots, setLots] = useState<Lot[]>([]);
  const [at, setAt] = useState(MAIN); // lots.length once every card is posted
  const [postUrl, setPostUrl] = useState('');
  const [postBody, setPostBody] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      const seller = await getSellerStatus(supabase, user.id);
      if (!seller.isFullSeller) { router.replace('/marketplace'); return; }
      const [aucRes, lotRes] = await Promise.all([
        supabase.from('fb_auctions').select('*, fb_groups(name, url), fb_auction_templates(lot_template)').eq('id', id).eq('user_id', user.id).maybeSingle(),
        supabase.from('fb_auction_lots')
          .select('id, lot_number, listing_id, starting_bid, current_bid, status, posted_at, photo_url, listing:listings(id, title, description, year, brand, card_number, player, photos, condition_type, raw_grade, grading_company, grade, source_set_slug, source_card_number, source_row_id)')
          .eq('auction_id', id).order('lot_number'),
      ]);
      const a = aucRes.data as Auction | null;
      if (!a) { router.replace('/fb-auctions'); return; }
      if (a.kind !== 'set_break') { router.replace(`/fb-auctions/${id}`); return; }
      const list = (lotRes.data || []) as unknown as Lot[];
      setUserId(user.id);
      setAuction(a);
      setPostUrl(a.post_url || '');
      setPostBody(a.post_body || '');
      setLots(list);
      setAt(a.status === 'draft' ? MAIN : nextUnposted(list, 0));
      if (lotRes.error) setError(`Could not load the cards: ${lotRes.error.message}`);
    }
    load();
  }, [id, router]);

  // Pictures are made ahead for the next card, so copying is instant.
  const photos = useRef(new Map<string, Promise<Blob | null>>());
  const photoOf = useCallback((lot: Lot): Promise<Blob | null> => {
    let p = photos.current.get(lot.id);
    if (!p) {
      p = commentPhoto(lot);
      photos.current.set(lot.id, p);
    }
    return p;
  }, []);

  // Give every card's picture a plain link, so an assistant can fetch them all
  // without opening each card. Runs once in the background; picks up where it
  // left off if the page is closed part-way.
  const [linking, setLinking] = useState<{ done: number; total: number; failed: number } | null>(null);
  const linkingStarted = useRef(false);
  const unlinked = lots.filter(l => !l.photo_url && l.listing?.photos?.[0]);
  async function makeLinks() {
    const todo = unlinked;
    if (todo.length === 0) return;
    const supabase = createClient();
    let done = 0, failed = 0;
    setLinking({ done, total: todo.length, failed });
    for (let i = 0; i < todo.length; i += PACK_AT_ONCE) {
      await Promise.all(todo.slice(i, i + PACK_AT_ONCE).map(async l => {
        try {
          const made = await commentPhoto(l);
          if (!made) throw new Error('no photo');
          const path = `${userId}/auction-photos/${id}/${l.id}.jpg`;
          const up = await supabase.storage.from('card-images').upload(path, await toPostJpeg(made), { upsert: true, contentType: 'image/jpeg' });
          if (up.error) throw up.error;
          const photo_url = supabase.storage.from('card-images').getPublicUrl(path).data.publicUrl;
          const { error: err } = await supabase.from('fb_auction_lots').update({ photo_url }).eq('id', l.id);
          if (err) throw err;
          setLots(ls => ls.map(x => (x.id === l.id ? { ...x, photo_url } : x)));
          done++;
        } catch { failed++; }
        setLinking({ done, total: todo.length, failed });
      }));
    }
  }
  useEffect(() => {
    if (!userId || lots.length === 0 || linkingStarted.current) return;
    linkingStarted.current = true;
    makeLinks();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, lots.length]);

  const lot: Lot | undefined = lots[at];
  const following = lots[at + 1];
  useEffect(() => {
    let stale = false, url = '';
    setPreview(null);
    setCopied('');
    for (const key of photos.current.keys()) if (key !== lot?.id && key !== following?.id) photos.current.delete(key);
    if (lot) {
      photoOf(lot).then(blob => {
        if (stale || !blob) return;
        url = URL.createObjectURL(blob);
        setPreview(url);
        if (following) photoOf(following);
      });
    }
    return () => { stale = true; if (url) URL.revokeObjectURL(url); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lot?.id, following?.id, photoOf]);

  if (!auction) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><SCLogo size={80} /></div>;

  const commentFor = (l: Lot) => (l.listing ? setBreakComment(auction.fb_auction_templates?.lot_template, l.listing, l.lot_number, l.starting_bid) : '');
  const posted = lots.filter(l => l.posted_at).length;
  const missingLinks = unlinked.length;
  const kit = postKit({
    postBody, highlightUrl: auction.highlight_url,
    comments: lots.map(l => ({ lotNumber: l.lot_number, text: commentFor(l), photoUrl: l.photo_url })),
  });
  const hasPhoto = at === MAIN ? !!auction.highlight_url : !!lot?.listing?.photos?.[0];

  async function copyText(text: string, what = 'text') {
    setError('');
    try { await navigator.clipboard.writeText(text); setCopied(what); }
    catch { setError('The browser blocked copying. Select the text and copy it instead.'); }
  }

  async function currentPhoto(): Promise<Blob> {
    const blob = lot ? await photoOf(lot) : await fetch(auction!.highlight_url!).then(r => (r.ok ? r.blob() : null));
    if (!blob) throw new Error('The photo could not be loaded.');
    return blob;
  }

  async function copyPhoto() {
    setError('');
    try {
      // Handing over the promise keeps Safari's "must be from a click" rule happy.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': currentPhoto().then(toClipboardPng) })]);
      setCopied('photo');
    } catch { setError('Could not copy the photo. Use Download photo instead.'); }
  }

  async function downloadPhoto() {
    setError('');
    try { downloadBlob(await currentPhoto(), lot?.listing ? photoFileName(lot.lot_number, lot.listing) : '000-highlight.jpg'); }
    catch (e) { setError((e as Error).message); }
  }

  async function savePostBody() {
    if (postBody === (auction!.post_body || '')) return;
    const { error: err } = await createClient().from('fb_auctions').update({ post_body: postBody }).eq('id', id);
    if (err) setError(`Could not save the post text: ${err.message}`);
    else setAuction(a => a && { ...a, post_body: postBody });
  }

  async function savePostUrl() {
    const url = postUrl.trim() || null;
    if (url === (auction!.post_url || null)) return;
    const { error: err } = await createClient().from('fb_auctions').update({ post_url: url }).eq('id', id);
    if (err) setError(`Could not save the link: ${err.message}`);
    else setAuction(a => a && { ...a, post_url: url });
  }

  async function goLive() {
    setBusy('live'); setError('');
    try {
      const supabase = createClient();
      const url = postUrl.trim() || null;
      const { error: err } = await supabase.from('fb_auctions').update({ status: 'live', post_url: url }).eq('id', id);
      if (err) throw new Error(err.message);
      setAuction(a => a && { ...a, status: 'live', post_url: url });
      await setListingsOwned(supabase, userId, lots.map(l => l.listing), false);
      await syncAuctionListings(supabase, userId, 'live', lots);
      setAt(nextUnposted(lots, 0));
    } catch (e) {
      setError(`Could not take the auction live: ${(e as Error).message}`);
    }
    setBusy('');
  }

  async function markPosted(l: Lot, on: boolean) {
    setBusy('post'); setError('');
    const posted_at = on ? new Date().toISOString() : null;
    const { error: err } = await createClient().from('fb_auction_lots').update({ posted_at }).eq('id', l.id);
    setBusy('');
    if (err) { setError(`Could not save your place: ${err.message}`); return; }
    setLots(ls => ls.map(x => (x.id === l.id ? { ...x, posted_at } : x)));
    if (on) setAt(nextUnposted(lots.map(x => (x.id === l.id ? { ...x, posted_at } : x)), at + 1));
  }

  async function downloadAll() {
    setError('');
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      const failed: number[] = [];
      zip.file('post.txt', postBody);
      zip.file('comments.txt', lots.map(l => `${l.listing ? photoFileName(l.lot_number, l.listing) : ''}\n${commentFor(l)}`).join('\n\n'));
      if (auction!.highlight_url) {
        const r = await fetch(auction!.highlight_url).catch(() => null);
        if (r?.ok) zip.file('000-highlight.jpg', await r.blob());
      }
      for (let i = 0; i < lots.length; i += PACK_AT_ONCE) {
        setBusy(`Packing ${Math.min(i + PACK_AT_ONCE, lots.length)} of ${lots.length}…`);
        await Promise.all(lots.slice(i, i + PACK_AT_ONCE).map(async l => {
          const blob = await commentPhoto(l);
          if (blob && l.listing) zip.file(photoFileName(l.lot_number, l.listing), blob);
          else failed.push(l.lot_number);
        }));
      }
      downloadBlob(await zip.generateAsync({ type: 'blob' }), `${auction!.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.zip`);
      if (failed.length) setError(`No photo for lot ${failed.sort((a, b) => a - b).join(', ')}.`);
    } catch (e) {
      setError(`Could not pack the photos: ${(e as Error).message}`);
    }
    setBusy('');
  }

  const actions = (text: string) => (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <button type="button" onClick={() => copyText(text)} className="btn btn-primary">{copied === 'text' ? '✓ Text copied' : 'Copy text'}</button>
      <button type="button" onClick={copyPhoto} disabled={!hasPhoto} className="btn btn-primary">{copied === 'photo' ? '✓ Photo copied' : 'Copy photo'}</button>
      <button type="button" onClick={downloadPhoto} disabled={!hasPhoto} className="btn btn-ghost">Download photo</button>
    </div>
  );
  const fbLink = auction.post_url || auction.fb_groups?.url;

  return (
    <div style={{ minHeight: '100vh' }}>
      <AuctionHeader label="Posting">
        <Link href={`/fb-auctions/${id}`} className="btn btn-ghost btn-sm">Manage bids</Link>
      </AuctionHeader>
      <div style={{ maxWidth: 980, margin: '0 auto', padding: '24px 28px 80px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <div className="display" style={{ fontSize: 22, color: 'var(--plum)' }}>{auction.title}</div>
            <div role="status" className="mono" style={{ fontSize: 12, color: 'var(--ink-soft)', fontWeight: 700 }}>
              {auction.status === 'draft' ? 'Main post not up yet' : `${posted} of ${lots.length} comments posted`}
            </div>
          </div>
          {fbLink && <a href={fbLink} target="_blank" rel="noopener noreferrer" className="btn btn-outline btn-sm">Open Facebook ↗</a>}
          <button type="button" onClick={downloadAll} disabled={!!busy} className="btn btn-outline btn-sm">
            {busy.startsWith('Packing') ? busy : 'Download all photos (zip)'}
          </button>
        </div>

        {error && (
          <div role="alert" style={{ padding: '10px 14px', background: 'rgba(197,74,44,0.1)', border: '1.5px solid var(--rust)', borderRadius: 8, fontSize: 13, color: 'var(--rust)', fontWeight: 600 }}>{error}</div>
        )}

        {at === MAIN && (
          <section className="panel-bordered" style={{ padding: '20px 24px', display: 'flex', gap: 22, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 300px' }}>
              {auction.highlight_url
                ? <img src={auction.highlight_url} alt="Highlight image" style={{ width: '100%', border: '1.5px solid var(--plum)', borderRadius: 6 }} />
                : <div style={{ color: 'var(--ink-mute)', fontSize: 13 }}>No highlight image.</div>}
            </div>
            <div style={{ flex: '1 1 380px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="display" style={{ fontSize: 18, color: 'var(--plum)' }}>Main post</div>
              <textarea aria-label="Post text" value={postBody} onChange={e => setPostBody(e.target.value)} onBlur={savePostBody}
                rows={Math.min(18, postBody.split('\n').length + 1)} className="input-sc" style={{ width: '100%', fontSize: 13.5, resize: 'vertical' }} />
              {actions(postBody)}
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)' }}>Link to the Facebook post
                <input value={postUrl} onChange={e => setPostUrl(e.target.value)} onBlur={savePostUrl} placeholder="https://www.facebook.com/groups/…"
                  className="input-sc" style={{ width: '100%', marginTop: 4, fontSize: 13 }} />
              </label>
              {auction.status === 'draft' ? (
                <div>
                  <button type="button" onClick={goLive} disabled={!!busy || lots.length === 0} className="btn btn-primary">{busy === 'live' ? 'Going live…' : 'It’s posted: go live →'}</button>
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-soft)' }}>Going live takes these cards out of your inventory and off the marketplace.</div>
                </div>
              ) : (
                <button type="button" onClick={() => setAt(nextUnposted(lots, 0))} className="btn btn-outline" style={{ alignSelf: 'flex-start' }}>On to the cards →</button>
              )}
            </div>
          </section>
        )}

        {lot && (
          <section className="panel-bordered" data-lot={lot.lot_number} style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ height: 420, display: 'grid', placeItems: 'center', background: 'var(--paper)', border: '1.5px solid var(--rule)', borderRadius: 6 }}>
              {lot.photo_url || preview
                ? <img src={lot.photo_url || preview!} alt={`Lot ${lot.lot_number}`} style={{ maxWidth: '100%', maxHeight: 416, objectFit: 'contain' }} />
                : <span style={{ color: 'var(--ink-mute)', fontSize: 13 }}>{hasPhoto ? 'Loading photo…' : 'This card has no photo.'}</span>}
            </div>
            <div data-comment style={{ fontSize: 18, fontWeight: 700, color: 'var(--plum)', userSelect: 'all' }}>{commentFor(lot) || 'The listing for this card is gone.'}</div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              {actions(commentFor(lot))}
              <div style={{ flex: 1 }} />
              {lot.posted_at
                ? <button type="button" onClick={() => markPosted(lot, false)} disabled={!!busy} className="btn btn-ghost">Mark not posted</button>
                : <button type="button" onClick={() => markPosted(lot, true)} disabled={!!busy || auction.status === 'draft'} className="btn btn-primary">Posted, next →</button>}
            </div>
            {auction.status === 'draft' && <div style={{ fontSize: 12.5, color: 'var(--rust)', fontWeight: 600 }}>Put up the main post first, then go live.</div>}
          </section>
        )}

        {at >= lots.length && lots.length > 0 && (
          <section className="panel-bordered" style={{ padding: '28px', textAlign: 'center' }}>
            <div className="display" style={{ fontSize: 20, color: 'var(--plum)', marginBottom: 12 }}>Every card is posted</div>
            <Link href={`/fb-auctions/${id}`} className="btn btn-primary">Manage bids →</Link>
          </section>
        )}

        <nav aria-label="Cards" style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          <Jump on={at === MAIN} done={auction.status !== 'draft'} onClick={() => setAt(MAIN)}>Post</Jump>
          {lots.map((l, i) => (
            <Jump key={l.id} on={i === at} done={!!l.posted_at} onClick={() => setAt(i)}>{l.lot_number}</Jump>
          ))}
        </nav>

        <section className="panel-bordered" style={{ padding: '16px 20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <div className="display" style={{ fontSize: 16, color: 'var(--plum)' }}>Post kit</div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
                {linking && linking.done + linking.failed < linking.total
                  ? `Preparing photo links: ${linking.done} of ${linking.total}. Keep this page open.`
                  : missingLinks > 0
                    ? `${missingLinks} photo link${missingLinks === 1 ? '' : 's'} could not be made.`
                    : 'Ready. Every text and photo link in order, for Muse or another assistant.'}
              </div>
            </div>
            {linking && linking.failed > 0 && linking.done + linking.failed === linking.total && missingLinks > 0 && (
              <button type="button" onClick={makeLinks} className="btn btn-outline btn-sm">Try again</button>
            )}
            <button type="button" disabled={missingLinks > 0} className="btn btn-primary btn-sm"
              onClick={() => copyText(kit, 'kit')}>{copied === 'kit' ? '✓ Kit copied' : 'Copy post kit'}</button>
          </div>
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700, color: 'var(--teal)' }}>Show post kit</summary>
            <pre data-kit style={{ marginTop: 8, padding: 12, maxHeight: 420, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'var(--paper)', border: '1px solid var(--rule)', borderRadius: 6 }}>{kit}</pre>
          </details>
        </section>
      </div>
    </div>
  );
}

// A stored picture if there is one, otherwise made fresh from the card's scans.
async function commentPhoto(lot: Lot): Promise<Blob | null> {
  if (lot.photo_url) {
    const r = await fetch(lot.photo_url).catch(() => null);
    if (r?.ok) return r.blob();
  }
  return cardPhoto(lot.listing?.photos, window.localStorage.getItem('sc-collage-bg') || '#ffffff');
}

// First unposted card from `from` on, wrapping round to any skipped earlier.
function nextUnposted(lots: Lot[], from: number): number {
  const later = lots.findIndex((l, i) => i >= from && !l.posted_at);
  if (later >= 0) return later;
  const earlier = lots.findIndex(l => !l.posted_at);
  return earlier >= 0 ? earlier : lots.length;
}

function Jump({ on, done, onClick, children }: { on: boolean; done: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-current={on || undefined} className="mono"
      style={{
        minWidth: 38, padding: '6px 7px', borderRadius: 6, fontSize: 11.5, fontWeight: 700,
        border: `1.5px solid ${on ? 'var(--orange)' : done ? 'var(--teal)' : 'var(--rule)'}`,
        background: on ? 'var(--orange)' : done ? 'rgba(45,122,110,0.15)' : 'var(--paper)',
        color: on ? 'var(--cream)' : done ? 'var(--teal)' : 'var(--ink-soft)',
      }}>
      {children}
    </button>
  );
}
