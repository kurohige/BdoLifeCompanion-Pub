/**
 * Keeps a list's row order fixed while one of its number boxes has the focus.
 *
 * The shopping list sorts by what is still missing, so typing a digit into a "Have" box moves the
 * row, the browser drops the focus and the rest of the number is lost. The caller records the ids
 * in their order when the focus enters the list and passes them here until the focus leaves; the
 * rows keep their live data (numbers, ticks), only the order is held.
 */
export function holdOrder<T>(rows: readonly T[], frozenIds: readonly string[] | null, idOf: (row: T) => string): readonly T[] {
	if (frozenIds === null) return rows;
	const byId = new Map(rows.map((r) => [idOf(r), r] as const));
	const out: T[] = [];
	for (const id of frozenIds) {
		const r = byId.get(id);
		if (r !== undefined) {
			out.push(r);
			byId.delete(id);
		}
	}
	// A row that appeared while typing goes last, in the order it came.
	for (const r of rows) if (byId.has(idOf(r))) out.push(r);
	return out;
}
