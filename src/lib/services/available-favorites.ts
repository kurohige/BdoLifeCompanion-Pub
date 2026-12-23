export function countAvailableFavorites(savedIds: readonly string[], availableIds: ReadonlySet<string>): number {
	const matchingIds = new Set<string>();
	for (const id of savedIds) {
		if (availableIds.has(id)) matchingIds.add(id);
	}
	return matchingIds.size;
}
