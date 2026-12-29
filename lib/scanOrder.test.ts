import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectByNumbers, declaredGap, pairScans, removePair, swapPair, markBackMissing, matchProblem,
  gradeToApply, applyScanToRow, findRow, buildScanDraft,
} from './scanOrder.ts';

const rowsFor = (...nums: string[]) => nums.map(n => ({ 'Card #': n }));
const picked = (rows: Record<string, unknown>[], inc: string, exc = '') =>
  selectByNumbers(rows, inc, exc).indexes.map(i => rows[i]['Card #']);

test('range with exceptions', () => {
  assert.deepEqual(picked(rowsFor('1', '2', '3', '4', '5'), '1-5', '2, 4'), ['1', '3', '5']);
});

test('spaces, long dashes and separate numbers', () => {
  const rows = rowsFor('1', '2', '3', '7', '9');
  assert.deepEqual(picked(rows, '1 – 3, 9'), ['1', '2', '3', '9']);
  assert.deepEqual(picked(rows, '1—2 7'), ['1', '2', '7']);
});

test('hyphenated card numbers are not ranges', () => {
  const rows = rowsFor('BB-12', '5-7', '5', '6', '7');
  assert.deepEqual(picked(rows, 'bb-12'), ['BB-12']);
  assert.deepEqual(picked(rows, '5-7'), ['5-7']);
});

test('number order wins over row order', () => {
  assert.deepEqual(picked(rowsFor('10', '2', '100', '1'), '1-100'), ['1', '2', '10', '100']);
});

test('reports numbers not on the checklist and unreadable entries', () => {
  const r = selectByNumbers(rowsFor('1', '3'), '1-3, 9-4', 'xyz');
  assert.deepEqual(r.notFound, ['2', '9-4', 'xyz']);
  assert.deepEqual(r.indexes, [0, 1]);
});

test('an enormous range is refused rather than expanded', () => {
  assert.deepEqual(selectByNumbers(rowsFor('1'), '1-99999999', '').notFound, ['1-99999999']);
});

test('one row per number, preferring the main copy without photos', () => {
  const rows = [
    { 'Card #': '1', 'Extra Copy': 'Yes' },
    { 'Card #': '1', 'Image 1': 'x' },
    { 'Card #': '1' },
  ];
  assert.deepEqual(selectByNumbers(rows, '1', '').indexes, [2]);
  assert.deepEqual(selectByNumbers(rows.slice(0, 2), '1', '').indexes, [1]);
  assert.deepEqual(selectByNumbers(rows.slice(0, 1), '1', '').indexes, [0]);
});

test('a typed stack keeps cards that already have photos', () => {
  const rows = rowsFor(...Array.from({ length: 30 }, (_, i) => String(i + 1))) as Record<string, unknown>[];
  rows[0]['Image 1'] = 'groat';
  const { indexes } = selectByNumbers(rows, '1-27', '2, 10');
  assert.equal(indexes.length, 25);
  assert.equal(indexes[0], 0);
  assert.deepEqual(declaredGap(rows, '1-27', '2, 10', indexes), []);
});

test('names typed cards that are missing from the stack', () => {
  const rows = rowsFor('1', '2', '3', '4');
  assert.deepEqual(declaredGap(rows, '1-4', '2', [2, 3]), [0]);
  assert.deepEqual(declaredGap(rows, '1-4', '1, 2', [2, 3]), []);
  assert.deepEqual(declaredGap(rows, '', '', [2]), []);
  // Cards added by hand, and numbers not on the checklist, are not gaps.
  assert.deepEqual(declaredGap(rows, '1, 99', '', [0, 3]), []);
});

test('another copy of a typed card counts as that card', () => {
  const rows = [{ 'Card #': '1a' }, { 'Card #': '1A', 'Image 1': 'x' }];
  assert.deepEqual(declaredGap(rows, '1a', '', [1]), []);
});

test('hiding graded cards leaves slabs out of a typed stack without a gap', () => {
  const rows = [{ 'Card #': '1' }, { 'Card #': '2', 'Grading Company': 'PSA' }, { 'Card #': '3', 'Grading Company': ' ' }];
  const r = selectByNumbers(rows, '1-4', '', true);
  assert.deepEqual(r, { indexes: [0, 2], notFound: ['4'], graded: [1] });
  assert.deepEqual(declaredGap(rows, '1-3', '', r.indexes, true), []);
  assert.deepEqual(declaredGap(rows, '1-3', '', r.indexes), [1]);
  assert.deepEqual(selectByNumbers(rows, '1-3', ''), { indexes: [0, 1, 2], notFound: [], graded: [] });
  assert.deepEqual(selectByNumbers(rows, '1-3', '2', true).graded, []);
});

test('hiding graded cards uses the raw copy of a number', () => {
  const rows = [{ 'Card #': '1', 'Grading Company': 'PSA' }, { 'Card #': '1', 'Extra Copy': 'Yes' }];
  assert.deepEqual(selectByNumbers(rows, '1', '', true), { indexes: [1], notFound: [], graded: [] });
  assert.deepEqual(selectByNumbers(rows, '1', '').indexes, [0]);
});

const show = (seq: (string | null)[], mode: 'interleaved' | 'fronts-then-backs') =>
  pairScans(seq, mode).map(p => `${p.front ?? '-'}/${p.back ?? '-'}`);

test('pairs duplex and flipped stacks', () => {
  assert.deepEqual(show(['f1', 'b1', 'f2', 'b2'], 'interleaved'), ['f1/b1', 'f2/b2']);
  assert.deepEqual(show(['f1', 'f2', 'f3', 'b3', 'b2', 'b1'], 'fronts-then-backs'), ['f1/b1', 'f2/b2', 'f3/b3']);
});

