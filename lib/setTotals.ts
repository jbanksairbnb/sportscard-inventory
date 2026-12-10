// A set's stored totals (sets.total_cost / total_value / gain_loss) cover the
// cards you OWN — rows marked Owned = Yes — the same cards the Value Tracker
// counts. Want-list rows (and sold rows marked Not Owned) can carry a Value as
// a price target, but they are not part of what the collection is worth.
//
// The database computes the same thing in the sets_compute_totals trigger
// (supabase/migrations/20261204_sets_owned_totals.sql), so writers that change
// rows without recomputing totals still leave them right. Keep the two in step.

type Row = Record<string, unknown>;

export function parseMoneyCell(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[$,]/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function isOwnedRow(r: Row | null | undefined): boolean {
  return String(r?.['Owned'] ?? '') === 'Yes';
}

export function computeSetTotals(rows: Row[] | null | undefined) {
  let totalCost = 0, totalValue = 0;
  for (const r of rows || []) {
    if (!isOwnedRow(r)) continue;
    totalCost += parseMoneyCell(r['Cost']);
    totalValue += parseMoneyCell(r['Value']);
  }
  return { totalCost, totalValue, gainLoss: totalValue - totalCost };
}
