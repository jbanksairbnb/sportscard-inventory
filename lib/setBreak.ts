// Rules for a set-break auction: which cards go in it, what the post and
// comments say, and how the highlight image is laid out.
//
// Only relative .ts imports here: this module is loaded directly by `node --test`.

import { conditionNote, listingVars, substitute, type AuctionListing } from './fbAuctionText.ts';
import { expandCardNumbers } from './scanOrder.ts';
import { isExtraCopy, type SetRow } from './setSlots.ts';

export const MAX_STARS = 6;
export const DEFAULT_LOT_TEMPLATE = '{lot_number}. {year} {brand} #{card_number} {player}';

export type BreakListing = AuctionListing & {
  photos: string[] | null;
  source_set_slug: string | null;
  source_card_number: string | null;
  source_row_id: string | null;
};

export type BreakCard = {
  number: string;
  player: string;
  listing: BreakListing | null; // null: owned, and gets a draft when the auction is made
  row: SetRow | null;
};

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v)).trim();
const key = (v: unknown): string => str(v).toLowerCase();

// "Thurman Munson RC" and "Munson, Thurman" share a name; two different players
// in the same slot of another sport's set don't.
function samePlayer(a: string, b: string): boolean {
  const words = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter(w => w.length > 2);
  const x = words(a), y = new Set(words(b));
  return x.length === 0 || y.size === 0 || x.some(w => y.has(w));
}

export function resolveBreakCards(args: {
  set: { slug: string; year: number | null; brand: string | null };
  rows: SetRow[];
  listings: BreakListing[]; // draft and active only
  busyIds: Set<string>;     // listings already in another draft auction
  include: string;
  exclude: string;
}): { cards: BreakCard[]; notFound: string[]; unavailable: string[]; busy: { number: string; listingId: string }[] } {
  const { set, rows, listings, busyIds } = args;
  const rowsByNumber = new Map<string, SetRow[]>();
  for (const r of rows) {
    const k = key(r['Card #']);
    if (k) rowsByNumber.set(k, [...(rowsByNumber.get(k) ?? []), r]);
  }
  const linked = new Map<string, BreakListing[]>();
  const loose = new Map<string, BreakListing[]>();
  const listedRows = new Set<string>();
  const add = (m: Map<string, BreakListing[]>, k: string, l: BreakListing) => m.set(k, [...(m.get(k) ?? []), l]);
  for (const l of listings) {
    if (l.source_set_slug === set.slug) {
      if (l.source_row_id) listedRows.add(l.source_row_id);
      add(linked, key(l.source_card_number || l.card_number), l);
    } else if (!l.source_set_slug && set.year && Number(l.year) === Number(set.year) && key(l.brand) === key(set.brand)) {
      add(loose, key(l.card_number), l);
    }
  }

  const { numbers, unreadable } = expandCardNumbers(k => rowsByNumber.has(k), args.include, args.exclude);
  const cards: BreakCard[] = [];
  const notFound: string[] = [];
  const unavailable: string[] = [];
  const busy: { number: string; listingId: string }[] = [];
  for (const n of numbers) {
    const copies = rowsByNumber.get(n);
    if (!copies) { notFound.push(n); continue; }
    const main = copies.find(r => !isExtraCopy(r)) ?? copies[0];
    const found = [
      ...(linked.get(n) ?? []),
      ...(loose.get(n) ?? []).filter(l => samePlayer(str(l.player), str(main['Player']))),
    ];
    const listing = found.find(l => !busyIds.has(l.id));
    const number = str(main['Card #']);
    if (listing) {
      cards.push({ number, player: str(listing.player) || str(main['Player']), listing, row: null });
      continue;
    }
    const row = copies.find(r => str(r['Owned']).toLowerCase() === 'yes' && !listedRows.has(str(r['_id'])));
    // An unlinked listing may be this very copy, so don't list it twice.
    if (found.length > 0) busy.push({ number, listingId: found[0].id });
    else if (row) cards.push({ number, player: str(row['Player']), listing: null, row });
    else unavailable.push(number);
  }
  cards.sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  return { cards, notFound: [...notFound, ...unreadable], unavailable, busy };
}

