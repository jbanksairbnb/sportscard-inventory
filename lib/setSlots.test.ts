import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSetCompletion, gradeNumber, meetsGradedTarget, gradedHofNeeds, isExtraCopy, isHof, slotKey,
} from './setSlots.ts';

test('completion counts distinct card numbers', () => {
  const rows = [
    { 'Card #': '1', Owned: 'Yes' },
    { 'Card #': '1', Owned: 'Yes', 'Extra Copy': 'Yes' },
    { 'Card #': '2', Owned: 'No' },
  ];
  assert.deepEqual(computeSetCompletion(rows), { rowCount: 2, ownedCount: 1, ownedPct: 50 });
});

test('extra copy alone does not own a slot', () => {
  const rows = [
    { 'Card #': '3', Owned: 'No' },
    { 'Card #': '3', Owned: 'Yes', 'Extra Copy': 'Yes' },
  ];
  assert.equal(computeSetCompletion(rows).ownedCount, 0);
});

test('card numbers match trimmed and case-insensitive', () => {
  assert.equal(computeSetCompletion([{ 'Card #': '52' }, { 'Card #': ' 52 ' }]).rowCount, 1);
  assert.equal(computeSetCompletion([{ 'Card #': 't1' }, { 'Card #': 'T1' }]).rowCount, 1);
});

test('blank card numbers are separate slots', () => {
  assert.equal(computeSetCompletion([{ 'Card #': '' }, { 'Card #': '' }]).rowCount, 2);
});

test('empty rows', () => {
  assert.deepEqual(computeSetCompletion([]), { rowCount: 0, ownedCount: 0, ownedPct: 0 });
});

test('flags', () => {
  assert.equal(isExtraCopy({ 'Extra Copy': 'Yes' }), true);
  assert.equal(isExtraCopy({}), false);
  assert.equal(isHof({ HOF: 'Yes' }), true);
  assert.equal(isHof({ HOF: '' }), false);
  assert.equal(slotKey({ 'Card #': ' T1 ' }, 0), 't1');
  assert.equal(slotKey({ 'Card #': '' }, 4), '#row-4');
});

test('gradeNumber', () => {
  assert.equal(gradeNumber('PSA 6'), 6);
  assert.equal(gradeNumber('6.5'), 6.5);
  assert.equal(gradeNumber('8'), 8);
  assert.equal(gradeNumber('EX'), null);
  assert.equal(gradeNumber(''), null);
});

test('meetsGradedTarget', () => {
  const psa6 = { 'Grading Company': 'PSA', Grade: '6' };
  assert.equal(meetsGradedTarget(psa6, { 'Target Condition - Low': '5' }), true);
  assert.equal(meetsGradedTarget(psa6, { 'Target Condition - Low': '7' }), false);
  assert.equal(meetsGradedTarget({ 'Raw Grade': 'EX' }, { 'Target Condition - Low': '5' }), false);
  assert.equal(meetsGradedTarget(psa6, {}), true);
  assert.equal(meetsGradedTarget(psa6, { 'Target Grading Companies': 'SGC, BGS' }), false);
  assert.equal(meetsGradedTarget(psa6, { 'Target Grading Companies': 'SGC, PSA' }), true);
  assert.equal(meetsGradedTarget({ 'Grading Company': 'PSA', Grade: 'Authentic' }, { 'Target Condition - Low': '5' }), false);
});

test('gradedHofNeeds', () => {
  const rows = [
    { 'Card #': '2', HOF: 'Yes', Owned: 'Yes', 'Raw Grade': 'EX', 'Target Condition - Low': '5' },
    { 'Card #': '1', HOF: 'Yes', Owned: 'Yes', 'Grading Company': 'PSA', Grade: '6', 'Target Condition - Low': '5' },
    { 'Card #': '7', Owned: 'No' },
  ];
  assert.deepEqual(gradedHofNeeds(rows), new Set(['2']));
});

test('an extra graded copy does not satisfy the slot', () => {
  const rows = [
    { 'Card #': '5', HOF: 'Yes', Owned: 'Yes', 'Raw Grade': 'EX' },
    { 'Card #': '5', HOF: 'Yes', Owned: 'Yes', 'Extra Copy': 'Yes', 'Grading Company': 'PSA', Grade: '8' },
  ];
  assert.ok(gradedHofNeeds(rows).has('5'));
});
