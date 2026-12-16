import type React from 'react';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeValueStats, fmtMonth, fmtUsd, type ValueSale, type ValueStats } from './lotValueReport.ts';

// The "Recent values" picture for one auction lot, drawn with next/og (satori)
// in the site's retro palette. Pure layout: the route hands it the lot, the
// saved comps and the LIVE high bid, so the picture is always current.

export const VALUE_IMAGE_SIZE = { width: 1080, height: 1350 };

const PLUM = '#3d1f4a';
const PLUM_DEEP = '#2a1434';
const ORANGE = '#e8742c';
const MUSTARD = '#e5b53d';
const TEAL = '#2d7a6e';
const TEAL_DEEP = '#1f5a50';
const CREAM = '#f5e9d0';
const CREAM_WARM = '#ecdbb8';
const PAPER = '#f8ecd0';
const INK_SOFT = '#4a2d5a';
const INK_MUTE = '#7a5f8a';
const RULE = '#d9c49b';

export type ValueImageInput = {
  title: string;               // "1963 Topps #540 Roberto Clemente"
  chips: string[];             // ["Raw EX+", "Lot 12"]
  photo: string | null;        // data: URL (PNG/JPEG) or null
  sales: ValueSale[];
  bid: number | null;
  startingBid: number | null;
  status: 'open' | 'sold' | 'no_sale' | 'paid';
  sourceLabel: string | null;  // "Card Ladder (eBay)"
  pulledAt: string | null;     // YYYY-MM-DD the comps were pulled
  now: Date;
  sellerName: string;
};

export async function loadValueImageFonts() {
  const dir = join(process.cwd(), 'assets', 'fonts');
  const [slab, sans, sansBold] = await Promise.all([
    readFile(join(dir, 'AlfaSlabOne-400.woff')),
    readFile(join(dir, 'DMSans-400.woff')),
    readFile(join(dir, 'DMSans-700.woff')),
  ]);
  return [
    { name: 'Alfa Slab One', data: slab, weight: 400 as const, style: 'normal' as const },
    { name: 'DM Sans', data: sans, weight: 400 as const, style: 'normal' as const },
    { name: 'DM Sans', data: sansBold, weight: 700 as const, style: 'normal' as const },
  ];
}

const SLAB = 'Alfa Slab One';

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function bidTimestamp(d: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short',
  }).format(d);
}

export function ValueImage(input: ValueImageInput) {
  const st = computeValueStats(input.sales, input.bid, input.pulledAt && input.pulledAt > isoDay(input.now) ? input.pulledAt : isoDay(input.now));
  const sold = input.status === 'sold' || input.status === 'paid';
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: PAPER, fontFamily: 'DM Sans', color: PLUM }}>
      <Header input={input} />
      <div style={{ display: 'flex', padding: '34px 48px 0 56px', gap: 34 }}>
        <CardPhoto photo={input.photo} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <BidHero st={st} input={input} sold={sold} />
          <div style={{ display: 'flex', gap: 16 }}>
            <Tile
              label={`Recent avg · last ${st.recentCount}`}
              value={st.recentAvg !== null ? fmtUsd(st.recentAvg) : '—'}
              note={st.recentCount ? 'raw sales' : 'no raw sales yet'}
              accent={ORANGE}
            />
            <Tile
              label="12-month avg"
              value={st.all ? fmtUsd(st.all.avg) : '—'}
              note={st.all ? `${st.all.count} sales · ${fmtUsd(st.all.min)}–${fmtUsd(st.all.max)}` : '—'}
              accent={MUSTARD}
            />
          </div>
          <GradedStrip st={st} />
        </div>
      </div>
      <Chart st={st} sold={sold} />
      <Footer input={input} />
    </div>
  );
}

