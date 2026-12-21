import test from 'node:test';
import assert from 'node:assert/strict';
import { saveScans, type ScanIO, type ScanJob } from './scanSave.ts';

type Row = Record<string, unknown>;

function setup(n: number) {
  const db = { rows: Array.from({ length: n }, (_, i): Row => ({ _id: `r${i}`, 'Card #': String(i + 1), Owned: 'No' })), version: 1 };
  const drafts: Row[] = [];
  const uploads: string[] = [];
  const io: ScanIO = {
    async upload(job, slot) { uploads.push(`${job.key}:${slot}`); return `url-${job.key}-${slot}`; },
    async readRows() { return { rows: structuredClone(db.rows), version: db.version }; },
    async writeRows(rows, version) {
      if (version !== db.version) return false;
      db.rows = rows; db.version++; return true;
    },
    async listedRowIds(ids) { return new Set(drafts.map(d => String(d.source_row_id)).filter(id => ids.includes(id))); },
    async insertDrafts(rows) { drafts.push(...rows.map(r => ({ source_row_id: r['_id'] }))); },
  };
  const jobs: ScanJob[] = db.rows.map((r, i) => ({
    key: `k${i}`, rowId: String(r['_id']), index: i, cardNumber: String(r['Card #']),
    hasFront: true, hasBack: true, override: '', wantDraft: true, status: 'pending',
  }));
  const opts = { batch: 'EX', replace: false };
  const run = () => saveScans(jobs, opts, io, (k, p) => { Object.assign(jobs.find(j => j.key === k)!, p); });
  return { db, drafts, uploads, io, jobs, run };
}

test('saves every card across groups', async () => {
  const t = setup(10);
  await t.run();
  assert.ok(t.jobs.every(j => j.status === 'saved'));
  assert.ok(t.db.rows.every((r, i) => r.Owned === 'Yes' && r['Raw Grade'] === 'EX' && r['Image 1'] === `url-k${i}-1` && r['Image 2'] === `url-k${i}-2`));
  assert.equal(t.drafts.length, 10);
});

test('one failed upload does not stop the rest, and retry only does that card', async () => {
  const t = setup(6);
  const good = t.io.upload;
  t.io.upload = async (job, slot) => { if (job.key === 'k2' && slot === 2) throw new Error('network'); return good(job, slot); };
  await t.run();
  assert.deepEqual(t.jobs.filter(j => j.status === 'failed').map(j => [j.key, j.error]), [['k2', 'network']]);
  assert.equal(t.db.rows[2].Owned, 'No');
  assert.equal(t.db.rows[5].Owned, 'Yes');
  t.io.upload = good;
  t.uploads.length = 0;
  await t.run();
  assert.deepEqual(t.uploads, ['k2:2']);
  assert.ok(t.jobs.every(j => j.status === 'saved'));
  assert.equal(t.drafts.length, 6);
});

test('an edit made elsewhere during the save survives', async () => {
  const t = setup(2);
  const read = t.io.readRows;
  let first = true;
  t.io.readRows = async () => {
    const r = await read();
    if (first) { first = false; t.db.rows[0] = { ...t.db.rows[0], Notes: 'edited' }; t.db.version++; }
    return r;
  };
  await t.run();
  assert.equal(t.db.rows[0].Notes, 'edited');
  assert.equal(t.db.rows[0]['Image 1'], 'url-k0-1');
});

test('gives up with a clear message when the set keeps changing', async () => {
  const t = setup(1);
  t.io.writeRows = async () => false;
  await t.run();
  assert.equal(t.jobs[0].status, 'failed');
  assert.match(t.jobs[0].error!, /being changed/);
});

test('draft failure is reported and retry never duplicates', async () => {
  const t = setup(2);
  const insert = t.io.insertDrafts;
  // The rows went in but the response was lost.
  t.io.insertDrafts = async rows => { await insert(rows); throw new Error('timeout'); };
  await t.run();
  assert.ok(t.jobs.every(j => j.status === 'failed' && /draft/i.test(j.error!)));
  assert.equal(t.db.rows[0].Owned, 'Yes');
  t.io.insertDrafts = insert;
  await t.run();
  assert.ok(t.jobs.every(j => j.status === 'saved'));
  assert.equal(t.drafts.length, 2);
});

test('a card deleted during scanning is reported, not written elsewhere', async () => {
  const t = setup(3);
  t.db.rows.splice(0, 1);
  await t.run();
  assert.equal(t.jobs[0].status, 'failed');
  assert.match(t.jobs[0].error!, /no longer in the set/);
  assert.equal(t.db.rows[0]['Image 1'], 'url-k1-1');
});

test('old rows without an id get one so their draft can be linked', async () => {
  const t = setup(1);
  delete t.db.rows[0]['_id'];
  t.jobs[0].rowId = '';
  await t.run();
  assert.ok(t.db.rows[0]['_id']);
  assert.equal(t.drafts[0].source_row_id, t.db.rows[0]['_id']);
});

test('no draft unless asked', async () => {
  const t = setup(1);
  t.jobs[0].wantDraft = false;
  await t.run();
  assert.equal(t.drafts.length, 0);
});
