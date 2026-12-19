import type React from 'react';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeValueStats, fmtMonth, fmtUsd, salesForList, type ValueSale, type ValueStats } from './lotValueReport.ts';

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
      <div style={{ display: 'flex', padding: '30px 48px 0 56px', gap: 40 }}>
        <CardPhoto photo={input.photo} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <BidHero st={st} list={salesForList(input.sales, MAX_ROWS, st.bid)} input={input} sold={sold} />
        </div>
      </div>
      <SalesList sales={input.sales} />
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
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 280 }}>
      <div style={{
        display: 'flex', width: 280, height: 372, background: '#fffaf0', border: `4px solid ${PLUM}`, borderRadius: 18,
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
      <div style={{ display: 'flex', marginTop: 16, fontSize: 18, color: INK_MUTE, fontWeight: 700, letterSpacing: 2 }}>
        THE CARD IN THIS LOT
      </div>
    </div>
  );
}

function BidHero({ st, list, input, sold }: {
  st: ValueStats; list: ReturnType<typeof salesForList>; input: ValueImageInput; sold: boolean;
}) {
  // Compared with the average of the sales listed below the bid.
  const gap = list.bidVsAvg;
  const avgText = list.avg !== null ? fmtUsd(list.avg) : '';
  const below = gap !== null && gap < -0.03;
  const above = gap !== null && gap > 0.03;
  const bg = st.bid === null ? INK_SOFT : below ? TEAL : PLUM;
  const label = sold ? 'WINNING BID' : st.bid === null ? 'OPENING BID' : 'CURRENT HIGH BID';
  const value = st.bid !== null ? fmtUsd(st.bid, true) : input.startingBid !== null ? fmtUsd(input.startingBid, true) : 'No bids yet';
  const badge = gap === null
    ? (st.bid === null ? 'Be the first bidder' : null)
    : below ? `${Math.round(-gap * 100)}% BELOW recent sales avg of ${avgText}`
      : above ? `${Math.round(gap * 100)}% above recent sales avg of ${avgText}`
        : `Right at recent sales avg of ${avgText}`;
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

// ---------------------------------------------------------------- sales list

const MAX_ROWS = 9;
const COLS = { date: 190, grade: 170, price: 180 };

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

function saleDate(iso: string): string {
  return `${fmtMonth(iso, true)}, ${iso.slice(0, 4)}`;
}

function SalesList({ sales }: { sales: ValueSale[] }) {
  const { rows, more } = salesForList(sales, MAX_ROWS);
  const box: React.CSSProperties = {
    display: 'flex', flexDirection: 'column', flex: 1, margin: '26px 48px 22px', borderRadius: 22,
    border: `3px solid ${PLUM}`, background: CREAM, overflow: 'hidden',
  };

  if (rows.length === 0) {
    return (
      <div style={{ ...box, alignItems: 'center', justifyContent: 'center', fontSize: 26, color: INK_MUTE }}>
        No recent sales yet
      </div>
    );
  }

  const head: React.CSSProperties = { display: 'flex', fontSize: 17, fontWeight: 700, letterSpacing: 2, color: INK_MUTE };
  return (
    <div style={box}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 26px 8px' }}>
        <div style={{ display: 'flex', fontFamily: SLAB, fontSize: 30, color: PLUM }}>Recent sales</div>
        <div style={{ display: 'flex', fontSize: 19, color: INK_SOFT }}>
          {sales.length} sale{sales.length === 1 ? '' : 's'}
        </div>
      </div>
      <div style={{ display: 'flex', padding: '0 26px 8px', borderBottom: `3px solid ${PLUM}` }}>
        <div style={{ ...head, width: COLS.date }}>DATE</div>
        <div style={{ ...head, width: COLS.grade }}>GRADE</div>
        <div style={{ ...head, flex: 1 }}>SOLD ON</div>
        <div style={{ ...head, width: COLS.price, justifyContent: 'flex-end' }}>PRICE</div>
      </div>
      {rows.map((r, i) => (
        <div key={i} style={{
          display: 'flex', alignItems: 'center', padding: '0 26px', height: 42,
          background: i % 2 === 1 ? PAPER : CREAM, borderBottom: `1.5px solid ${RULE}`,
        }}>
          <div style={{ display: 'flex', width: COLS.date, fontSize: 21, color: INK_SOFT }}>{saleDate(r.date)}</div>
          <div style={{ display: 'flex', width: COLS.grade }}>
            {r.grade ? (
              <div style={{
                display: 'flex', fontSize: 18, fontWeight: 700, padding: '3px 12px', borderRadius: 100,
                background: r.graded ? TEAL : 'transparent', color: r.graded ? CREAM : TEAL_DEEP,
                border: `2px solid ${r.graded ? TEAL : TEAL_DEEP}`,
              }}>{clip(r.grade, 12)}</div>
            ) : (
              <div style={{ display: 'flex', fontSize: 20, color: INK_MUTE }}>Raw</div>
            )}
          </div>
          <div style={{ display: 'flex', flex: 1, fontSize: 19, color: INK_SOFT }}>{r.venue ? clip(r.venue, 30) : '—'}</div>
          <div style={{ display: 'flex', width: COLS.price, justifyContent: 'flex-end', fontFamily: SLAB, fontSize: 28, color: PLUM }}>
            {fmtUsd(r.price, true)}
          </div>
        </div>
      ))}
      {more > 0 && (
        <div style={{ display: 'flex', padding: '10px 26px', fontSize: 18, color: INK_MUTE }}>
          + {more} older sale{more === 1 ? '' : 's'}
        </div>
      )}
    </div>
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