function Header({ input }: { input: ValueImageInput }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', flexDirection: 'column', background: PLUM, padding: '34px 48px 30px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, color: MUSTARD, fontSize: 22, fontWeight: 700, letterSpacing: 4 }}>
          <div style={{ display: 'flex', width: 14, height: 14, borderRadius: 7, background: ORANGE }} />
          SPORTS COLLECTIVE · RECENT VALUES
        </div>
        <div style={{ display: 'flex', fontFamily: SLAB, fontSize: input.title.length > 34 ? 50 : 60, color: CREAM, lineHeight: 1.08, marginTop: 14 }}>
          {input.title}
        </div>
        {input.chips.length > 0 && (
          <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
            {input.chips.map((c, i) => (
              <div key={c} style={{
                display: 'flex', padding: '7px 18px', borderRadius: 100, fontSize: 22, fontWeight: 700,
                background: i === 0 ? ORANGE : 'transparent', color: i === 0 ? CREAM : CREAM_WARM,
                border: `2px solid ${i === 0 ? ORANGE : 'rgba(245,233,208,0.45)'}`,
              }}>{c}</div>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', height: 10 }}>
        <div style={{ flex: 1, background: ORANGE }} />
        <div style={{ flex: 1, background: MUSTARD }} />
        <div style={{ flex: 1, background: TEAL }} />
      </div>
    </div>
  );
}

function CardPhoto({ photo }: { photo: string | null }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 322 }}>
      <div style={{
        display: 'flex', width: 322, height: 430, background: '#fffaf0', border: `4px solid ${PLUM}`, borderRadius: 18,
        padding: 14, transform: 'rotate(-2.5deg)', boxShadow: `10px 12px 0 ${CREAM_WARM}`,
        alignItems: 'center', justifyContent: 'center',
      }}>
        {photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }} />
        ) : (
          <div style={{ display: 'flex', color: INK_MUTE, fontSize: 24 }}>No photo</div>
        )}
      </div>
      <div style={{ display: 'flex', marginTop: 20, fontSize: 19, color: INK_MUTE, fontWeight: 700, letterSpacing: 2 }}>
        THE CARD IN THIS LOT
      </div>
    </div>
  );
}

function BidHero({ st, input, sold }: { st: ValueStats; input: ValueImageInput; sold: boolean }) {
  const gap = st.bidVsRecent;
  const below = gap !== null && gap < -0.03;
  const above = gap !== null && gap > 0.03;
  const bg = st.bid === null ? INK_SOFT : below ? TEAL : PLUM;
  const label = sold ? 'WINNING BID' : st.bid === null ? 'OPENING BID' : 'CURRENT HIGH BID';
  const value = st.bid !== null ? fmtUsd(st.bid, true) : input.startingBid !== null ? fmtUsd(input.startingBid, true) : 'No bids yet';
  const badge = gap === null
    ? (st.bid === null ? 'Be the first bidder' : null)
    : below ? `${Math.round(-gap * 100)}% BELOW recent comps`
      : above ? `${Math.round(gap * 100)}% above recent comps`
        : 'Right at recent comps';
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', background: bg, borderRadius: 22, padding: '22px 28px 24px',
      border: `4px solid ${PLUM_DEEP}`, boxShadow: `0 6px 0 ${PLUM_DEEP}`, color: CREAM,
    }}>
      <div style={{ display: 'flex', fontSize: 20, fontWeight: 700, letterSpacing: 3, color: 'rgba(245,233,208,0.85)' }}>{label}</div>
      <div style={{ display: 'flex', fontFamily: SLAB, fontSize: 86, lineHeight: 1.05, marginTop: 4 }}>{value}</div>
      {badge && (
        <div style={{ display: 'flex', marginTop: 10 }}>
          <div style={{ display: 'flex', background: MUSTARD, color: PLUM_DEEP, fontWeight: 700, fontSize: 22, padding: '6px 16px', borderRadius: 100 }}>
            {(below || above) && <Arrow up={above} />}{badge}
          </div>
        </div>
      )}
    </div>
  );
}

// An SVG, not a glyph: the bundled fonts have no arrow characters.
function Arrow({ up }: { up: boolean }) {
  return (
    <svg width={18} height={14} viewBox="0 0 18 14" style={{ marginRight: 10, alignSelf: 'center' }}>
      <polygon points={up ? '9,0 18,14 0,14' : '0,0 18,0 9,14'} fill={PLUM_DEEP} />
    </svg>
  );
}

