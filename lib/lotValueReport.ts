// "Recent values" for a Facebook auction lot — pure helpers, no React or
// network, so they can be unit-tested and shared by the seller's editor and
// the public image route.
//
// The seller pastes a list of sold comps (pulled from Card Ladder, 130point,
// eBay solds…) once. The public image is drawn from those comps plus the lot's
// LIVE high bid every time it's requested, so it never needs re-uploading when
// someone bids.
//
// Accepted paste formats:
//   CSV  with a header row. Recognised columns (case/spacing ignored):
//          Date | Sale Date | Sold Date        (required)
//          Price | Sold Price | Sale Price     (required)
//          Grade | Condition                   ("EX+", "VG-EX", "PSA 6", "SGC 4.5")
//          Title | Listing Title               (grade is read from it if no Grade)
//          Venue | Source | Platform           ("eBay", "Goldin"…)
//          URL | Link
//   JSON an array of objects with the same keys (date, price, grade, title,
//        venue, url), or { "sales": [...] }.

import { parseCsv } from './csv.ts';

export type ValueSale = {
  date: string;          // YYYY-MM-DD
  price: number;
  grade: string | null;  // "EX+", "PSA 6"…
  graded: boolean;       // slabbed by a grading company
  title: string | null;
  venue: string | null;
  url: string | null;
};

export type ParsedSales = { sales: ValueSale[]; errors: string[] };

const GRADERS = ['PSA', 'SGC', 'BGS', 'BVG', 'CGC', 'CSG', 'HGA', 'KSA', 'GMA', 'ISA'];
const GRADED_RE = new RegExp(`\\b(${GRADERS.join('|')})\\s*(?:AUTH(?:ENTIC)?|\\d+(?:\\.\\d)?)`, 'i');

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-11-28", "11/28/2026", "11/28/26", "Nov 28, 2026", "28 Nov 2026" → "2026-11-28". */
export function parseSaleDate(input: unknown): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && monthNum(m[1])) return valid(+m[3], monthNum(m[1])!, +m[2]);
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m && monthNum(m[2])) return valid(+m[3], monthNum(m[2])!, +m[1]);
  return null;
}

function monthNum(name: string): number | undefined {
  const n = name.toLowerCase();
  return MONTHS[n.slice(0, 4)] ?? MONTHS[n.slice(0, 3)];
}

