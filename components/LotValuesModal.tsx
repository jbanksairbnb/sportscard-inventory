'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { imageToPayload } from '@/lib/compImport';
import type { ExtractedComp } from '@/lib/ai/comp-extraction';
import { computeValueStats, fmtUsd, parseSales, salesToCsv } from '@/lib/lotValueReport';

// Seller editor for a lot's "Recent values" picture. Paste sold comps (CSV or
// JSON — e.g. what a Card Ladder export or an assistant produced) or read a
// Card Ladder screenshot; Save stores them on the lot. The picture itself is
// drawn on request with the lot's live high bid, so there's nothing to redo
// when bids change — only when you want fresher comps.

const EXAMPLE = `Date,Price,Grade,Title,Venue,URL
2026-11-28,275.00,EX,1963 Topps #540 Roberto Clemente EX,eBay,https://www.ebay.com/itm/...
2026-12-14,835.00,PSA 7,1963 Topps #540 Roberto Clemente PSA 7,eBay,`;

const today = () => new Date().toISOString().slice(0, 10);

export default function LotValuesModal({ lotId, userId, title, currentBid, onClose, onSaved }: {
  lotId: string;
  userId: string;
  title: string;
  currentBid: number | null;
  onClose: () => void;
  onSaved: (hasReport: boolean) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState('');
  const [sourceLabel, setSourceLabel] = useState('Card Ladder (eBay)');
  const [pulledAt, setPulledAt] = useState(today());
  const [tags, setTags] = useState('');
  const [exists, setExists] = useState(false);
  const [handle, setHandle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [previewKey, setPreviewKey] = useState<number | null>(null);

  useEffect(() => {
    const supabase = createClient();
    (async () => {
      const [rep, prof] = await Promise.all([
        supabase.from('fb_lot_value_reports').select('sales, source_label, pulled_at, tags').eq('lot_id', lotId).maybeSingle(),
        supabase.from('user_profiles').select('handle').eq('user_id', userId).maybeSingle(),
      ]);
      if (rep.error) setMsg({ kind: 'error', text: `Recent values aren't set up in the database yet (${rep.error.message}).` });
      if (rep.data) {
        setExists(true);
        setText(salesToCsv(rep.data.sales || []));
        setSourceLabel(rep.data.source_label || '');
        setPulledAt(rep.data.pulled_at || today());
        setTags(rep.data.tags || '');
        setPreviewKey(Date.now());
      }
      setHandle((prof.data?.handle as string) || null);
      setLoading(false);
    })();
  }, [lotId, userId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const parsed = useMemo(() => (text.trim() ? parseSales(text) : null), [text]);
  const stats = useMemo(
    () => (parsed && parsed.sales.length ? computeValueStats(parsed.sales, currentBid, pulledAt > today() ? pulledAt : today()) : null),
    [parsed, currentBid, pulledAt],
  );
  const imageUrl = handle ? `/seller/${encodeURIComponent(handle)}/auctions/values/${lotId}` : null;

  async function readScreenshot(file: File) {
    setBusy(true);
    setMsg(null);
    try {
      const payload = await imageToPayload(file);
      const res = await fetch('/api/research/extract-comps', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Import failed (${res.status})`);
      const comps = ((json.comps || []) as ExtractedComp[]).filter(c => c.price !== null && c.sale_date);
      if (!comps.length) { setMsg({ kind: 'warn', text: 'No dated, priced sales found in that image. Try a tighter crop of the results list.' }); return; }
      const rows = comps.map(c => ({
        date: c.sale_date!, price: c.price!,
        grade: c.grade_company && c.grade_value ? `${c.grade_company} ${c.grade_value}` : null,
        graded: !!(c.grade_company && c.grade_value),
        title: c.title || null, venue: c.venue || null, url: null,
      }));
      const existing = parsed?.sales || [];
      setText(salesToCsv([...existing, ...rows]));
      setMsg({ kind: 'ok', text: `Added ${rows.length} sale${rows.length === 1 ? '' : 's'} from the screenshot. Check them, then Save.` + (json.notes ? ` Note: ${json.notes}` : '') });
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : 'Import failed' });
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!parsed || parsed.sales.length === 0) { setMsg({ kind: 'error', text: 'Add at least one sale first.' }); return; }
    setBusy(true);
    setMsg(null);
    const supabase = createClient();
    const { error } = await supabase.from('fb_lot_value_reports').upsert({
      lot_id: lotId, user_id: userId, sales: parsed.sales,
      source_label: sourceLabel.trim() || null, pulled_at: pulledAt || null, tags: tags.trim() || null,
      updated_at: new Date().toISOString(),
    });
    setBusy(false);
    if (error) { setMsg({ kind: 'error', text: error.message }); return; }
    setExists(true);
    setText(salesToCsv(parsed.sales));
    setPreviewKey(Date.now());
    setMsg({ kind: 'ok', text: `Saved ${parsed.sales.length} sales. Bidders now see a “Recent sold values” button on this lot.` });
    onSaved(true);
  }

  async function remove() {
    if (!confirm('Remove recent values from this lot? Bidders will no longer see the button.')) return;
    setBusy(true);
    const { error } = await createClient().from('fb_lot_value_reports').delete().eq('lot_id', lotId);
    setBusy(false);
    if (error) { setMsg({ kind: 'error', text: error.message }); return; }
    setExists(false);
    setPreviewKey(null);
    setMsg({ kind: 'ok', text: 'Removed.' });
    onSaved(false);
  }

  const msgColor = msg?.kind === 'error' ? 'var(--rust)' : msg?.kind === 'warn' ? 'var(--orange-deep)' : 'var(--teal-deep)';

  return (
    <div role="dialog" aria-label={`Recent values — ${title}`} onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(20,10,26,0.7)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: 16, overflowY: 'auto' }}>
      <div className="panel-bordered" onClick={e => e.stopPropagation()}
        style={{ width: 'min(980px, 100%)', padding: 20, background: 'var(--paper)', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
          <div>
            <div className="eyebrow" style={{ color: 'var(--orange)' }}>Recent values</div>
            <h2 className="display" style={{ margin: 0, fontSize: 20, color: 'var(--plum)' }}>{title}</h2>
          </div>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm" aria-label="Close">✕</button>
        </div>

        {loading ? <p style={{ color: 'var(--ink-mute)' }}>Loading…</p> : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 18, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="input-label">Sold comps — paste CSV or JSON (one row per sale)</label>
              <textarea value={text} onChange={e => setText(e.target.value)} rows={12} placeholder={EXAMPLE}
                className="input-sc mono" style={{ width: '100%', fontSize: 12, resize: 'vertical' }} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label className="btn btn-outline btn-sm" style={{ cursor: busy ? 'wait' : 'pointer' }}>
                  📷 Read a Card Ladder screenshot
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy}
                    onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readScreenshot(f); }} />
                </label>
                {text && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setText('')}>Clear</button>}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="input-label">Source shown on image</label>
                  <input className="input-sc" style={{ width: '100%' }} value={sourceLabel} onChange={e => setSourceLabel(e.target.value)} placeholder="Card Ladder (eBay)" />
                </div>
                <div>
                  <label className="input-label">Comps pulled on</label>
                  <input type="date" className="input-sc" style={{ width: '100%' }} value={pulledAt} onChange={e => setPulledAt(e.target.value)} />
                </div>
              </div>
              <div>
                <label className="input-label">Extra tags (optional, comma-separated, up to 3)</label>
                <input className="input-sc" style={{ width: '100%' }} value={tags} onChange={e => setTags(e.target.value)} placeholder="High Number, Pirates HOF" />
              </div>

              {parsed && (
                <div style={{ fontSize: 12.5, color: 'var(--ink-soft)', background: 'var(--cream)', border: '1.5px solid var(--rule)', borderRadius: 10, padding: '8px 12px' }}>
                  <strong>{parsed.sales.length}</strong> sales read
                  {' '}({parsed.sales.filter(s => !s.graded).length} raw, {parsed.sales.filter(s => s.graded).length} graded).
                  {stats && stats.recentAvg !== null && <> Recent avg <strong>{fmtUsd(stats.recentAvg)}</strong>.</>}
                  {stats?.all && <> 12-mo avg <strong>{fmtUsd(stats.all.avg)}</strong> over {stats.all.count}.</>}
                  {stats && stats.raw.length === 0 && <> No raw sales in the last 12 months — the chart will be empty.</>}
                  {parsed.errors.length > 0 && (
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: 'var(--rust)' }}>
                      {parsed.errors.slice(0, 6).map(e => <li key={e}>{e}</li>)}
                      {parsed.errors.length > 6 && <li>…and {parsed.errors.length - 6} more</li>}
                    </ul>
                  )}
                </div>
              )}

              {msg && <div style={{ fontSize: 13, color: msgColor, fontWeight: 600 }}>{msg.text}</div>}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" onClick={save} disabled={busy || !parsed?.sales.length}>
                  {busy ? 'Working…' : exists ? 'Save changes' : 'Save'}
                </button>
                {exists && <button type="button" className="btn btn-ghost btn-sm" onClick={remove} disabled={busy}>Remove</button>}
              </div>
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--ink-mute)' }}>
                Grades like PSA 6 or SGC 4.5 count as graded context; anything else (EX, VG-EX…) is a raw comp.
                The current bid on the image updates by itself about once a minute.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label className="input-label">Image bidders see</label>
              {previewKey && imageUrl ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img key={previewKey} src={`${imageUrl}?t=${previewKey}`} alt="Recent values preview"
                    style={{ width: '100%', borderRadius: 12, border: '2px solid var(--plum)', background: 'var(--cream)' }} />
                  <a href={imageUrl} target="_blank" rel="noopener noreferrer" className="btn btn-outline btn-sm" style={{ justifyContent: 'center' }}>
                    Open full size ↗
                  </a>
                </>
              ) : (
                <div style={{ aspectRatio: '4 / 5', borderRadius: 12, border: '2px dashed var(--rule)', display: 'grid', placeItems: 'center', color: 'var(--ink-mute)', fontSize: 13, padding: 20, textAlign: 'center' }}>
                  {handle ? 'Save to see the image.' : 'Set a seller handle on your profile to publish this image.'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
