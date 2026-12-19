import test from 'node:test';
import assert from 'node:assert/strict';
import { computeValueStats, gradeOf, parsePrice, parseSaleDate, parseSales, salesForList, salesToCsv, type ValueSale } from './lotValueReport.ts';

test('parseSaleDate reads the common formats', () => {
  assert.equal(parseSaleDate('2026-11-28'), '2026-11-28');
  assert.equal(parseSaleDate('11/28/2026'), '2026-11-28');
  assert.equal(parseSaleDate('11/28/26'), '2026-11-28');
  assert.equal(parseSaleDate('Nov 28, 2026'), '2026-11-28');
  assert.equal(parseSaleDate('Sept 3 2026'), '2026-09-03');
  assert.equal(parseSaleDate('28 Nov 2026'), '2026-11-28');
  assert.equal(parseSaleDate('2026-02-30'), null);
  assert.equal(parseSaleDate('soon'), null);
});

test('parsePrice strips currency formatting', () => {
  assert.equal(parsePrice('$1,234.50'), 1234.5);
  assert.equal(parsePrice(316), 316);
  assert.equal(parsePrice('—'), null);
  assert.equal(parsePrice('0'), null);
});

test('gradeOf tells raw from slabbed, from the grade or the title', () => {
  assert.deepEqual(gradeOf('EX+', null), { grade: 'EX+', graded: false });
  assert.deepEqual(gradeOf('psa 6', null), { grade: 'PSA 6', graded: true });
  assert.deepEqual(gradeOf(null, '1963 Topps Clemente #540 SGC 4.5 VG-EX+'), { grade: 'SGC 4.5', graded: true });
  assert.deepEqual(gradeOf(null, '1963 Topps Roberto Clemente #540 EX'), { grade: null, graded: false });
});

test('parseSales reads CSV with flexible headers, newest first', () => {
  const csv = [
    'Sale Date,Sold Price,Condition,Listing Title,Source,Link',
    '11/28/2026,$275.00,EX,1963 Topps Clemente,eBay,https://ebay.com/itm/1',
    '2026-12-14,835,PSA 7,1963 Topps Clemente PSA 7,eBay,',
    'bad,12,,,,',
  ].join('\n');
  const { sales, errors } = parseSales(csv);
  assert.equal(sales.length, 2);
  assert.equal(sales[0].date, '2026-12-14');
  assert.equal(sales[0].graded, true);
  assert.equal(sales[1].url, 'https://ebay.com/itm/1');
  assert.equal(errors.length, 1);
});

test('parseSales reads tab-separated paste and JSON', () => {
  assert.equal(parseSales('Date\tPrice\n2026-01-02\t100').sales.length, 1);
  const j = parseSales(JSON.stringify({ sales: [{ date: '2026-01-02', price: '$100', grade: 'VG' }] }));
  assert.equal(j.sales[0].grade, 'VG');
  assert.match(parseSales('Title\nfoo').errors[0], /Date column/);
});

test('salesToCsv round-trips', () => {
  const { sales } = parseSales('Date,Price,Grade,Title\n2026-01-02,100,EX,"Clemente, Bob"');
  assert.deepEqual(parseSales(salesToCsv(sales)).sales, sales);
});

test('computeValueStats: recent average, range, graded context, bid gap', () => {
  const { sales } = parseSales([
    'Date,Price,Grade',
    '2025-11-01,999,EX',          // outside the 12-month window
    '2026-01-10,300,EX',
    '2026-03-10,200,EX+',
    '2026-05-10,400,EX',
    '2026-07-10,300,EX',
    '2026-09-10,300,EX',
    '2026-11-10,300,EX',
    '2026-06-01,600,PSA 6',
    '2026-08-01,630,PSA 6',
    '2026-12-14,835,PSA 7',
  ].join('\n'));
  const st = computeValueStats(sales, 150, '2026-12-15');
  assert.equal(st.raw.length, 6);
  assert.equal(st.raw[0].date, '2026-01-10');
  assert.equal(st.recentAvg, 300); // last five raw: 200,400,300,300,300
  assert.deepEqual(st.all && [st.all.count, st.all.min, st.all.max], [6, 200, 400]);
  assert.deepEqual(st.graded.map(g => [g.grade, g.count, g.avg, g.latest.price]), [['PSA 6', 2, 615, 630], ['PSA 7', 1, 835, 835]]);
  assert.equal(st.bidVsRecent, -0.5);
  assert.equal(computeValueStats(sales, null, '2026-12-15').bidVsRecent, null);
});

test('salesForList puts the newest first and caps the rows', () => {
  const s = (date: string, price: number, graded = false): ValueSale => ({ date, price, grade: graded ? 'PSA 6' : 'EX', graded, title: null, venue: null, url: null });
  const sales = [s('2026-11-08', 360.99, true), s('2026-12-13', 342, true), s('2026-01-02', 90), s('2026-12-06', 420, true)];
  const out = salesForList(sales, 3);
  assert.deepEqual(out.rows.map(r => r.date), ['2026-12-13', '2026-12-06', '2026-11-08']);
  assert.equal(out.more, 1);
  assert.equal(salesForList([], 10).rows.length, 0);
  assert.equal(salesForList(sales, 10).more, 0);
});

test('salesForList averages the listed sales and compares the bid', () => {
  const s = (date: string, price: number): ValueSale => ({ date, price, grade: 'PSA 6', graded: true, title: null, venue: null, url: null });
  const sales = [s('2026-12-13', 342), s('2026-12-06', 420), s('2026-12-06', 307.5), s('2026-11-19', 650), s('2026-11-18', 360), s('2026-11-08', 360.99), s('2025-01-01', 1)];
  const out = salesForList(sales, 6, 200);
  assert.equal(Math.round(out.avg! * 100) / 100, 406.75);
  assert.equal(Math.round(out.bidVsAvg! * 100), -51);
  assert.equal(salesForList(sales, 6, null).bidVsAvg, null);
  assert.equal(salesForList([], 6, 200).avg, null);
});