export function parseBid(text: string): number | null {
  const s = text.trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

export function formatBid(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** The condition most of the raw cards share, for "EX overall". */
export function commonCondition(rawGrades: (string | null | undefined)[]): string {
  const counts = new Map<string, number>();
  for (const g of rawGrades) if (str(g)) counts.set(str(g), (counts.get(str(g)) ?? 0) + 1);
  let best = '';
  for (const [g, n] of counts) if (n > (counts.get(best) ?? 0)) best = g;
  return best;
}

export function setBreakComment(template: string | null | undefined, l: AuctionListing, lotNumber: number, bid: number | null): string {
  const tpl = str(template) || DEFAULT_LOT_TEMPLATE;
  const amount = bid === null ? '' : formatBid(bid);
  // Raw cards leave their condition to the main post; a graded card shows its grade.
  const card = l.condition_type === 'graded' ? l : { ...l, raw_grade: null };
  const parts = [substitute(tpl, listingVars(card, lotNumber, amount)).trim()];
  const grade = conditionNote(card);
  if (grade && !/\{(condition_note|grade)\}/.test(tpl)) parts.push(grade);
  if (amount && !tpl.includes('{starting_bid}')) parts.push(`SB $${amount}`);
  return parts.join(' · ');
}

export function setBreakPost(args: {
  header: string; footer: string; title: string; count: number; condition: string; bid: number; mixedBids: boolean;
}): string {
  const title = args.title.trim();
  const bid = `$${formatBid(args.bid)}${args.mixedBids ? ' unless noted' : ''}`;
  const fill = (s: string) => substitute(s.trim(), {
    auction_title: title, lot_count: String(args.count), ends_at: '', starting_bid: formatBid(args.bid),
  }).replace(/\b(SB|Starting bid):?\s*\$\s?\d+(\.\d+)?/gi, (_, label) => `${label} ${bid}`);
  const header = fill(args.header), footer = fill(args.footer);
  const summary = [`${args.count} card${args.count === 1 ? '' : 's'}`, args.condition && `${args.condition} overall`].filter(Boolean).join(' · ');
  const saysBid = /\b(SB|Starting bid)\b/i.test(`${header}\n${footer}`);
  return [
    title && !header.includes(title) ? title : '',
    header,
    [summary, 'Each card is its own comment. Bid by replying to that card.', saysBid ? '' : `SB ${bid}`].filter(Boolean).join('\n'),
    footer,
  ].filter(Boolean).join('\n\n');
}

/** The whole auction as plain text, for a posting assistant to work from. */
export function postKit(args: { postBody: string; highlightUrl: string | null; comments: { lotNumber: number; text: string; photoUrl: string | null }[] }): string {
  return [
    `MAIN POST\n${args.postBody}\n\nMAIN POST PHOTO: ${args.highlightUrl || 'none'}`,
    ...args.comments.map(c => `COMMENT ${c.lotNumber}\n${c.text}\nPHOTO: ${c.photoUrl || 'none'}`),
  ].join('\n\n----------\n\n');
}

export type Box = { x: number; y: number; w: number; h: number };

export function highlightLayout(stars: number, rest: number): { width: number; height: number; banner: number; stars: Box[]; rest: Box[] } {
  const width = 2048, pad = 32, banner = 170, ratio = 1.4;
  const inner = width - pad * 2;
  const rowsOf = (count: number, cols: number, gap: number, top: number, maxW: number): { boxes: Box[]; bottom: number } => {
    const w = Math.min(maxW, Math.floor((inner - gap * (cols - 1)) / cols));
    const h = Math.round(w * ratio);
    const boxes = Array.from({ length: count }, (_, i) => {
      const r = Math.floor(i / cols);
      const inRow = Math.min(cols, count - r * cols);
      const left = Math.round((width - (inRow * w + (inRow - 1) * gap)) / 2); // short rows are centered
      return { x: left + (i % cols) * (w + gap), y: top + r * (h + gap), w, h };
    });
    const rows = Math.ceil(count / cols);
    return { boxes, bottom: count ? top + rows * h + (rows - 1) * gap : top };
  };
  const big = stars ? rowsOf(stars, stars, 20, banner + pad, 480) : { boxes: [], bottom: banner };
  const top = big.bottom + pad;
  const limit = width * 1.25 - pad; // Facebook crops taller pictures in the feed
  let cols = Math.max(1, Math.min(rest, 5));
  let small = rowsOf(rest, cols, 12, top, 480);
  while (small.bottom > limit && cols < rest) small = rowsOf(rest, ++cols, 12, top, 480);
  return { width, height: (rest ? small.bottom : big.bottom) + pad, banner, stars: big.boxes, rest: small.boxes };
}

export function photoFileName(lotNumber: number, l: AuctionListing): string {
  const slug = [l.year, l.brand, l.card_number, l.player].filter(Boolean).join(' ')
    .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${String(lotNumber).padStart(3, '0')}-${slug || 'card'}.jpg`;
}
