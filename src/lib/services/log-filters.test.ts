import { describe, expect, it } from "vitest";
import { filterCraftLog, routeLogSummary } from "./log-filters";

describe("Barter Logs", () => {
	const now = new Date(2026, 11, 22, 12);
	const midnight = new Date(2026, 11, 22).getTime();
	const row = (startedAt: number) => ({ startedAt, totalSilver: 70, durationSeconds: 30 });
	it("uses local midnight for the list and its totals, including now", () => {
		const rows = [row(+now + 1), row(+now), row(midnight), row(midnight - 1)];
		expect(routeLogSummary(rows, "today", now)).toEqual({
			logs: rows.slice(1, 3), totalSilver: 140, totalDuration: 60,
		});
		expect(routeLogSummary(rows, "all", now).logs).toEqual(rows);
		expect(routeLogSummary(rows, "today", new Date(2026, 11, 23))).toEqual({
			logs: [], totalSilver: 0, totalDuration: 0,
		});
	});
	it.each([["week", 7], ["month", 30]] as const)("moves the %s boundary as time passes", (range, days) => {
		const start = +now - days * 86_400_000;
		const rows = [row(+now + 1), row(start), row(start - 1)];
		expect(routeLogSummary(rows, range, now).logs).toEqual([rows[1]]);
		expect(routeLogSummary(rows, range, new Date(+now + 1)).logs).toEqual([rows[0]]);
	});
});

describe("Craft log search", () => {
	const rows = [
		{ category: "Alchemy", recipeName: "Elixir of Deep Sea" },
		{ category: "alchemy", recipeName: "Perfume of Deep Sea" },
		{ category: "cooking", recipeName: "Seafood" },
	];
	it.each(["  PERFUME OF DEEP SEA ", " Elixir of Deep Sea "])("matches both saved names for %s", (query) => {
		expect(filterCraftLog(rows, "all", query)).toEqual(rows.slice(0, 2));
	});
	it("combines category and text and preserves order", () => {
		expect(filterCraftLog(rows, "alchemy", " sea ")).toEqual(rows.slice(0, 2));
		expect(filterCraftLog(rows, "all", "  ")).toBe(rows);
	});
});
