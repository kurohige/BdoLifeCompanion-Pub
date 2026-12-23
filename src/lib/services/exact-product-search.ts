/** Promote exact output and input names while keeping the chosen sort within each group. */
export function exactRecipeMatchesFirst<T>(
	rows: T[],
	query: string,
	nameOf: (row: T) => string,
	usesExactInput: (row: T, queryLower: string) => boolean,
): T[] {
	const q = query.trim().toLowerCase();
	if (!q) return rows;
	const exact: T[] = [];
	const uses: T[] = [];
	const rest: T[] = [];
	for (const row of rows) {
		const group = nameOf(row).toLowerCase() === q ? exact : usesExactInput(row, q) ? uses : rest;
		group.push(row);
	}
	return exact.length || uses.length ? exact.concat(uses, rest) : rows;
}
