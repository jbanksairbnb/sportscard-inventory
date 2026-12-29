// Rules for scanning a stack of cards in checklist order: which cards are in
// the stack, which image belongs to which card, and what a scan changes.
//
// Only relative .ts imports here: this module is loaded directly by `node --test`.

import { buildListingTitle } from './listingTitle.ts';
import { isExtraCopy, type SetRow } from './setSlots.ts';

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v)).trim();
const key = (v: unknown): string => str(v).toLowerCase();

// Far above any real set; stops a typo like 1-99999999 from locking the page.
const MAX_RANGE = 5000;

function expand(text: string, isCard: (key: string) => boolean): { numbers: string[]; unreadable: string[] } {
  const numbers: string[] = [];
  const unreadable: string[] = [];
  const tokens = text.replace(/[–—]/g, '-').replace(/\s*-\s*/g, '-').split(/[\s,;]+/).filter(Boolean);
  for (const raw of tokens) {
    const token = raw.replace(/^#/, '');
    if (isCard(key(token))) { numbers.push(key(token)); continue; }
    const range = token.match(/^(\d+)-#?(\d+)$/);
    if (range) {
      const from = Number(range[1]), to = Number(range[2]);
      if (to >= from && to - from < MAX_RANGE) {
        for (let n = from; n <= to; n++) numbers.push(String(n));
      } else unreadable.push(raw);
      continue;
    }
    if (/^\d+$/.test(token)) numbers.push(String(Number(token)));
    else unreadable.push(raw);
  }
  return { numbers, unreadable };
}

// Card numbers named by "1-100, 555" minus the exceptions, lower-cased and in
// the order typed. `isCard` says whether a token is itself a card number, so
// that BB-12 or 5-7 isn't read as a range when such a card exists.
export function expandCardNumbers(isCard: (key: string) => boolean, include: string, exclude: string): { numbers: string[]; unreadable: string[] } {
  const inc = expand(include, isCard);
  const exc = expand(exclude, isCard);
  const skip = new Set(exc.numbers);
  return {
    numbers: [...new Set(inc.numbers)].filter(n => !skip.has(n)),
    unreadable: [...inc.unreadable, ...exc.unreadable],
  };
}

export const isGraded = (row: SetRow): boolean => !!str(row['Grading Company']);

// With `hideGraded`, slabs stay out of the stack: a number uses its raw copy, or
// is reported in `graded` when it has none.
export function selectByNumbers(rows: SetRow[], include: string, exclude: string, hideGraded = false): { indexes: number[]; notFound: string[]; graded: number[] } {
  const known = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const k = key(r['Card #']);
    if (k) known.set(k, [...(known.get(k) ?? []), i]);
  });
  const { numbers, unreadable } = expandCardNumbers(k => known.has(k), include, exclude);
  const indexes: number[] = [];
  const notFound: string[] = [];
  const graded: number[] = [];
  for (const n of numbers) {
    const all = known.get(n);
    if (!all) { notFound.push(n); continue; }
    const copies = hideGraded ? all.filter(i => !isGraded(rows[i])) : all;
    if (copies.length === 0) { graded.push(all[0]); continue; }
    const main = copies.filter(i => !isExtraCopy(rows[i]));
    indexes.push(main.find(i => !str(rows[i]['Image 1']) && !str(rows[i]['Image 2'])) ?? main[0] ?? copies[0]);
  }
  // Number order, not row order: cards merged in later sit at the end of the
  // set's rows but in their numbered place in the physical stack.
  indexes.sort((a, b) =>
    str(rows[a]['Card #']).localeCompare(str(rows[b]['Card #']), undefined, { numeric: true }) || a - b);
  return { indexes, notFound: [...notFound, ...unreadable], graded };
}

// Cards the user typed that the built stack leaves out. Images are matched to
// the stack by position, so one card left out moves every later scan onto the
// wrong card.
export function declaredGap(rows: SetRow[], include: string, exclude: string, stack: number[], hideGraded = false): number[] {
  if (!include.trim()) return [];
  const inStack = new Set(stack.map(i => key(rows[i]?.['Card #'])));
  return selectByNumbers(rows, include, exclude, hideGraded).indexes.filter(i => !inStack.has(key(rows[i]['Card #'])));
}

export type ScanMode = 'interleaved' | 'fronts-then-backs';

// frontPos / backPos are positions in the scan sequence. A null side with a
// position was marked missing by the user; a null position means the sequence
// ran out.
export type ScanPair<T> = { front: T | null; back: T | null; frontPos: number | null; backPos: number | null };

export function pairScans<T>(seq: (T | null)[], mode: ScanMode): ScanPair<T>[] {
  const count = Math.ceil(seq.length / 2);
  return Array.from({ length: count }, (_, i) => {
    const frontPos = mode === 'interleaved' ? i * 2 : i;
    // Flipping the stack reverses the backs.
    const back = mode === 'interleaved' ? i * 2 + 1 : seq.length - 1 - i;
    const backPos = mode === 'interleaved' ? (back < seq.length ? back : null) : (back >= count ? back : null);
    return { front: seq[frontPos], back: backPos === null ? null : seq[backPos], frontPos, backPos };
  });
}