test('removing a scan moves later scans up', () => {
  const a = ['f1', 'b1', 'xf', 'xb', 'f2', 'b2'];
  assert.deepEqual(show(removePair(a, pairScans(a, 'interleaved')[1]), 'interleaved'), ['f1/b1', 'f2/b2']);
  const b = ['f1', 'xf', 'f2', 'b2', 'xb', 'b1'];
  assert.deepEqual(show(removePair(b, pairScans(b, 'fronts-then-backs')[1]), 'fronts-then-backs'), ['f1/b1', 'f2/b2']);
});

test('a dropped back realigns everything after it', () => {
  const a = ['f1', 'b1', 'f2', 'f3', 'b3'];
  assert.deepEqual(show(markBackMissing(a, pairScans(a, 'interleaved')[1], 'interleaved'), 'interleaved'),
    ['f1/b1', 'f2/-', 'f3/b3']);
  const b = ['f1', 'f2', 'f3', 'b3', 'b1'];
  assert.deepEqual(show(markBackMissing(b, pairScans(b, 'fronts-then-backs')[1], 'fronts-then-backs'), 'fronts-then-backs'),
    ['f1/b1', 'f2/-', 'f3/b3']);
  const c = ['f1', 'f2', 'b1'];
  assert.deepEqual(show(markBackMissing(c, pairScans(c, 'fronts-then-backs')[1], 'fronts-then-backs'), 'fronts-then-backs'),
    ['f1/b1', 'f2/-']);
});

test('swap front and back', () => {
  const a = ['b1', 'f1', 'f2', 'b2'];
  assert.deepEqual(show(swapPair(a, pairScans(a, 'interleaved')[0]), 'interleaved'), ['f1/b1', 'f2/b2']);
});

test('save is blocked unless counts match exactly', () => {
  const p = (seq: (string | null)[]) => pairScans(seq, 'interleaved');
  assert.equal(matchProblem(2, p(['a', 'b', 'c', 'd'])), null);
  assert.match(matchProblem(3, p(['a', 'b', 'c', 'd']))!, /1 card has no scan/);
  assert.match(matchProblem(1, p(['a', 'b', 'c', 'd']))!, /1 extra scan/);
  assert.match(matchProblem(2, p(['a', 'b', 'c']))!, /back/);
  assert.equal(matchProblem(2, p(['a', 'b', 'c', null])), null);
  assert.match(matchProblem(0, [])!, /No cards/);
});

test('grade rules', () => {
  const g = (row: Record<string, unknown>, override = '', replace = false, batch = 'EX') =>
    gradeToApply(row, { batch, override, replace });
  assert.equal(g({}), 'EX');
  assert.equal(g({ 'Raw Grade': 'NM' }), null);
  assert.equal(g({ 'Raw Grade': 'NM' }, '', true), 'EX');
  assert.equal(g({ 'Raw Grade': 'NM' }, 'VG'), 'VG');
  assert.equal(g({ 'Grading Company': 'PSA', Grade: '6' }, 'VG', true), null);
  assert.equal(g({}, '', false, ''), null);
});

test('saving a scan owns the card and drops stale archived photos', () => {
  const r = applyScanToRow({ 'Card #': '1', Owned: 'No', 'Image 1 Archived': 'old', 'Image 2': 'oldback' },
    { frontUrl: 'F', backUrl: null, rawGrade: 'EX' });
  assert.deepEqual(r, { 'Card #': '1', Owned: 'Yes', 'Image 1': 'F', 'Image 2': 'oldback', 'Raw Grade': 'EX' });
});

test('finds a card after rows move, and never the wrong one', () => {
  const rows = [{ _id: 'b', 'Card #': '2' }, { _id: 'a', 'Card #': '1' }, { 'Card #': '9' }];
  assert.equal(findRow(rows, { rowId: 'a', index: 0, cardNumber: '1' }), 1);
  assert.equal(findRow(rows, { rowId: 'zz', index: 0, cardNumber: '2' }), -1);
  assert.equal(findRow(rows, { rowId: '', index: 2, cardNumber: '9' }), 2);
  assert.equal(findRow(rows, { rowId: '', index: 1, cardNumber: '9' }), 2);
  assert.equal(findRow([{ 'Card #': '9' }, { 'Card #': '9' }], { rowId: '', index: 5, cardNumber: '9' }), -1);
});

test('draft is graded and linked to the set row', () => {
  const ctx = { userId: 'u', slug: '1971-topps', year: 1971, brand: 'Topps' };
  const d = buildScanDraft({ _id: 'r1', 'Card #': '5', Player: 'Munson', 'Raw Grade': 'EX', 'Image 1': 'F', 'Image 2': 'B', Cost: '$1,200.50' }, ctx);
  assert.equal(d.title, '1971 Topps #5 Munson EX');
  assert.equal(d.status, 'draft');
  assert.deepEqual([d.source_set_slug, d.source_card_number, d.source_row_id], ['1971-topps', '5', 'r1']);
  assert.deepEqual([d.condition_type, d.raw_grade, d.cost], ['raw', 'EX', 1200.5]);
  assert.deepEqual(d.photos, ['F', 'B']);
  const s = buildScanDraft({ _id: 'r2', 'Card #': '6', 'Grading Company': 'PSA', Grade: '6', 'Raw Grade': 'EX' }, ctx);
  assert.deepEqual([s.condition_type, s.raw_grade, s.grading_company, s.grade], ['graded', null, 'PSA', '6']);
});
