// Which set rows a group of listings came from. A listing made from a set row
// carries that row's id, which tells two copies of a card apart; older ones
// only carry the card number.
//
// No imports: this module is loaded directly by `node --test`.

export function ownedSelectors(
  rows: Record<string, unknown>[],
  refs: { rowId: string | null; cardNumber: string | null }[],
): { rowIds: Set<string>; cardNumbers: Set<string> } {
  const ids = new Set(rows.map(r => String(r['_id'] ?? '')).filter(Boolean));
  const rowIds = new Set<string>();
  const cardNumbers = new Set<string>();
  for (const ref of refs) {
    if (ref.rowId && ids.has(ref.rowId)) rowIds.add(ref.rowId);
    else if (ref.cardNumber) cardNumbers.add(ref.cardNumber.trim());
  }
  return { rowIds, cardNumbers };
}
