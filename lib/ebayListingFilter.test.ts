import test from 'node:test';
import assert from 'node:assert/strict';
import { titleMatchesCardNumber, isReprint, hasGradeQualifier, variantMismatch, rejectListing } from './ebayListingFilter.ts';

const base = { setTitle: '1961 Topps — Base Set', brand: 'Topps' };

test('card number: stated number must match', () => {
  assert.equal(titleMatchesCardNumber('1961 Topps #315, Earl Battey, Minnesota Twins, VG', '582'), false);
  assert.equal(titleMatchesCardNumber('4581* 1961 Topps # 582 Earl Battey AS Ex/Ex-Mt', '582'), true);
  assert.equal(titleMatchesCardNumber('1967 TOPPS RON CAMPBELL CARD NO:497 NEAR MINT CONDITION', '497'), true);
  assert.equal(titleMatchesCardNumber('1965 Topps - #510  Ernie Banks - Chicago Cubs - ExMt', '510'), true);
});

test('card number: bare number accepted, year ignored', () => {
  assert.equal(titleMatchesCardNumber('1969 Topps Willie Mays 190 EX', '190'), true);
  assert.equal(titleMatchesCardNumber('1969 Topps Willie Mays EX', '69'), false);
  assert.equal(titleMatchesCardNumber('Topps 1965 National League 1964 Strikeout Leaders EX', '12'), false);
});

test('reprints are rejected', () => {
  assert.equal(isReprint('1998 TOPPS ROBERTO CLEMENTE FINEST #11 1965 REPRINT W/COATING PIRATES NM'), true);
  assert.equal(isReprint('1955 Topps Hank Aaron #47 RP'), true);
  assert.equal(isReprint('1955 Topps #47 Hank Aaron - SGC 5'), false);
});

test('grade qualifiers are rejected', () => {
  assert.equal(hasGradeQualifier('1971 Topps Jim Lonborg #577 PSA 8 (OC)'), true);
  assert.equal(hasGradeQualifier('1972 Topps Baseball Gil Hodges #465 PSA 8 oc METS NM-MT HOF'), true);
  assert.equal(hasGradeQualifier('1965 TOPPS #330 WHITEY FORD YANKEES EX(OC) E04487'), true);
  assert.equal(hasGradeQualifier('1965 Topps - #510  Ernie Banks - Chicago Cubs - ExMt MC'), true);
  assert.equal(hasGradeQualifier('1965 TOPPS #513 NEW YORK YANKEES TEAM CARD 1st Place EX'), false);
  assert.equal(hasGradeQualifier('1965 Topps Dennis McLain Rookie #236 EX'), false);
  assert.equal(hasGradeQualifier('1972 TOPPS # 22 ROB GARDNER YANKEES PSA 8 NM/MT'), false);
});

test('product variants must line up with the set', () => {
  const mini = { setTitle: '1975 Topps Mini Graded Set', brand: 'Topps' };
  assert.equal(variantMismatch('BOBBY BONDS 1975 TOPPS BASEBALL #55 PSA 8', mini.setTitle, mini.brand), 'mini');
  assert.equal(variantMismatch('1975 Topps Mini #55 Bobby Bonds PSA 8', mini.setTitle, mini.brand), null);
  assert.equal(variantMismatch('1975 Topps Mini #55 Bobby Bonds PSA 8', '1975 Topps — Base Set', 'Topps'), 'mini');
  assert.equal(variantMismatch('EX+ ERNIE BANKS 1965 Topps Vintage Embossed Baseball Card', '1965 Topps — Base Set', 'Topps'), 'embossed');
  assert.equal(variantMismatch('1969 Topps #190 Willie Mays SF Giants EX', '1969 Topps — Base Set', 'Topps'), null);
});

test('rejectListing combines the checks', () => {
  assert.equal(rejectListing('1961 Topps #568, Bill Skowron, NY Yankees, EX EXMT, Print Line', { cardNumber: '568', ...base }), null);
  assert.equal(rejectListing('1961 Topps - League Leaders Bill Skowron #42 - EX', { cardNumber: '568', ...base }), 'card-number');
});
