import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveBreakCards, parseBid, commonCondition, setBreakComment, setBreakPost, highlightLayout, photoFileName, postKit,
  type BreakListing,
} from './setBreak.ts';
import { ownedSelectors } from './ownedSelectors.ts';

const set = { slug: '1971-topps', year: 1971, brand: 'Topps' };
const L = (id: string, n: string, player: string, extra: Partial<BreakListing> = {}): BreakListing => ({
  id, title: '', description: null, year: 1971, brand: 'topps', card_number: n, player, photos: [],
  condition_type: 'raw', raw_grade: 'EX', source_set_slug: null, source_card_number: null, source_row_id: null, ...extra,
});
const linkedTo = (row: string, n: string) => ({ source_set_slug: '1971-topps', source_card_number: n, source_row_id: row });
const R = (id: string, n: string, player: string, owned = 'Yes', extra = {}) => ({ _id: id, 'Card #': n, Player: player, Owned: owned, ...extra });
const resolve = (rows: Record<string, unknown>[], listings: BreakListing[], include = '1-10', busy: string[] = [], exclude = '') =>
  resolveBreakCards({ set, rows, listings, busyIds: new Set(busy), include, exclude });

test('uses linked listings, unlinked listings, and owned cards, in number order', () => {
  const r = resolve(
    [R('r10', '10', 'Ten'), R('r5', '5', 'Thurman Munson', 'No'), R('r2', '2', 'Two', 'No'), R('r3', '3', 'Three', 'No')],
    [L('a', '5', 'Munson RC'), L('b', '2', 'Two', linkedTo('r2', '2'))], '2-10', [], '4, 6-9');
  assert.deepEqual(r.cards.map(c => [c.number, c.listing?.id ?? 'draft']), [['2', 'b'], ['5', 'a'], ['10', 'draft']]);
  assert.deepEqual(r.unavailable, ['3']);
  assert.deepEqual(r.notFound, []);
});

test('a card from another sport with the same year, brand and number is left out', () => {
  const r = resolve([R('r5', '5', 'Thurman Munson', 'No')], [L('fb', '5', 'Bob Griese')], '5');
  assert.deepEqual(r.cards, []);
  assert.deepEqual(r.unavailable, ['5']);
});

test('listings from another set or year are ignored', () => {
  const r = resolve([R('r5', '5', 'Munson', 'No')], [L('x', '5', 'Munson', { source_set_slug: 'other' }), L('y', '5', 'Munson', { year: 1970 })], '5');
  assert.deepEqual(r.unavailable, ['5']);
});

test('a card already in a draft auction is named, not listed twice', () => {
  const r = resolve([R('r5', '5', 'Munson')], [L('a', '5', 'Munson')], '5', ['a']);
  assert.deepEqual([r.cards.length, r.busy], [0, [{ number: '5', listingId: 'a' }]]);
});

test('numbers off the checklist are reported', () => {
  assert.deepEqual(resolve([R('r1', '1', 'A')], [], '1, 900').notFound, ['900']);
});

test('bids', () => {
  assert.deepEqual(['1', '$2.50', ' 10 ', '0', '', 'abc', '-1', '1.234'].map(parseBid), [1, 2.5, 10, null, null, null, null, null]);
});

test('most common condition', () => {
  assert.equal(commonCondition(['EX', 'VG', 'EX', null, '']), 'EX');
  assert.equal(commonCondition([null]), '');
});

