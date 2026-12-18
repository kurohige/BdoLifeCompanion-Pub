/**
 * Bartering > Routes island search: pure matching and the "last amount used for this tier" rule.
 *
 * The map holds about ninety islands, so finding one by panning is slow. The search box lists
 * islands by name and the regions that have islands; picking a region zooms to it, picking an
 * island opens its trade popover.
 */
import type { BarterTier, IslandNode, IslandRegion, RouteLog, Trade } from "$lib/models/bartering";

/** Case, accents, apostrophes and extra spaces do not matter: "Dallae Pier" finds "Dallae  Pier". */
export function foldName(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/['’‘`´]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export type IslandListRow =
	| { kind: "all" }
	| { kind: "region"; region: IslandRegion; count: number }
	| { kind: "island"; node: IslandNode };

/** Regions in the order of `order`, kept only when at least one island belongs to them. */
export function regionCounts(
	nodes: readonly IslandNode[],
	order: readonly IslandRegion[],
): { region: IslandRegion; count: number }[] {
	const counts = new Map<IslandRegion, number>();
	for (const n of nodes) counts.set(n.region, (counts.get(n.region) ?? 0) + 1);
	return order.filter((r) => counts.has(r)).map((r) => ({ region: r, count: counts.get(r) ?? 0 }));
}

/**
 * The rows of the search list.
 * Empty text: "All", then every region that has islands.
 * Typed text: islands whose name starts with it, then islands whose name contains it (each group
 * keeps the incoming order), then the regions whose name contains it. Islands come first so Enter
 * takes the best island, not a region.
 */
export function islandListRows(
	nodes: readonly IslandNode[],
	query: string,
	regionOrder: readonly IslandRegion[],
	regionLabel: (r: IslandRegion) => string,
	limit = 12,
): IslandListRow[] {
	const regions = regionCounts(nodes, regionOrder);
	const q = foldName(query);
	if (!q) return [{ kind: "all" }, ...regions.map((r) => ({ kind: "region" as const, ...r }))];
	const starts: IslandListRow[] = [];
	const contains: IslandListRow[] = [];
	for (const node of nodes) {
		const name = foldName(node.name);
		if (name.startsWith(q)) starts.push({ kind: "island", node });
		else if (name.includes(q)) contains.push({ kind: "island", node });
	}
	const regionRows: IslandListRow[] = regions
		.filter((r) => foldName(regionLabel(r.region)).includes(q))
		.map((r) => ({ kind: "region" as const, ...r }));
	return [...starts, ...contains].slice(0, limit).concat(regionRows);
}

/**
 * The map is centred on an island that the open popover (top right, `popoverWidth` wide with an
 * 8px margin) may cover. Returns how many screen pixels to shift the island to the left of the
 * map centre; 0 when the map is wide enough that the island stays clear of the popover. Never
 * more than keeps the island on screen.
 */
export function popoverShiftPx(mapWidth: number, popoverWidth = 218): number {
	if (!(mapWidth > 0)) return 0;
	const clearance = 40; // half the island's label
	const popoverLeft = mapWidth - popoverWidth - 8;
	const shift = mapWidth / 2 + clearance - popoverLeft;
	return Math.max(0, Math.min(shift, mapWidth / 2 - 30));
}

/**
 * The amount a new trade starts with: the last amount used for `tier`. First in the current route
 * (newest trade first), then in the newest saved route log that has that tier, else 1.
 */
export function startingQty(
	tier: BarterTier,
	currentTrades: readonly Trade[],
	logs: readonly RouteLog[],
): number {
	const lastOf = (trades: readonly Trade[]): number | null => {
		for (let i = trades.length - 1; i >= 0; i--) {
			if (trades[i].receiveTier === tier) return trades[i].qty;
		}
		return null;
	};
	const fromRoute = lastOf(currentTrades);
	if (fromRoute !== null && fromRoute >= 1) return fromRoute;
	const newestFirst = [...logs].sort((a, b) => b.endedAt - a.endedAt);
	for (const log of newestFirst) {
		const q = lastOf(log.trades);
		if (q !== null && q >= 1) return q;
	}
	return 1;
}