export function removePair<T>(seq: (T | null)[], pair: ScanPair<T>): (T | null)[] {
  return seq.filter((_, i) => i !== pair.frontPos && i !== pair.backPos);
}

export function swapPair<T>(seq: (T | null)[], pair: ScanPair<T>): (T | null)[] {
  if (pair.frontPos === null || pair.backPos === null) return seq;
  const next = [...seq];
  [next[pair.frontPos], next[pair.backPos]] = [seq[pair.backPos], seq[pair.frontPos]];
  return next;
}

// The scanner skipped this card's back: leave a gap there so every later image
// goes back to its own card.
export function markBackMissing<T>(seq: (T | null)[], pair: ScanPair<T>, mode: ScanMode): (T | null)[] {
  const at = mode === 'interleaved'
    ? (pair.backPos ?? seq.length)
    : (pair.backPos === null ? Math.ceil(seq.length / 2) : pair.backPos + 1);
  return [...seq.slice(0, at), null, ...seq.slice(at)];
}

export function matchProblem(cardCount: number, pairs: ScanPair<unknown>[]): string | null {
  if (cardCount === 0) return 'No cards left to save.';
  const diff = cardCount - pairs.length;
  if (diff > 0) return `${diff} card${diff === 1 ? ' has' : 's have'} no scan.`;
  if (diff < 0) return `${-diff} extra scan${diff === -1 ? '' : 's'}.`;
  if (pairs.some(p => p.backPos === null)) return 'One image has no partner. A back or front is missing somewhere.';
  if (pairs.some(p => p.front === null)) return 'A card has no front image.';
  return null;
}

// The raw grade to write, or null to leave the card's grade alone.
export function gradeToApply(row: SetRow, g: { batch: string; override: string; replace: boolean }): string | null {
  if (isGraded(row)) return null;
  if (g.override) return g.override;
  if (str(row['Raw Grade']) && !g.replace) return null;
  return g.batch || null;
}

export function applyScanToRow(row: SetRow, s: { frontUrl: string | null; backUrl: string | null; rawGrade: string | null }): SetRow {
  const next: SetRow = { ...row, Owned: 'Yes' };
  if (s.frontUrl) next['Image 1'] = s.frontUrl;
  if (s.backUrl) next['Image 2'] = s.backUrl;
  if (s.rawGrade) next['Raw Grade'] = s.rawGrade;
  // Same as applyOwnedTransition: an owned card has no archived photos. A side
  // that wasn't scanned gets its archived photo back.
  if (!next['Image 1'] && next['Image 1 Archived']) next['Image 1'] = next['Image 1 Archived'];
  if (!next['Image 2'] && next['Image 2 Archived']) next['Image 2'] = next['Image 2 Archived'];
  delete next['Image 1 Archived'];
  delete next['Image 2 Archived'];
  return next;
}

// Where a card is now, given where it was when it was picked. Falls back to the
// card number only for old rows without an id, and only when that is certain.
export function findRow(rows: SetRow[], c: { rowId: string; index: number; cardNumber: string }): number {
  if (c.rowId) return rows.findIndex(r => str(r['_id']) === c.rowId);
  if (rows[c.index] && key(rows[c.index]['Card #']) === key(c.cardNumber)) return c.index;
  const matches = rows.flatMap((r, i) => (key(r['Card #']) === key(c.cardNumber) ? [i] : []));
  return matches.length === 1 ? matches[0] : -1;
}

const money = (v: unknown): number | null => {
  const s = str(v).replace(/[^0-9.]/g, '');
  return s ? Number(s) : null;
};

// Same mapping as "send to drafts" on the set page.
export function buildScanDraft(row: SetRow, ctx: { userId: string; slug: string; year: number | null; brand: string | null }) {
  const company = str(row['Grading Company']);
  const fields = {
    year: ctx.year,
    brand: ctx.brand,
    card_number: str(row['Card #']) || null,
    player: str(row['Player']) || null,
    condition_type: (company ? 'graded' : 'raw') as 'graded' | 'raw',
    raw_grade: company ? null : str(row['Raw Grade']) || null,
    grading_company: company || null,
    grade: company ? str(row['Grade']) || null : null,
  };
  return {
    user_id: ctx.userId,
    ...fields,
    title: buildListingTitle(fields) || 'Untitled card',
    asking_price: money(row['Target Price']),
    cost: money(row['Cost']),
    tag_number: str(row['Tag #']) || null,
    photos: [str(row['Image 1']), str(row['Image 2'])].filter(Boolean),
    status: 'draft' as const,
    source_set_slug: ctx.slug,
    source_card_number: fields.card_number,
    source_row_id: str(row['_id']) || null,
  };
}
