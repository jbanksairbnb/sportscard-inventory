// Slot rules for a set: one "slot" per card number. A set can hold several
// copies of a card (rows with the same Card #); rows flagged "Extra Copy"
// are owned duplicates that don't fill the slot. Hall of Famer rows carry
// "HOF": "Yes", and the graded-HOF view lists HOF slots with no graded copy
// at target yet.
//
// No imports: this module is loaded directly by `node --test`.

export type SetRow = Record<string, unknown>;

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v)).trim();

export function isExtraCopy(row: SetRow): boolean {
  return str(row['Extra Copy']) === 'Yes';
}

export function isHof(row: SetRow): boolean {
  return str(row['HOF']) === 'Yes';
}

export function slotKey(row: SetRow, index: number): string {
  const n = str(row['Card #']).toLowerCase();
  return n || `#row-${index}`;
}

export function computeSetCompletion(rows: SetRow[]): { rowCount: number; ownedCount: number; ownedPct: number } {
  const slots = new Map<string, boolean>();
  (rows || []).forEach((r, i) => {
    if (isExtraCopy(r)) return;
    const k = slotKey(r, i);
    const owned = str(r['Owned']) === 'Yes';
    slots.set(k, (slots.get(k) ?? false) || owned);
  });
  const rowCount = slots.size;
  let ownedCount = 0;
  for (const o of slots.values()) if (o) ownedCount++;
  return { rowCount, ownedCount, ownedPct: rowCount ? (ownedCount / rowCount) * 100 : 0 };
}

export function gradeNumber(grade: unknown): number | null {
  const s = str(grade).replace(/^[A-Za-z]+\s+/, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

export function meetsGradedTarget(copy: SetRow, target: SetRow): boolean {
  const company = str(copy['Grading Company']);
  if (!company) return false;
  const low = str(target['Target Condition - Low']);
  if (low) {
    const want = gradeNumber(low);
    const have = gradeNumber(copy['Grade']);
    if (want !== null && (have === null || have < want)) return false;
  }
  const companies = str(target['Target Grading Companies']);
  if (companies) {
    const allowed = companies.split(',').map(c => c.trim().toLowerCase()).filter(Boolean);
    if (allowed.length && !allowed.includes(company.toLowerCase())) return false;
  }
  return true;
}

export function gradedHofNeeds(rows: SetRow[]): Set<string> {
  const slots = new Map<string, SetRow[]>();
  (rows || []).forEach((r, i) => {
    if (isExtraCopy(r)) return;
    const k = slotKey(r, i);
    const list = slots.get(k) ?? [];
    list.push(r);
    slots.set(k, list);
  });
  const needs = new Set<string>();
  for (const [k, list] of slots) {
    const hofRow = list.find(isHof);
    if (!hofRow) continue;
    const met = list.some(r => str(r['Owned']) === 'Yes' && meetsGradedTarget(r, hofRow));
    if (!met) needs.add(k);
  }
  return needs;
}