function valid(y: number, mo: number, d: number): string | null {
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

export function parsePrice(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? input : null;
  const s = String(input ?? '').replace(/[$,\s]/g, '').replace(/USD$/i, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

/** Grade label from a grade cell or, failing that, a listing title. */
export function gradeOf(grade: string | null, title: string | null): { grade: string | null; graded: boolean } {
  const g = (grade || '').trim();
  if (g) {
    const slab = g.match(GRADED_RE);
    return { grade: slab ? normalizeSlab(slab[0]) : g, graded: !!slab };
  }
  const slab = (title || '').match(GRADED_RE);
  if (slab) return { grade: normalizeSlab(slab[0]), graded: true };
  return { grade: null, graded: false };
}

function normalizeSlab(s: string): string {
  const m = s.trim().match(/^([A-Za-z]+)\s*(.*)$/);
  return m ? `${m[1].toUpperCase()} ${m[2].toUpperCase()}`.trim() : s.trim();
}

const COLS: Record<keyof Omit<ValueSale, 'graded'>, string[]> = {
  date: ['date', 'saledate', 'solddate', 'datesold', 'enddate'],
  price: ['price', 'soldprice', 'saleprice', 'amount', 'sold'],
  grade: ['grade', 'condition', 'cond'],
  title: ['title', 'listingtitle', 'name', 'description'],
  venue: ['venue', 'source', 'platform', 'marketplace', 'seller'],
  url: ['url', 'link', 'listingurl', 'salelink'],
};

const keyOf = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');

function rowToSale(get: (k: keyof typeof COLS) => unknown, label: string, errors: string[]): ValueSale | null {
  const date = parseSaleDate(get('date'));
  const price = parsePrice(get('price'));
  if (!date || price === null) {
    errors.push(`${label}: ${!date ? 'unreadable date' : 'unreadable price'} — skipped`);
    return null;
  }
  const str = (v: unknown) => { const s = String(v ?? '').trim(); return s || null; };
  const title = str(get('title'));
  const { grade, graded } = gradeOf(str(get('grade')), title);
  const url = str(get('url'));
  return {
    date, price, grade, graded, title,
    venue: str(get('venue')),
    url: url && /^https?:\/\//i.test(url) ? url : null,
  };
}

/** Parse pasted CSV or JSON into sales, newest first. */
export function parseSales(text: string): ParsedSales {
  const errors: string[] = [];
  const t = text.trim();
  if (!t) return { sales: [], errors: ['Nothing pasted.'] };
  const sales: ValueSale[] = [];

  if (t.startsWith('[') || t.startsWith('{')) {
    let json: unknown;
    try { json = JSON.parse(t); } catch { return { sales: [], errors: ['That looks like JSON but could not be read.'] }; }
    const list = Array.isArray(json) ? json : (json as { sales?: unknown }).sales;
    if (!Array.isArray(list)) return { sales: [], errors: ['JSON must be an array of sales or { "sales": [...] }.'] };
    list.forEach((o, i) => {
      if (!o || typeof o !== 'object') { errors.push(`Item ${i + 1}: not an object — skipped`); return; }
      const byKey = new Map(Object.entries(o as Record<string, unknown>).map(([k, v]) => [keyOf(k), v]));
      const s = rowToSale(k => COLS[k].map(a => byKey.get(a)).find(v => v !== undefined && v !== ''), `Item ${i + 1}`, errors);
      if (s) sales.push(s);
    });
  } else {
    const rows = parseCsv(t.replace(/\t/g, ',')).filter(r => r.some(c => c.trim()));
    if (rows.length < 2) return { sales: [], errors: ['Need a header row plus at least one sale.'] };
    const header = rows[0].map(keyOf);
    const idx = Object.fromEntries(
      (Object.keys(COLS) as (keyof typeof COLS)[]).map(k => [k, header.findIndex(h => COLS[k].includes(h))]),
    ) as Record<keyof typeof COLS, number>;
    if (idx.date < 0 || idx.price < 0) {
      return { sales: [], errors: ['The header row needs a Date column and a Price column.'] };
    }
    rows.slice(1).forEach((r, i) => {
      const s = rowToSale(k => (idx[k] >= 0 ? r[idx[k]] : undefined), `Line ${i + 2}`, errors);
      if (s) sales.push(s);
    });
  }

  sales.sort((a, b) => b.date.localeCompare(a.date) || b.price - a.price);
  return { sales, errors };
}

export function salesToCsv(sales: ValueSale[]): string {
  const q = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return ['Date,Price,Grade,Title,Venue,URL', ...sales.map(s =>
    [s.date, s.price, s.grade, s.title, s.venue, s.url].map(q).join(','))].join('\n');
}

// ---------------------------------------------------------------- stats

export type GradedSummary = { grade: string; count: number; avg: number; latest: { price: number; date: string } };

export type ValueStats = {
  /** Raw sales inside the window, oldest first (what the chart plots). */
  raw: ValueSale[];
  recentCount: number;
  recentAvg: number | null;
  all: { count: number; avg: number; min: number; max: number; from: string; to: string } | null;
  graded: GradedSummary[];
  bid: number | null;
  /** (bid − recentAvg) / recentAvg; negative = bid is below comps. */
  bidVsRecent: number | null;
};

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function monthsBefore(iso: string, months: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

function gradeNumber(g: string): number {
  const m = g.match(/(\d+(?:\.\d)?)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Summaries the image shows. `asOf` (YYYY-MM-DD) anchors the 12-month window;
 * `recentN` is how many of the latest raw sales make up "recent average".
 */
export function computeValueStats(
  sales: ValueSale[],
  bid: number | null,
  asOf: string,
  opts: { windowMonths?: number; recentN?: number } = {},
): ValueStats {
  const windowMonths = opts.windowMonths ?? 12;
  const recentN = opts.recentN ?? 5;
  const from = monthsBefore(asOf, windowMonths);
  const inWindow = sales.filter(s => s.date >= from && s.date <= asOf);
  const raw = inWindow.filter(s => !s.graded).sort((a, b) => a.date.localeCompare(b.date));

  const recent = raw.slice(-recentN);
  const recentAvg = recent.length ? avg(recent.map(s => s.price)) : null;
  const prices = raw.map(s => s.price);
  const all = raw.length ? {
    count: raw.length, avg: avg(prices), min: Math.min(...prices), max: Math.max(...prices),
    from: raw[0].date, to: raw[raw.length - 1].date,
  } : null;

  const byGrade = new Map<string, ValueSale[]>();
  for (const s of inWindow) if (s.graded && s.grade) {
    byGrade.set(s.grade, [...(byGrade.get(s.grade) || []), s]);
  }
  const graded = [...byGrade.entries()]
    .map(([grade, list]) => {
      const latest = list.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
      return { grade, count: list.length, avg: avg(list.map(s => s.price)), latest: { price: latest.price, date: latest.date } };
    })
    .sort((a, b) => gradeNumber(a.grade) - gradeNumber(b.grade) || b.count - a.count);

  const bidVsRecent = bid !== null && recentAvg ? (bid - recentAvg) / recentAvg : null;
  return { raw, recentCount: recent.length, recentAvg, all, graded, bid, bidVsRecent };
}

/**
 * Sales for the image's list: newest first, at most `max`, plus how many
 * didn't fit. `avg` is the average price of the listed sales (raw and graded
 * alike) and `bidVsAvg` is (bid − avg) / avg; negative = bid is below.
 */
export function salesForList(
  sales: ValueSale[], max: number, bid: number | null = null,
): { rows: ValueSale[]; more: number; avg: number | null; bidVsAvg: number | null } {
  const sorted = sales.slice().sort((a, b) => b.date.localeCompare(a.date) || b.price - a.price);
  const rows = sorted.slice(0, max);
  const listAvg = rows.length ? avg(rows.map(r => r.price)) : null;
  return {
    rows,
    more: Math.max(0, sorted.length - max),
    avg: listAvg,
    bidVsAvg: bid !== null && listAvg ? (bid - listAvg) / listAvg : null,
  };
}

export function fmtUsd(n: number, cents = false): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: cents && n % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: cents && n % 1 !== 0 ? 2 : 0,
  }).format(n);
}

/** "2026-11-28" → "Nov '26"; with day → "Nov 28". */
export function fmtMonth(iso: string, withDay = false): string {
  const [y, mo, d] = iso.split('-').map(Number);
  const name = Object.keys(MONTHS).find(k => k.length === 3 && MONTHS[k] === mo) || '';
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  return withDay ? `${cap} ${d}` : `${cap} '${String(y).slice(2)}`;
}
