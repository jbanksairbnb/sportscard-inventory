'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AuctionHeader from '@/components/AuctionHeader';
import SCLogo from '@/components/SCLogo';
import Thumb from '@/components/Thumb';
import { bidsToLike, bidTime, deadline, leadingBid, timeLeft, viewOf, type ToLike } from '@/lib/bidClock';
import { closeAsWon, endWithoutBids, loadDesk, markLiked, markWinnerTold, needsTelling, recordBid, type Desk, type DeskAuction, type DeskLot } from '@/lib/bidDesk';
import { getSellerStatus } from '@/lib/sellerGuard';
import { createClient } from '@/lib/supabase/client';

type Tab = 'ready' | 'like' | 'tell' | 'soon' | 'active' | 'none' | 'sold';
const TABS: { key: Tab; label: string; empty: string }[] = [
  { key: 'ready', label: 'Ready to close', empty: 'Nothing has passed 24 hours yet.' },
  { key: 'like', label: 'Bids to like', empty: 'Every beaten bid has been liked.' },
  { key: 'tell', label: 'Tell winners', empty: 'Every winner has been told.' },
  { key: 'soon', label: 'Closing soon', empty: 'Nothing closes in the next 4 hours.' },
  { key: 'active', label: 'Active', empty: 'No other cards have bids.' },
  { key: 'none', label: 'No bids', empty: 'Every open card has a bid.' },
  { key: 'sold', label: 'Sold', empty: 'Nothing sold yet in these auctions.' },
];

type Row = { lot: DeskLot; auction: DeskAuction; end: number | null; like?: ToLike };

const money = (n: number | null) => (n === null ? '—' : `$${Number(n) % 1 === 0 ? Number(n) : Number(n).toFixed(2)}`);
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function cardName(l: DeskLot): string {
  const c = l.listing;
  return [c?.year, c?.brand, c?.card_number && `#${c.card_number}`, c?.player].filter(Boolean).join(' ') || c?.title || 'Listing missing';
}

