import test from 'node:test';
import assert from 'node:assert/strict';
import { bidsToLike, checkBid, deadline, HOUR, timeLeft, viewOf, type BidEvent, type ClockLot } from './bidClock.ts';

const T = Date.parse('2026-12-22T12:00:00Z');
const iso = (h: number) => new Date(T + h * HOUR).toISOString();
let n = 0;
const E = (amount: number | null, who: string | null, bidAt: number | null, extra: Partial<BidEvent> = {}): BidEvent => ({
  id: `e${++n}`, amount, bidder_id: who ? `id-${who.toLowerCase()}` : null, bidder_name: who, created_at: iso(0), bid_at: bidAt === null ? null : iso(bidAt), outbid_liked_at: null, ...extra,
});
const L = (current: number | null, who: string | null, extra: Partial<ClockLot> = {}): ClockLot => ({
  status: 'open', starting_bid: 1, current_bid: current, bidder_id: who ? `id-${who.toLowerCase()}` : null, bidder_name: who, closed_at: null, winner_told_at: null, ...extra,
});

test('the clock runs from the Facebook time of the high bid', () => {
  const ev = [E(5, 'Ann', -30), E(8, 'Bob', -23)];
  assert.equal(deadline(L(8, 'Bob'), ev), T + HOUR);
  assert.equal(viewOf(L(8, 'Bob'), ev, T), 'soon');
  assert.equal(viewOf(L(8, 'Bob'), ev, T + HOUR), 'ready');
  assert.equal(viewOf(L(8, 'Bob'), ev, T - 10 * HOUR), 'active');
});

test('an old losing bid entered late does not restart the clock', () => {
  const ev = [E(8, 'Bob', -23), E(5, 'Ann', null, { created_at: iso(-1) })];
  assert.equal(deadline(L(8, 'Bob'), ev), T + HOUR);
});

test('without a Facebook time the entry time is used', () => {
  assert.equal(deadline(L(8, 'Bob'), [E(8, 'Bob', null, { created_at: iso(-2) })]), T + 22 * HOUR);
});

test('views for cards with no bid, no history, and closed cards', () => {
  assert.equal(viewOf(L(null, null), [], T), 'none');
  assert.equal(viewOf(L(8, 'Bob'), [], T + 99 * HOUR), 'active');
  assert.equal(viewOf(L(8, 'Bob', { status: 'paid' }), [], T), 'sold');
  assert.equal(viewOf(L(null, null, { status: 'no_sale' }), [], T), 'unsold');
});

test('each beaten bidder is listed once, with their latest bid', () => {
  const ev = [E(5, 'Ann', -5), E(6, 'Bob', -4), E(7, 'Ann', -3), E(8, 'Cy', -2)];
  const list = bidsToLike(L(8, 'Cy'), ev);
  assert.deepEqual(list.map(x => [x.bidder, x.amount, x.eventIds.length]), [['Bob', 6, 1], ['Ann', 7, 2]]);
});

test('the leader is never listed, and a liked bidder comes back only after a new beaten bid', () => {
  const ann = E(5, 'Ann', -5, { outbid_liked_at: iso(-3) });
  assert.deepEqual(bidsToLike(L(6, 'Bob'), [ann, E(6, 'Bob', -4)]), []);
  const again = bidsToLike(L(8, 'Bob'), [ann, E(6, 'Bob', -4), E(7, 'Ann', -3), E(8, 'Bob', -2)]);
  assert.deepEqual(again.map(x => [x.bidder, x.amount]), [['Ann', 7]]);
  assert.deepEqual(bidsToLike(L(8, 'Bob', { status: 'sold' }), [E(7, 'Ann', -3), E(8, 'Bob', -2)]), []);
});

const check = (lot: ClockLot, ev: BidEvent[], amount: number, bidder: string, at: number) => checkBid(lot, ev, { amount, bidder, at: T + at * HOUR }, T);

test('new bids lead only when higher', () => {
  const ev = [E(8, 'Bob', -5)];
  assert.deepEqual(check(L(8, 'Bob'), ev, 9, 'Ann', -1), { kind: 'new', leads: true });
  assert.deepEqual(check(L(8, 'Bob'), ev, 8, 'Ann', -1), { kind: 'new', leads: false });
  assert.deepEqual(check(L(null, null), [], 1, 'Ann', -1), { kind: 'new', leads: true });
});

test('the same bid seen again is a repeat, whatever the spacing or case', () => {
  const ev = [E(8, 'Bob Smith', -5)];
  const r = check(L(8, 'Bob Smith'), ev, 8, ' bob  smith ', -5);
  assert.equal(r.kind, 'repeat');
  const unnamed = check(L(8, null), [E(8, null, null)], 8, 'Ann', -1);
  assert.equal(unnamed.kind, 'repeat');
});

test('late, early, low and closed bids are refused', () => {
  const ev = [E(8, 'Bob', -25)];
  assert.match((check(L(8, 'Bob'), ev, 9, 'Ann', -0.5) as { reason: string }).reason, /Too late/);
  assert.equal(check(L(8, 'Bob'), ev, 9, 'Ann', -2).kind, 'new');
  assert.match((check(L(8, 'Bob'), ev, 9, 'Ann', 3) as { reason: string }).reason, /future/);
  assert.match((check(L(null, null, { starting_bid: 5 }), [], 2, 'Ann', -1) as { reason: string }).reason, /starting bid of \$5/);
  assert.match((check(L(8, 'Bob', { status: 'sold' }), ev, 9, 'Ann', -2) as { reason: string }).reason, /closed/);
  assert.equal(check(L(8, 'Bob'), ev, 9, '', -2).kind, 'refuse');
  assert.equal(check(L(8, 'Bob'), ev, 9, 'Ann', NaN).kind, 'refuse');
});

test('time left', () => {
  assert.equal(timeLeft(90 * 60000), '1h 30m left');
  assert.equal(timeLeft(-5 * 60000), 'ended 5m ago');
});
