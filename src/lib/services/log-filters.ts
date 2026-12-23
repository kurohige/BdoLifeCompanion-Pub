import type { RouteLog } from "$lib/models/bartering";
import type { BarterLogsRange } from "$lib/stores/ui-state";
import type { CraftingSession } from "$lib/stores/crafting-log";
import { rangeStart } from "./dashboard-data";
import { nameMatches, renamedRecipeName } from "./recipe-renames";

export function routeLogSummary<T extends Pick<RouteLog, "startedAt" | "totalSilver" | "durationSeconds">>(
	rows: readonly T[], range: BarterLogsRange, now: Date,
) {
	const period = range === "week" ? "7d" : range === "month" ? "30d" : range;
	const start = rangeStart(period, now)?.getTime();
	const end = now.getTime();
	const logs: T[] = [];
	let totalSilver = 0;
	let totalDuration = 0;
	for (const row of rows) {
		if (start !== undefined && !(row.startedAt >= start && row.startedAt <= end)) continue;
		logs.push(row);
		totalSilver += row.totalSilver;
		totalDuration += row.durationSeconds;
	}
	return { logs, totalSilver, totalDuration };
}

export function filterCraftLog<T extends Pick<CraftingSession, "category" | "recipeName">>(
	rows: readonly T[], category: string, search: string,
) {
	const query = search.trim().toLowerCase();
	if (category === "all" && !query) return rows;
	// Old entries retain the saved label. Search both names without rewriting history.
	return rows.filter((row) =>
		(category === "all" || row.category.toLowerCase() === category) &&
		(!query || nameMatches(renamedRecipeName(row.recipeName), query)),
	);
}