export default function BidDeskPage() {
  const router = useRouter();
  const [userId, setUserId] = useState('');
  const [desk, setDesk] = useState<Desk | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<Tab>('ready');
  const [auctionId, setAuctionId] = useState(''); // filter; also the auction a bid is recorded in
  const [lotNo, setLotNo] = useState('');
  const [bidder, setBidder] = useState('');
  const [amount, setAmount] = useState('');
  const [at, setAt] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  const [loadError, setLoadError] = useState('');
  const bidderInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async (uid: string) => {
    try {
      const d = await loadDesk(createClient(), uid);
      setDesk(d);
      setNow(Date.now());
      setLoadError('');
    } catch (e) { setLoadError(`Could not load the bids: ${(e as Error).message}`); }
  }, []);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }
      const seller = await getSellerStatus(supabase, user.id);
      if (!seller.isFullSeller) { router.replace('/marketplace'); return; }
      setUserId(user.id);
      await refresh(user.id);
    }
    load();
  }, [router, refresh]);

  // Keep the clocks moving, and pick up bids entered elsewhere.
  useEffect(() => {
    if (!userId) return;
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    const reload = setInterval(() => refresh(userId), 5 * 60_000);
    return () => { clearInterval(tick); clearInterval(reload); };
  }, [userId, refresh]);

  const lists = useMemo(() => {
    const out: Record<Tab, Row[]> = { ready: [], like: [], tell: [], soon: [], active: [], none: [], sold: [] };
    if (!desk) return out;
    const auctions = new Map(desk.auctions.map(a => [a.id, a]));
    for (const lot of desk.lots) {
      const auction = auctions.get(lot.auction_id);
      if (!auction || (auctionId && auction.id !== auctionId)) continue;
      const events = desk.events.get(lot.id) ?? [];
      const row: Row = { lot, auction, end: deadline(lot, events) };
      const view = viewOf(lot, events, now);
      if (view !== 'unsold') out[view].push(row);
      if (needsTelling(lot)) out.tell.push(row);
      for (const like of bidsToLike(lot, events)) out.like.push({ ...row, like });
    }
    const soonest = (a: Row, b: Row) => (a.end ?? Infinity) - (b.end ?? Infinity);
    out.ready.sort(soonest); out.soon.sort(soonest); out.active.sort(soonest);
    return out;
  }, [desk, now, auctionId]);

  async function run(key: string, work: () => Promise<{ ok: boolean; message: string }>): Promise<boolean> {
    setBusy(key); setNote(null);
    let result: { ok: boolean; message: string };
    try { result = await work(); } catch (e) { result = { ok: false, message: `Not saved: ${(e as Error).message}` }; }
    await refresh(userId);
    setNote(result);
    setBusy('');
    return result.ok;
  }

  async function submitBid(e: React.FormEvent) {
    e.preventDefault();
    const lot = desk?.lots.find(l => l.auction_id === auctionId && String(l.lot_number) === lotNo.trim());
    if (!auctionId) { setNote({ ok: false, message: 'Choose the auction.' }); return; }
    if (!lot) { setNote({ ok: false, message: 'There is no lot with that number in this auction.' }); return; }
    const saved = await run('bid', () => recordBid(createClient(), userId, lot.id, {
      amount: /^\s*\$?\s*\d+(\.\d{1,2})?\s*$/.test(amount) ? Number(amount.replace(/[^0-9.]/g, '')) : NaN,
      bidder, at: at ? new Date(at).getTime() : NaN,
    }));
    if (saved) { setLotNo(''); setBidder(''); setAmount(''); setAt(''); }
  }

  if (!desk) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        {loadError ? <div role="alert" style={{ color: 'var(--rust)', fontWeight: 600 }}>{loadError}</div> : <SCLogo size={80} />}
      </div>
    );
  }

  const rows = lists[tab];
  const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)', display: 'block' };
  const field: React.CSSProperties = { width: '100%', marginTop: 4, fontSize: 14 };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const chosen = desk.auctions.find(a => a.id === auctionId);
  const lotForForm = desk.lots.find(l => l.auction_id === auctionId && String(l.lot_number) === lotNo.trim());

  return (
    <div style={{ minHeight: '100vh' }}>
      <AuctionHeader label="Bid Desk">
        <Link href="/fb-auctions/invoices" className="btn btn-ghost btn-sm">Invoices</Link>
      </AuctionHeader>
      <div style={{ maxWidth: 1180, margin: '0 auto', padding: '24px 28px 80px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <section className="panel-bordered" style={{ padding: '16px 20px' }}>
          <form onSubmit={submitBid} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ ...label, flex: '3 1 240px' }}>Auction
              <select value={auctionId} onChange={e => setAuctionId(e.target.value)} className="input-sc" style={field}>
                <option value="">All auctions</option>
                {desk.auctions.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}
              </select>
            </label>
            <label style={{ ...label, flex: '0 1 80px' }}>Lot
              <input value={lotNo} onChange={e => setLotNo(e.target.value)} inputMode="numeric" className="input-sc" style={field} />
            </label>
            <label style={{ ...label, flex: '2 1 160px' }}>Bidder
              <input ref={bidderInput} value={bidder} onChange={e => setBidder(e.target.value)} placeholder="Name on Facebook" className="input-sc" style={field} />
            </label>
            <label style={{ ...label, flex: '0 1 100px' }}>Bid ($)
              <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" className="input-sc" style={field} />
            </label>
            <label style={{ ...label, flex: '1 1 200px' }}>Time on Facebook
              <input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} className="input-sc" style={field} />
            </label>
            <button type="submit" disabled={!!busy} className="btn btn-primary btn-sm">{busy === 'bid' ? 'Saving…' : 'Record bid'}</button>
          </form>
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ink-mute)' }}>
            {lotForForm ? <strong style={{ color: 'var(--plum)' }}>{cardName(lotForForm)}, high bid {money(lotForForm.current_bid)}{lotForForm.bidder_name ? ` by ${lotForForm.bidder_name}` : ''}. </strong> : null}
            Times are in {zone}.
          </div>
        </section>

        {(note || loadError) && (
          <div role="status" style={{
            padding: '10px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600,
            color: note?.ok && !loadError ? 'var(--teal)' : 'var(--rust)',
            border: `1.5px solid ${note?.ok && !loadError ? 'var(--teal)' : 'var(--rust)'}`,
            background: note?.ok && !loadError ? 'rgba(45,122,110,0.1)' : 'rgba(197,74,44,0.1)',
          }}>{loadError || note?.message}</div>
        )}

        <div role="tablist" aria-label="Views" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {TABS.map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={`btn btn-sm ${tab === t.key ? 'btn-primary' : 'btn-ghost'}`}>
              {t.label} ({lists[t.key].length})
            </button>
          ))}
        </div>

        {tab === 'none' && chosen && rows.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button type="button" disabled={!!busy} className="btn btn-outline btn-sm"
              onClick={() => {
                if (!confirm(`End the ${rows.length} cards in "${chosen.title}" that have no bids? They go back into your inventory.`)) return;
                run('end', async () => ({ ok: true, message: `${await endWithoutBids(createClient(), userId, chosen)} cards ended with no bids.` }));
              }}>
              {busy === 'end' ? 'Ending…' : `End ${rows.length} with no bids`}
            </button>
            <span style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>They go back into your inventory.</span>
          </div>
        )}
        {tab === 'none' && !chosen && rows.length > 0 && (
          <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Choose an auction above to end its cards with no bids.</div>
        )}

        <section className="panel-bordered" style={{ padding: 0, overflow: 'hidden' }}>
          {rows.length === 0 && <div style={{ padding: 24, textAlign: 'center', color: 'var(--ink-mute)', fontSize: 13.5 }}>{TABS.find(t => t.key === tab)!.empty}</div>}
          {rows.map(({ lot, auction, end, like }) => {
            const lead = leadingBid(lot, desk.events.get(lot.id) ?? []);
            const link = lot.comment_url || auction.post_url;
            return (
              <div key={lot.id + (like?.eventIds[0] ?? '')} data-lot={lot.lot_number}
                style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '10px 16px', borderBottom: '1px solid var(--rule)', flexWrap: 'wrap' }}>
                <div style={{ width: 36, height: 50, flexShrink: 0, border: '1px solid var(--rule)', borderRadius: 3, overflow: 'hidden' }}>
                  {lot.listing?.photos?.[0] && <Thumb url={lot.listing.photos[0]} width={80} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
                </div>
                <div style={{ flex: '2 1 260px', minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--plum)' }}>Lot {lot.lot_number}: {cardName(lot)}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-mute)' }}>
                    <Link href={`/fb-auctions/${auction.id}`} style={{ color: 'inherit' }}>{auction.title}</Link>
                  </div>
                </div>
                <div style={{ flex: '1 1 200px', fontSize: 13 }}>
                  {like ? (
                    <>
                      <div style={{ fontWeight: 700 }}>{like.bidder}: {money(like.amount)}</div>
                      <div style={{ fontSize: 12, color: 'var(--ink-mute)' }}>{when(like.at)}. High bid now {money(lot.current_bid)}</div>
                    </>
                  ) : lot.current_bid === null ? (
                    <div style={{ color: 'var(--ink-mute)' }}>Starts at {money(lot.starting_bid)}</div>
                  ) : (
                    <>
                      <div style={{ fontWeight: 700 }}>{money(lot.current_bid)} {lot.bidder_name || 'No name'}</div>
                      <div style={{ fontSize: 12, color: 'var(--ink-mute)' }}>
                        {lead ? `${when(bidTime(lead))}${lead.bid_at ? '' : ' (time entered, not Facebook time)'}` : 'No bid time recorded'}
                      </div>
                    </>
                  )}
                </div>
                {!like && lot.status === 'open' && end !== null && (
                  <div style={{ flex: '0 1 140px', fontSize: 12.5, fontWeight: 700, color: end <= now ? 'var(--rust)' : 'var(--teal)' }}>{timeLeft(end - now)}</div>
                )}
                <div style={{ display: 'flex', gap: 8, marginLeft: 'auto', flexWrap: 'wrap' }}>
                  {link && <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">Facebook ↗</a>}
                  {like && (
                    <button type="button" disabled={!!busy} className="btn btn-primary btn-sm"
                      onClick={() => run(like.eventIds[0], async () => { await markLiked(createClient(), like.eventIds); return { ok: true, message: `Lot ${lot.lot_number}: ${like.bidder}'s bid marked as liked.` }; })}>
                      Liked
                    </button>
                  )}
                  {tab === 'tell' && (
                    <button type="button" disabled={!!busy} className="btn btn-primary btn-sm"
                      onClick={() => run(lot.id, async () => { await markWinnerTold(createClient(), lot.id); return { ok: true, message: `Lot ${lot.lot_number}: winner told.` }; })}>
                      Winner told
                    </button>
                  )}
                  {!like && lot.status === 'open' && (
                    <button type="button" className="btn btn-outline btn-sm"
                      onClick={() => { setAuctionId(auction.id); setLotNo(String(lot.lot_number)); setNote(null); window.scrollTo({ top: 0 }); bidderInput.current?.focus(); }}>
                      Add bid
                    </button>
                  )}
                  {tab === 'ready' && (
                    <button type="button" disabled={!!busy} className="btn btn-primary btn-sm"
                      onClick={() => run(lot.id, () => closeAsWon(createClient(), userId, lot.id))}>
                      {busy === lot.id ? 'Closing…' : 'No later bids: close'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}