test('comment leaves out raw condition, and adds grade and bid when the template lacks them', () => {
  const l = L('a', '5', 'Thurman Munson', { brand: 'Topps' });
  assert.equal(setBreakComment('{lot_number}. {year} {brand} #{card_number} {player}', l, 5, 10), '5. 1971 Topps #5 Thurman Munson · SB $10');
  assert.equal(setBreakComment('', l, 1, 1.5), '1. 1971 Topps #5 Thurman Munson · SB $1.50');
  assert.equal(setBreakComment('#{lot_number} {player} SB ${starting_bid}', l, 2, 3), '#2 Thurman Munson SB $3');
  assert.doesNotMatch(setBreakComment('{player} {condition_note} {raw_grade}', l, 1, 1), /EX/);
  const psa = { ...l, condition_type: 'graded' as const, grading_company: 'PSA', grade: '6' };
  assert.equal(setBreakComment('', psa, 1, 1), '1. 1971 Topps #5 Thurman Munson · PSA 6 · SB $1');
  assert.equal(setBreakComment('{player} {condition_note}', psa, 1, 1), 'Thurman Munson PSA 6 · SB $1');
});

const header = '{auction_title}\n\nBidding rules:\n- SB $1\n- Increments of $1';
test('post follows the template and always shows the chosen bid', () => {
  const p = setBreakPost({ header, footer: 'Shipping: $1.50 PWE', title: '1971 Topps Set Break', count: 97, condition: 'EX', bid: 2, mixedBids: true });
  assert.match(p, /- SB \$2 unless noted\n- Increments of \$1/);
  assert.match(p, /97 cards · EX overall/);
  assert.match(p, /Shipping: \$1\.50 PWE$/);
  assert.equal(p.split('1971 Topps Set Break').length, 2);
});
test('post without a bid line in the template gets one', () => {
  const p = setBreakPost({ header: '', footer: '', title: 'T', count: 3, condition: '', bid: 1, mixedBids: false });
  assert.match(p, /^T\n\n3 cards\n/);
  assert.match(p, /SB \$1$/);
});

test('highlight fits any mix without overlaps or overflow', () => {
  for (const [s, r] of [[0, 1], [4, 0], [6, 94], [0, 100], [1, 2], [3, 17], [6, 194]]) {
    const h = highlightLayout(s, r);
    const boxes = [...h.stars, ...h.rest];
    assert.equal(boxes.length, s + r);
    assert.ok(h.height <= 2048 * 1.3, `${s}/${r} height ${h.height}`);
    boxes.forEach((a, i) => {
      assert.ok(a.x >= 0 && a.x + a.w <= h.width && a.y >= h.banner && a.y + a.h <= h.height, `${s}/${r} box ${i}`);
      for (const b of boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
    });
  }
  const h = highlightLayout(6, 91);
  assert.ok(h.stars[0].w > h.rest[0].w * 1.8);
});

test('post kit lists the post and each comment in order with its photo', () => {
  const kit = postKit({ postBody: 'Hello', highlightUrl: 'https://x/h.jpg', comments: [
    { lotNumber: 1, text: '1. A · SB $1', photoUrl: 'https://x/1.jpg' }, { lotNumber: 2, text: '2. B · SB $1', photoUrl: null }] });
  assert.equal(kit, 'MAIN POST\nHello\n\nMAIN POST PHOTO: https://x/h.jpg\n\n----------\n\nCOMMENT 1\n1. A · SB $1\nPHOTO: https://x/1.jpg\n\n----------\n\nCOMMENT 2\n2. B · SB $1\nPHOTO: none');
});

test('photo names sort in lot order', () => {
  assert.equal(photoFileName(5, L('a', '5', 'José Peña', { brand: 'Topps' })), '005-1971-topps-5-jose-pena.jpg');
});

test('selling one copy leaves the other copy owned', () => {
  const rows = [{ _id: 'a', 'Card #': '5' }, { _id: 'b', 'Card #': '5' }];
  const pick = (refs: { rowId: string | null; cardNumber: string | null }[]) => {
    const s = ownedSelectors(rows, refs);
    return [[...s.rowIds], [...s.cardNumbers]];
  };
  assert.deepEqual(pick([{ rowId: 'b', cardNumber: '5' }]), [['b'], []]);
  assert.deepEqual(pick([{ rowId: null, cardNumber: '5' }]), [[], ['5']]);
  // The row was deleted and added again since it was listed.
  assert.deepEqual(pick([{ rowId: 'gone', cardNumber: '5' }]), [[], ['5']]);
});