function Tile({ label, value, note, accent }: { label: string; value: string; note: string; accent: string }) {
  return (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column', background: CREAM, borderRadius: 18,
      border: `3px solid ${PLUM}`, borderTop: `12px solid ${accent}`, padding: '14px 20px 16px',
    }}>
      <div style={{ display: 'flex', fontSize: 17, fontWeight: 700, letterSpacing: 2, color: INK_MUTE }}>{label.toUpperCase()}</div>
      <div style={{ display: 'flex', fontFamily: SLAB, fontSize: 46, color: PLUM, marginTop: 4 }}>{value}</div>
      <div style={{ display: 'flex', fontSize: 18, color: INK_SOFT, marginTop: 2 }}>{note}</div>
    </div>
  );
}

function GradedStrip({ st }: { st: ValueStats }) {
  const shown = st.graded.slice(0, 2);
  if (shown.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', background: CREAM, borderRadius: 18, border: `3px dashed ${INK_MUTE}`, padding: '12px 20px' }}>
      <div style={{ display: 'flex', fontSize: 17, fontWeight: 700, letterSpacing: 2, color: INK_MUTE }}>GRADED CONTEXT</div>
      <div style={{ display: 'flex', gap: 26, marginTop: 4 }}>
        {shown.map(g => (
          <div key={g.grade} style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <div style={{ display: 'flex', fontSize: 22, fontWeight: 700, color: TEAL_DEEP }}>{g.grade}</div>
            <div style={{ display: 'flex', fontFamily: SLAB, fontSize: 30, color: PLUM }}>{fmtUsd(g.count > 1 ? g.avg : g.latest.price)}</div>
            <div style={{ display: 'flex', fontSize: 17, color: INK_SOFT }}>
              {g.count > 1 ? `avg of ${g.count}` : `sold ${fmtMonth(g.latest.date, true)}`}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- chart

const CH = { w: 984, h: 306, left: 20, right: 92, top: 26, bottom: 44 };

function niceStep(span: number): number {
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
}

function Chart({ st, sold }: { st: ValueStats; sold: boolean }) {
  const pts = st.raw;
  const values = [...pts.map(p => p.price), ...(st.bid !== null ? [st.bid] : []), ...(st.recentAvg !== null ? [st.recentAvg] : [])];
  const plotW = CH.w - CH.left - CH.right;
  const plotH = CH.h - CH.top - CH.bottom;

  if (pts.length === 0) {
    return (
      <div style={{ display: 'flex', margin: '30px 48px 0', height: CH.h + 60, borderRadius: 22, border: `3px solid ${PLUM}`, background: CREAM, alignItems: 'center', justifyContent: 'center', fontSize: 26, color: INK_MUTE }}>
        No raw sales in the last 12 months
      </div>
    );
  }

  const lo0 = Math.min(...values);
  const hi0 = Math.max(...values);
  const step = niceStep(Math.max(hi0 - lo0, hi0 * 0.2, 1));
  const lo = Math.max(0, Math.floor((lo0 - step * 0.3) / step) * step);
  const hi = Math.ceil((hi0 + step * 0.3) / step) * step;
  const y = (v: number) => CH.top + plotH - ((v - lo) / (hi - lo)) * plotH;

  const t0 = Date.parse(pts[0].date);
  const t1 = Math.max(Date.parse(pts[pts.length - 1].date), t0 + 86400000 * 30);
  const pad = (t1 - t0) * 0.04;
  const x = (iso: string) => CH.left + ((Date.parse(iso) - (t0 - pad)) / (t1 - t0 + pad * 2)) * plotW;

  const ticks: number[] = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v);

  // One label per month, thinned to at most 6.
  const months: string[] = [];
  const start = new Date(t0 - pad);
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  while (cursor.getTime() <= t1 + pad) {
    months.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  const every = Math.ceil(months.length / 6);
  const monthTicks = months.filter((_, i) => i % every === 0);

  const recentY = st.recentAvg !== null ? y(st.recentAvg) : null;
  const bidY = st.bid !== null ? y(st.bid) : null;
  // Labels sit on the outer side of each line so they never overlap: the
  // higher line's label above it, the lower line's below it.
  const bidOnTop = bidY !== null && recentY !== null && bidY < recentY;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', margin: '30px 48px 0', borderRadius: 22, border: `3px solid ${PLUM}`, background: CREAM, padding: '18px 0 6px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 24px' }}>
        <div style={{ display: 'flex', fontFamily: SLAB, fontSize: 28, color: PLUM }}>Raw sales · last 12 months</div>
        <div style={{ display: 'flex', gap: 18, fontSize: 18, color: INK_SOFT, alignItems: 'center' }}>
          <Legend swatch={<div style={{ display: 'flex', width: 16, height: 16, borderRadius: 8, background: ORANGE, border: `3px solid ${PLUM}` }} />} text="Sale" />
          <Legend swatch={<div style={{ display: 'flex', width: 26, height: 0, borderTop: `4px dashed ${PLUM}` }} />} text="Recent avg" />
          <Legend swatch={<div style={{ display: 'flex', width: 26, height: 5, background: TEAL }} />} text={sold ? 'Winning bid' : 'Current bid'} />
        </div>
      </div>
      <div style={{ display: 'flex', position: 'relative', width: CH.w, height: CH.h }}>
        <svg width={CH.w} height={CH.h} viewBox={`0 0 ${CH.w} ${CH.h}`}>
          {ticks.map(v => (
            <line key={v} x1={CH.left} x2={CH.w - CH.right} y1={y(v)} y2={y(v)} stroke={RULE} strokeWidth={2} />
          ))}
          {recentY !== null && (
            <line x1={CH.left} x2={CH.w - CH.right} y1={recentY} y2={recentY} stroke={PLUM} strokeWidth={4} strokeDasharray="12 9" />
          )}
          {bidY !== null && (
            <line x1={CH.left} x2={CH.w - CH.right} y1={bidY} y2={bidY} stroke={TEAL} strokeWidth={6} strokeLinecap="round" />
          )}
          {pts.map((p, i) => (
            <circle key={i} cx={x(p.date)} cy={y(p.price)} r={11} fill={ORANGE} stroke={PLUM} strokeWidth={3.5} />
          ))}
        </svg>
        {ticks.map(v => (
          <div key={v} style={{ position: 'absolute', left: CH.w - CH.right + 12, top: y(v) - 12, display: 'flex', fontSize: 18, color: INK_MUTE }}>
            {fmtUsd(v)}
          </div>
        ))}
        {monthTicks.map(m => (
          <div key={m} style={{ position: 'absolute', left: x(m) - 40, width: 80, top: CH.h - CH.bottom + 12, display: 'flex', justifyContent: 'center', fontSize: 18, color: INK_MUTE }}>
            {fmtMonth(m)}
          </div>
        ))}
        {recentY !== null && st.recentAvg !== null && (
          <Pill top={bidOnTop ? recentY + 10 : recentY - 44} right={CH.right + 8} bg={PLUM} text={`Recent avg ${fmtUsd(st.recentAvg)}`} />
        )}
        {bidY !== null && st.bid !== null && (
          <Pill top={bidOnTop ? bidY - 44 : bidY + 10} right={CH.right + 8} bg={TEAL} text={`${sold ? 'Winning' : 'Current'} bid ${fmtUsd(st.bid, true)}`} />
        )}
      </div>
    </div>
  );
}

function Legend({ swatch, text }: { swatch: React.ReactNode; text: string }) {
  return <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{swatch}{text}</div>;
}

function Pill({ top, right, bg, text }: { top: number; right: number; bg: string; text: string }) {
  return (
    <div style={{
      position: 'absolute', top, right, display: 'flex', background: bg, color: CREAM, fontWeight: 700, fontSize: 19,
      padding: '5px 14px', borderRadius: 100,
    }}>{text}</div>
  );
}

function Footer({ input }: { input: ValueImageInput }) {
  const parts = [
    input.sourceLabel ? `Sales: ${input.sourceLabel}` : null,
    input.pulledAt ? `pulled ${fmtMonth(input.pulledAt, true)}, ${input.pulledAt.slice(0, 4)}` : null,
    `Bid as of ${bidTimestamp(input.now)}`,
  ].filter(Boolean);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', marginTop: 'auto', padding: '0 48px 28px', gap: 6 }}>
      <div style={{ display: 'flex', fontSize: 18, color: INK_SOFT }}>{parts.join(' · ')}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, color: INK_MUTE }}>
        <div style={{ display: 'flex' }}>Past sales are a guide, not a guarantee of value.</div>
        <div style={{ display: 'flex', fontWeight: 700, color: PLUM }}>sports-collective.com · {input.sellerName}</div>
      </div>
    </div>
  );
}
