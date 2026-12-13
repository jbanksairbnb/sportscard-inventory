import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultOrderIds, emptyItem, parseItemRows, planReplaceImport, type CollectionItem } from './collectionItems.ts';

function item(over: Partial<CollectionItem>): CollectionItem {
  return {
    ...emptyItem(), id: 'x', user_id: 'u', value_history: [], sort_order: 0,
    created_at: '', updated_at: '', ...over,
  } as CollectionItem;
}

const sheet = (rows: string[][]) => parseItemRows(rows);

test('parseItemRows reports which columns the file has', () => {
  const p = sheet([['Last Name', 'Description', 'Qty', 'Estimate Value'], ['Mays', '#50', '2', '$40']]);
  assert.deepEqual(new Set(p.columns), new Set(['last_name', 'description', 'qty', 'value']));
});

test('a matched item keeps its photos and owned flag and takes the new value and qty', () => {
  const old = item({ id: 'a', last_name: 'Mays', description: '#50', qty: 1, value: 10,
    image_1: 'front.jpg', image_2: 'back.jpg', owned: false, notes: 'keep me' });
  const p = sheet([['Last Name', 'Description', 'Qty', 'Estimate Value'], ['Mays', '#50', '3', '$25']]);
  const plan = planReplaceImport([old], p.items, p.columns, () => false);
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.inserts.length, 0);
  assert.equal(plan.deletes.length, 0);
  const { patch } = plan.updates[0];
  assert.equal(patch.qty, 3);
  assert.equal(patch.value, 25);
  // Columns the file doesn't have are left alone.
  assert.ok(!('image_1' in patch) && !('image_2' in patch) && !('owned' in patch) && !('notes' in patch));
});

test('Tag # matches before name, so a renamed row still finds its item', () => {
  const old = item({ id: 'a', last_name: 'Mays', description: '#50', tag_number: 'T-1', image_1: 'f.jpg' });
  const p = sheet([['Tag #', 'Last Name', 'Description'], ['t-1', 'Mays', '#50 corrected']]);
  const plan = planReplaceImport([old], p.items, p.columns, () => false);
  assert.equal(plan.updates[0].item.id, 'a');
  assert.equal(plan.updates[0].patch.description, '#50 corrected');
});

test('duplicates match one to one, extras are inserted', () => {
  const a = item({ id: 'a', last_name: 'Mays' });
  const b = item({ id: 'b', last_name: 'Mays' });
  const p = sheet([['Last Name'], ['Mays'], ['Mays'], ['Mays']]);
  const plan = planReplaceImport([a, b], p.items, p.columns, () => false);
  assert.deepEqual(plan.updates.map(u => u.item.id), ['a', 'b']);
  assert.equal(plan.inserts.length, 1);
});

test('items missing from the file are deleted unless linked to a listing', () => {
  const gone = item({ id: 'gone', last_name: 'Aaron' });
  const listed = item({ id: 'listed', last_name: 'Ruth' });
  const p = sheet([['Last Name'], ['Mays']]);
  const plan = planReplaceImport([gone, listed], p.items, p.columns, id => id === 'listed');
  assert.deepEqual(plan.deletes.map(d => d.id), ['gone']);
  assert.deepEqual(plan.keptLinked.map(d => d.id), ['listed']);
  assert.equal(plan.inserts.length, 1);
});

test('without grade columns a typed grade is kept', () => {
  const old = item({ id: 'a', last_name: 'Mays', description: '#50', condition: 'graded', grading_company: 'PSA', grade: '8' });
  const p = sheet([['Last Name', 'Description'], ['Mays', '#50']]);
  const plan = planReplaceImport([old], p.items, p.columns, () => false);
  assert.ok(!('condition' in plan.updates[0].patch));
});

test('with grade columns the file sets the grade', () => {
  const old = item({ id: 'a', last_name: 'Mays', condition: 'graded', grading_company: 'PSA', grade: '8' });
  const p = sheet([['Last Name', 'Grading Company', 'Grade'], ['Mays', 'SGC', '9']]);
  const { patch } = planReplaceImport([old], p.items, p.columns, () => false).updates[0];
  assert.equal(patch.grading_company, 'SGC');
  assert.equal(patch.grade, '9');
});

test('default order: year, then brand, then description with numbers as numbers', () => {
  const rows = [
    item({ id: 'a', year: 1955, brand: 'Topps', description: '#10 Snider' }),
    item({ id: 'b', year: 1955, brand: 'Topps', description: '#2 Mays' }),
    item({ id: 'c', year: 1952, brand: 'Topps', description: '#311 Mantle' }),
    item({ id: 'd', year: 1955, brand: 'Bowman', description: '#100 Aaron' }),
    item({ id: 'e', year: null, brand: 'Topps', description: '#1' }),
    item({ id: 'f', year: 1955, brand: 'topps', description: 'Wax box' }),
    item({ id: 'g', year: 1955, brand: null, description: '#1' }),
  ];
  assert.deepEqual(defaultOrderIds(rows), ['c', 'd', 'b', 'a', 'f', 'g', 'e']);
});
