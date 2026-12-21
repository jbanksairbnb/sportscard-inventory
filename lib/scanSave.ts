// Saves a batch of scans a few cards at a time, so a failure part-way through
// costs one card rather than the whole batch, and a retry picks up only what
// is unfinished. Database and storage access is passed in as `io`.
//
// Only relative .ts imports here: this module is loaded directly by `node --test`.

import { applyScanToRow, findRow, gradeToApply } from './scanOrder.ts';
import type { SetRow } from './setSlots.ts';

const GROUP_SIZE = 4;
const WRITE_ATTEMPTS = 4;

export type ScanJob = {
  key: string;
  rowId: string;
  index: number;       // position in the set when the card was picked
  cardNumber: string;
  hasFront: boolean;
  hasBack: boolean;
  override: string;    // raw grade for this card only, '' for none
  wantDraft: boolean;
  status: 'pending' | 'saving' | 'saved' | 'failed';
  error?: string;
  // Kept once uploaded so a retry doesn't upload again.
  frontUrl?: string;
  backUrl?: string;
};

export type ScanIO = {
  upload(job: ScanJob, slot: 1 | 2): Promise<string>;
  readRows(): Promise<{ rows: SetRow[]; version: unknown }>;
  /** False when the set changed since `version` was read. */
  writeRows(rows: SetRow[], version: unknown): Promise<boolean>;
  /** Which of these set rows already have an open listing. */
  listedRowIds(rowIds: string[]): Promise<Set<string>>;
  insertDrafts(rows: SetRow[]): Promise<void>;
};

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function saveScans(
  jobs: ScanJob[],
  opts: { batch: string; replace: boolean },
  io: ScanIO,
  onUpdate: (key: string, patch: Partial<ScanJob>) => void,
): Promise<void> {
  const todo = jobs.filter(j => j.status !== 'saved');
  for (let i = 0; i < todo.length; i += GROUP_SIZE) {
    await saveGroup(todo.slice(i, i + GROUP_SIZE).map(j => ({ ...j })), opts, io, onUpdate);
  }
}

async function saveGroup(
  group: ScanJob[],
  opts: { batch: string; replace: boolean },
  io: ScanIO,
  onUpdate: (key: string, patch: Partial<ScanJob>) => void,
): Promise<void> {
  const fail = (job: ScanJob, error: string) => onUpdate(job.key, { status: 'failed', error });

  const uploaded: ScanJob[] = [];
  await Promise.all(group.map(async job => {
    onUpdate(job.key, { status: 'saving', error: undefined });
    const side = async (slot: 1 | 2) => {
      const field = slot === 1 ? 'frontUrl' : 'backUrl';
      if (!(slot === 1 ? job.hasFront : job.hasBack) || job[field]) return;
      job[field] = await io.upload(job, slot);
      onUpdate(job.key, { [field]: job[field] });
    };
    const results = await Promise.allSettled([side(1), side(2)]);
    const bad = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (bad) fail(job, message(bad.reason));
    else uploaded.push(job);
  }));
  if (uploaded.length === 0) return;

  let written: { job: ScanJob; row: SetRow }[] | null = null;
  try {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS && !written; attempt++) {
      const { rows, version } = await io.readRows();
      const next = [...rows];
      const placed: { job: ScanJob; row: SetRow }[] = [];
      for (const job of uploaded) {
        const at = findRow(rows, job);
        if (at < 0) continue;
        const row = applyScanToRow(rows[at], {
          frontUrl: job.frontUrl ?? null,
          backUrl: job.backUrl ?? null,
          rawGrade: gradeToApply(rows[at], { ...opts, override: job.override }),
        });
        if (!row['_id']) row['_id'] = crypto.randomUUID();
        next[at] = row;
        placed.push({ job, row });
      }
      if (placed.length === 0 || await io.writeRows(next, version)) written = placed;
    }
  } catch (e) {
    for (const job of uploaded) fail(job, `Could not update the set: ${message(e)}`);
    return;
  }
  if (!written) {
    for (const job of uploaded) fail(job, 'The set is being changed somewhere else. Try again.');
    return;
  }

  const done = new Set(written.map(w => w.job.key));
  for (const job of uploaded) if (!done.has(job.key)) fail(job, 'This card is no longer in the set.');

  const wanted = written.filter(w => w.job.wantDraft);
  const failedDrafts = new Set<string>();
  if (wanted.length > 0) {
    try {
      const listed = await io.listedRowIds(wanted.map(w => String(w.row['_id'])));
      const fresh = wanted.filter(w => !listed.has(String(w.row['_id'])));
      if (fresh.length > 0) await io.insertDrafts(fresh.map(w => w.row));
    } catch (e) {
      for (const w of wanted) {
        failedDrafts.add(w.job.key);
        // Remember the id so the retry finds this same row.
        onUpdate(w.job.key, { rowId: String(w.row['_id']) });
        fail(w.job, `Photos saved, but the draft listing failed: ${message(e)}`);
      }
    }
  }
  for (const w of written) {
    if (!failedDrafts.has(w.job.key)) onUpdate(w.job.key, { status: 'saved', rowId: String(w.row['_id']) });
  }
}
