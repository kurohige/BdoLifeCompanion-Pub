// New York: clocks go forward on 2026-03-08 and back on 2026-11-01. Set before the first Date.
process.env.TZ = "America/New_York";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CraftingSession } from "$lib/stores/crafting-log";
import type { GrindingSession } from "$lib/stores/grinding";
import type { RouteLog, Trade } from "$lib/models/bartering";
import {
	collectSessions,
	createRecipeLookup,
	dailySilver,
	dayLabelKind,
	earningsTable,
	localDay,
	previousPeriod,
	rangeStart,
	sessionsInRange,
	silverChange,
	topItems,
	totalsOf,
	craftsWithoutSilver,
	MIN_LIVE_RATED_SECONDS,
	silverPerHour,
	type DashboardLogs,
} from "./dashboard-data";

const local = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);
let seq = 0;

/** A grinding session of one loot line, so `silver` is exactly its silver. */
function grind(at: Date, silver: number, seconds = 3600, spot = "Gyfin Upper"): GrindingSession {
	return {
		id: `g${seq++}`,
		timestamp: at.toISOString(),
		spotId: spot,
		spotName: spot,
		durationSeconds: seconds,
		loot: [{ itemId: "dust", itemName: "Ancient Spirit Dust", count: 1, value: silver }],
	};
}
function craft(at: Date, recipeId: string, recipeName: string, yielded: number, silver?: number): CraftingSession {
	return { id: `c${seq++}`, timestamp: at.toISOString(), recipeId, recipeName, category: "cooking", mastery: 0, crafted: yielded, yielded, canCraft: 0, silverEarned: silver };
}
function trade(tier: number, qty: number, each: number, name = "Pirate's Key", sp?: true): Trade {
	return { id: `t${seq++}`, ts: 0, nodeId: "n", receiveName: name, receiveTier: tier as Trade["receiveTier"], receiveSp: sp, qty, silverPerUnit: each };
}
function route(at: Date, seconds: number, trades: Trade[], extra: Partial<RouteLog> = {}): RouteLog {
	return {
		id: `r${seq++}`,
		date: at.toISOString().slice(0, 10),
		startedAt: at.getTime(),
		endedAt: at.getTime() + seconds * 1000,
		durationSeconds: seconds,
		trades,
		totalSilver: trades.reduce((sum, t) => sum + t.qty * t.silverPerUnit, 0),
		totalQty: 0,
		visitedNodeIds: [],
		parleyMax: 0,
		parleySpent: 0,
		parleyRefilled: 0,
		barterLevelAtStart: "Beginner 1",
		hasValuePackAtStart: false,
		...extra,
	};
}
const bySavedName = (id: string, name: string) => ({ key: id || name, name });
const collect = (logs: Partial<DashboardLogs>, recipeOf = bySavedName) =>
	collectSessions({ grinding: [], hunting: [], crafting: [], bartering: [], ...logs }, recipeOf);

it("keeps the saved kind and ID after sorting and filtering, including a row beyond 100", () => {
	const rows = Array.from({ length: 123 }, (_, i) => grind(local(2026, 11, 1, 0, i), i));
	const oldest = rows[0];
	const sessions = collect({ grinding: rows, hunting: [{ ...oldest, spotName: "Other activity" }] });
	const matching = sessions.filter((s) => s.picture?.entryId === oldest.id);
	expect(matching.map((s) => s.picture)).toEqual([
		{ kind: "grinding", entryId: oldest.id }, { kind: "hunting", entryId: oldest.id },
	]);
	expect(sessions.filter((s) => s.activity === "grinding")[122].picture).toEqual(matching[0].picture);
	expect(totalsOf(sessions).sessions).toBe(124);
});

it("offers no picture for bundled samples or empty sessions, while keeping their Dashboard totals", () => {
	const samples = (kind: string) => JSON.parse(readFileSync(`static/data/sample/${kind}_log.json`, "utf8"));
	const rows = collect({ grinding: samples("grinding"), hunting: samples("hunting") });
	expect(rows.length).toBeGreaterThan(0);
	expect(rows.every((row) => row.picture === undefined)).toBe(true);
	const timer = { ...grind(local(2026, 11, 1), 0), loot: [] };
	const loot = grind(local(2026, 11, 1), 5, 0);
	const empty = { ...timer, id: "empty", durationSeconds: 0 };
	expect(collect({ grinding: [timer, loot, empty] }).map((row) => row.picture?.entryId))
		.toEqual([timer.id, loot.id, undefined]);
});

/** Every number in a result is a real one (null is allowed, NaN and Infinity are not). */
function expectRealNumbers(value: unknown): void {
	if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
	else if (value && typeof value === "object") Object.values(value).forEach(expectRealNumbers);
}

it("the test time zone is in effect", () => {
	expect(local(2026, 7, 1).getTimezoneOffset()).toBe(240);
	expect(local(2026, 12, 1).getTimezoneOffset()).toBe(300);
});

describe("local days", () => {
	it("a session just after midnight belongs to the new day, one just before to the old", () => {
		// 23:50 and 00:10 in New York are the same day in UTC.
		expect(localDay(local(2026, 12, 15, 23, 50))).toBe("2026-12-15");
		expect(localDay(local(2026, 12, 16, 0, 10))).toBe("2026-12-16");
		expect(localDay(new Date("2026-12-16T03:00:00Z"))).toBe("2026-12-15");
	});

	it("names today and yesterday, also over a month and a year end", () => {
		const now = local(2027, 1, 1, 0, 5);
		expect(dayLabelKind(local(2027, 1, 1).getTime(), now)).toBe("today");
		expect(dayLabelKind(local(2026, 12, 31, 23, 59).getTime(), now)).toBe("yesterday");
		expect(dayLabelKind(local(2026, 12, 30, 23, 59).getTime(), now)).toBe("date");
		expect(dayLabelKind(NaN, now)).toBeNull();
	});
});

describe("ranges", () => {
	it("Today starts at local midnight and is compared with yesterday up to the same time", () => {
		const now = local(2026, 12, 16, 9, 30, 15);
		expect(rangeStart("today", now)).toEqual(local(2026, 12, 16));
		expect(previousPeriod("today", now)).toEqual({ start: local(2026, 12, 15), end: local(2026, 12, 15, 9, 30, 15) });
	});

	it("at midnight there is nothing of yesterday to compare with", () => {
		const { start, end } = previousPeriod("today", local(2026, 12, 16))!;
		expect(start).toEqual(end);
		expect(silverChange(collect({ grinding: [grind(local(2026, 12, 15, 22), 5)] }), "today", local(2026, 12, 16))).toBe(0);
	});

	it("crosses a month end and a year end", () => {
		expect(previousPeriod("today", local(2026, 3, 1, 8))).toEqual({ start: local(2026, 2, 28), end: local(2026, 2, 28, 8) });
		expect(previousPeriod("today", local(2027, 1, 1, 8))).toEqual({ start: local(2026, 12, 31), end: local(2026, 12, 31, 8) });
	});

	it("uses the clock's time on the days the clocks change", () => {
		// 23 hours long and 25 hours long: "the same time" is still 10:00.
		for (const day of [8, 9]) expect(previousPeriod("today", local(2026, 3, day, 10))!.end).toEqual(local(2026, 3, day - 1, 10));
		for (const day of [1, 2]) expect(previousPeriod("today", local(2026, 11, day, 10))!.start).toEqual(local(2026, 11, day - 1));
		expect(previousPeriod("today", local(2026, 11, 1, 10))!.end).toEqual(local(2026, 10, 31, 10));
	});

	it("7 and 30 days are that many times 24 h, compared with the same length before", () => {
		const now = local(2026, 12, 16, 12);
		for (const [range, days] of [["7d", 7], ["30d", 30]] as const) {
			const length = days * 86_400_000;
			expect(now.getTime() - rangeStart(range, now)!.getTime()).toBe(length);
			const before = previousPeriod(range, now)!;
			expect(before.end).toEqual(rangeStart(range, now));
			expect(before.end.getTime() - before.start.getTime()).toBe(length);
		}
	});

	it("All time has no start and no comparison", () => {
		expect(rangeStart("all", new Date())).toBeNull();
		expect(previousPeriod("all", new Date())).toBeNull();
		expect(silverChange(collect({ grinding: [grind(local(2026, 1, 1), 5)] }), "all", new Date())).toBeNull();
	});
});

describe("silverChange", () => {
	const now = local(2026, 12, 16, 12);

	it.each(["today", "7d", "30d"] as const)("%s includes now and leaves future sessions to All time", (range) => {
		const sessions = collect({ grinding: [grind(now, 10), grind(new Date(now.getTime() + 1), 40)] });
		expect(sessionsInRange(sessions, "all", now)).toHaveLength(2);
		expect.soft(sessionsInRange(sessions, range, now).map((s) => s.silver)).toEqual([10]);
		expect(silverChange(sessions, range, now)).toBe(10);
	});

	it("Today ignores yesterday after this time of the day", () => {
		const sessions = collect({
			grinding: [
				grind(local(2026, 12, 16, 0, 10), 100),
				grind(local(2026, 12, 15, 11, 59), 30),
				grind(local(2026, 12, 15, 12), 1000), // same time: not part of the comparison
				grind(local(2026, 12, 15, 23), 5000), // the hours before midnight, what it used to compare with
			],
		});
		expect(silverChange(sessions, "today", now)).toBe(70);
	});

	it("an empty period before gives the whole range as the change, an empty range the loss of it", () => {
		expect(silverChange(collect({ grinding: [grind(local(2026, 12, 14), 80)] }), "7d", now)).toBe(80);
		expect(silverChange(collect({ grinding: [grind(local(2026, 12, 5), 80)] }), "7d", now)).toBe(-80);
		expect(silverChange([], "30d", now)).toBe(0);
	});

	it("a session on the border counts once, in the range", () => {
		const border = rangeStart("7d", now)!;
		const sessions = collect({ grinding: [grind(border, 10), grind(new Date(border.getTime() - 1), 4)] });
		expect(sessionsInRange(sessions, "7d", now)).toHaveLength(1);
		expect(silverChange(sessions, "7d", now)).toBe(6);
	});
});

describe("totals", () => {
	const now = local(2026, 12, 16, 12);

	it("silver per hour only counts the silver of sessions that have a time", () => {
		const totals = totalsOf(
			collect({ bartering: [route(now, 7200, [trade(5, 2, 100)]), route(now, 0, [], { totalSilver: 900, legacy: true })] }),
		);
		expect(totals).toEqual({ sessions: 2, durationSeconds: 7200, silver: 1100, silverPerHour: 100 });
	});

	it("without any time there is no rate, and broken numbers count as 0", () => {
		expect(totalsOf([])).toEqual({ sessions: 0, durationSeconds: 0, silver: 0, silverPerHour: null });
		for (const seconds of [0, -5, NaN, undefined as unknown as number]) {
			const totals = totalsOf(collect({ grinding: [{ ...grind(now, 50), durationSeconds: seconds }] }));
			expect(totals).toEqual({ sessions: 1, durationSeconds: 0, silver: 50, silverPerHour: null });
		}
		const broken = { ...grind(now, 50), loot: [{ itemId: "a", itemName: "A", count: NaN, value: 5 }, { itemId: "b", itemName: "B", count: 3 }] };
		expect(totalsOf(collect({ grinding: [broken] }))).toMatchObject({ silver: 0, silverPerHour: 0 });
	});

	it("a session under five minutes keeps its silver and time but stays out of the rate", () => {
		// A 40 second barter run of 24B would be 2,160B an hour.
		const short = route(now, 40, [trade(5, 1, 24_000_000_000)]);
		expect(totalsOf(collect({ bartering: [short] }))).toEqual({ sessions: 1, durationSeconds: 40, silver: 24_000_000_000, silverPerHour: null });
		expect(totalsOf(collect({ bartering: [short, route(now, 3600, [trade(5, 1, 100)])] }))).toEqual({
			sessions: 2, durationSeconds: 3640, silver: 24_000_000_100, silverPerHour: 100,
		});
		expect(totalsOf(collect({ grinding: [grind(now, 100, 299)] })).silverPerHour).toBeNull();
		expect(totalsOf(collect({ grinding: [grind(now, 100, 300)] })).silverPerHour).toBe(1200);
	});

	it("a loss stays a loss", () => {
		expect(totalsOf(collect({ grinding: [grind(now, -300, 1800)] }))).toMatchObject({ silver: -300, silverPerHour: -600 });
	});
});

describe("silver per hour of one route", () => {
	it("a saved route needs five minutes", () => {
		// 24B in 40 seconds would read as 2,160B an hour.
		expect(silverPerHour(24_000_000_000, 40)).toBeNull();
		expect(silverPerHour(100, 299)).toBeNull();
		expect(silverPerHour(100, 300)).toBe(1200);
		expect(silverPerHour(0, 3600)).toBe(0);
	});

	it("a running route needs one minute", () => {
		expect(silverPerHour(100, 59, MIN_LIVE_RATED_SECONDS)).toBeNull();
		expect(silverPerHour(100, 60, MIN_LIVE_RATED_SECONDS)).toBe(6000);
	});

	it("no usable time gives no rate", () => {
		for (const seconds of [0, -5, NaN]) expect(silverPerHour(100, seconds, 0)).toBeNull();
	});
});

describe("what earns the most", () => {
	const now = local(2026, 12, 16, 12);

	it("activities: best rate first, without time last, without sessions left out", () => {
		const rows = earningsTable(
			collect({
				crafting: [craft(now, "beer", "Beer", 420, 500)],
				grinding: [grind(now, 300, 3600), grind(now, 100, 3600)],
				bartering: [route(now, 3600, [trade(5, 1, 400)])],
			}),
			"all",
		);
		expect(rows.map((r) => [r.activity, r.silverPerHour, r.silver, r.sessions, r.bar])).toEqual([
			["bartering", 400, 400, 1, 1],
			["grinding", 200, 400, 2, 0.5],
			["crafting", null, 500, 1, null],
		]);
		expect(rows.reduce((sum, r) => sum + r.share!, 0)).toBeCloseTo(1);
	});

	it("a very short session never changes the other bars", () => {
		const logs = { grinding: [grind(now, 400)], hunting: [grind(now, 200)] };
		const short = route(now, 40, [trade(5, 1, 24_000_000_000)]);
		const bars = (more: Partial<DashboardLogs>) => earningsTable(collect({ ...logs, ...more }), "all").map((r) => [r.activity, r.silverPerHour, r.bar]);
		// On its own it has no rate and no bar, and goes last.
		expect(bars({ bartering: [short] })).toEqual([["grinding", 400, 1], ["hunting", 200, 0.5], ["bartering", null, null]]);
		// Beside a normal session of the same activity it does not raise that rate.
		expect(bars({ bartering: [short, route(now, 3600, [trade(5, 1, 100)])] })).toEqual([["grinding", 400, 1], ["hunting", 200, 0.5], ["bartering", 100, 0.25]]);
	});

	it("spots of the picked activity only, added up per spot", () => {
		const rows = earningsTable(
			collect({
				grinding: [grind(now, 100, 3600, "A"), grind(now, 900, 3600, "B"), grind(now, 300, 3600, "A")],
				hunting: [grind(now, 9999, 60, "C")],
			}),
			"grinding",
		);
		expect(rows.map((r) => [r.name, r.silverPerHour, r.sessions])).toEqual([["B", 900, 1], ["A", 200, 2]]);
	});

	it("recipes by silver, the ones without silver last by amount", () => {
		const rows = earningsTable(
			collect({
				crafting: [craft(now, "a", "A", 5), craft(now, "b", "B", 50), craft(now, "c", "C", 1, 70), craft(now, "d", "D", 1, 140)],
			}),
			"crafting",
		);
		expect(rows.map((r) => [r.name, r.silver, r.amount, r.bar])).toEqual([["D", 140, 1, 1], ["C", 70, 1, 0.5], ["B", 0, 50, null], ["A", 0, 5, null]]);
	});

	it("received barter tiers by silver with amounts; old logs without trades are in the totals only", () => {
		const sessions = collect({
			bartering: [
				route(now, 3600, [trade(5, 3, 100), trade(4, 10, 5), trade(5, 2, 100)]),
				route(now, 3600, [trade(5, 1, 10, "Coin", true), trade(4, 10, 5)]),
				route(now, 0, [], { totalSilver: 400, legacy: true }),
			],
		});
		const rows = earningsTable(sessions, "bartering");
		expect(rows.map((r) => [r.tier, r.silver, r.amount, r.sessions])).toEqual([[5, 500, 5, 1], [4, 100, 20, 2], ["SP", 10, 1, 1]]);
		expect(rows[0].share).toBeCloseTo(500 / 1010);
		expect(totalsOf(sessions).silver).toBe(1010);
		expect(earningsTable(sessions.filter((s) => s.tiers.length === 0), "bartering")).toEqual([]);
	});

	it("zero and losses never divide by zero", () => {
		for (const silver of [0, -50]) {
			const rows = earningsTable(collect({ grinding: [grind(now, silver)], hunting: [grind(now, 0, 0)] }), "all");
			expect(rows).toHaveLength(2);
			expectRealNumbers(rows);
			expect(rows[0]).toMatchObject({ activity: "grinding", bar: 0, share: null });
		}
		expect(earningsTable([], "all")).toEqual([]);
		// One activity lost silver: its bar is empty and it has no share.
		const rows = earningsTable(collect({ grinding: [grind(now, 100)], hunting: [grind(now, -40)] }), "all");
		expect(rows.map((r) => [r.activity, r.bar, r.share === null])).toEqual([["grinding", 1, false], ["hunting", 0, true]]);
	});
});

describe("dailySilver", () => {
	it("7 days shows every day, and the part day at the start only when it has a session", () => {
		const now = local(2026, 12, 16, 12);
		const recent = grind(local(2026, 12, 14, 8), 10);
		const days = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"];
		const inRange = (grinding: GrindingSession[]) => sessionsInRange(collect({ grinding }), "7d", now);
		expect(dailySilver(inRange([recent]), "7d", now).days).toEqual(days);
		const withFirst = dailySilver(inRange([recent, grind(local(2026, 12, 9, 20), 3), grind(local(2026, 12, 16, 11), 4)]), "7d", now);
		expect(withFirst.days).toEqual(["2026-12-09", ...days]);
		expect(withFirst.series).toEqual([
			{ activity: "grinding", perDay: [3, 0, 0, 0, 0, 10, 0, 4], total: [3, 3, 3, 3, 3, 13, 13, 17] },
		]);
	});

	it("has each day once over a clock change, a month end and a year end", () => {
		// 30 times 24 h is an hour off the calendar when the clocks change, so it can touch a day more or less.
		for (const [now, count] of [[local(2026, 3, 10, 0, 30), 31], [local(2026, 11, 3, 23, 30), 29], [local(2027, 1, 5, 12), 30]] as const) {
			const { days } = dailySilver(sessionsInRange(collect({ grinding: [grind(now, 1)] }), "30d", now), "30d", now);
			expect(days).toHaveLength(count);
			expect(new Set(days).size).toBe(count);
			expect(days.at(-1)).toBe(localDay(now));
			expect(days).toEqual([...days].sort());
		}
	});

	it("Today is one day; All time has only the days with a session", () => {
		const now = local(2026, 12, 16, 12);
		const today = collect({ grinding: [grind(local(2026, 12, 16, 0, 1), 5)] });
		expect(dailySilver(today, "today", now).days).toEqual(["2026-12-16"]);
		const all = collect({ grinding: [grind(local(2024, 2, 29, 23, 59), 5), grind(local(2026, 12, 1), 7)] });
		expect(dailySilver(all, "all", now)).toEqual({
			days: ["2024-02-29", "2026-12-01"],
			series: [{ activity: "grinding", perDay: [5, 7], total: [5, 12] }],
		});
	});

	it("leaves out activities without silver and sessions without a date, and keeps the given order", () => {
		const now = local(2026, 12, 16, 12);
		const sessions = collect({
			crafting: [craft(now, "a", "A", 5)],
			grinding: [grind(now, 5), { ...grind(now, 9), timestamp: "not a date" }],
			bartering: [route(now, 60, [trade(5, 1, 8)])],
		});
		const { series } = dailySilver(sessions, "all", now, ["bartering", "grinding", "crafting"]);
		expect(series.map((s) => [s.activity, s.perDay])).toEqual([["bartering", [8]], ["grinding", [5]]]);
		expect(dailySilver([], "7d", now)).toEqual({ days: [], series: [] });
	});
});

describe("sessions and items", () => {
	const now = local(2026, 12, 16, 12);

	it("newest first over the four logs, a route by its start, without a date last", () => {
		const sessions = collect({
			grinding: [grind(local(2026, 12, 16, 9), 1, 60, "nine"), { ...grind(now, 1, 60, "never"), timestamp: "" }],
			crafting: [craft(local(2026, 12, 16, 10), "t", "ten", 1)],
			bartering: [route(local(2026, 12, 16, 8), 4 * 3600, [], { label: " eight " })],
		});
		expect(sessions.map((s) => s.name)).toEqual(["ten", "nine", "eight", "never"]);
	});

	it("adds an item up over activities, old names and letter case, and leaves out nothing received", () => {
		const loot = (name: string, count: number) => ({ ...grind(now, 1), loot: [{ itemId: "x", itemName: name, count }] });
		const items = topItems(
			collect({
				grinding: [loot("Racoon Blood", 4), loot("Nothing", 0)],
				hunting: [loot("Raccoon Blood", 6)],
				bartering: [route(now, 60, [trade(1, 5, 1, "raccoon blood"), trade(2, 3, 1, "Supreme Oyster")])],
			}),
		);
		expect(items).toEqual([
			{ name: "Raccoon Blood", count: 15, bar: 1 },
			{ name: "Supreme Oyster", count: 3, bar: 0.2 },
		]);
		expect(topItems([])).toEqual([]);
	});
});

describe("recipes of the craft log, on the shipped data", () => {
	const now = local(2026, 12, 16, 12);
	const catalogs = ["cooking", "alchemy", "draughts", "furniture", "processing"].map(
		(c) => [c, JSON.parse(readFileSync(resolve(__dirname, `../../../static/data/recipes/${c}.json`), "utf8"))] as const,
	);
	const rowsOf = (log: CraftingSession[]) => earningsTable(collect({ crafting: log }, createRecipeLookup(catalogs, log)), "crafting");

	it("the entries under the old and the new name of one recipe are one row with the current name", () => {
		expect(rowsOf([craft(now, "hunters_salad", "Hunters Salad", 10), craft(now, "hunters_salad", "Hunter's Salad", 5)])).toMatchObject([
			{ name: "Hunter's Salad", amount: 15, sessions: 2 },
		]);
		// A removed row: its id and its name both point at the kept recipe.
		expect(rowsOf([craft(now, "roasted_ginkgo", "Roasted Ginkgo", 1), craft(now, "", "Roasted Ginkgo", 2), craft(now, "roasted_silver_apricot", "Roasted Silver Apricot", 4)])).toMatchObject([
			{ name: "Roasted Silver Apricot", amount: 7 },
		]);
	});

	it("two recipes with one name stay two rows, with what tells them apart", () => {
		const rows = rowsOf([craft(now, "exotic_makgeolli", "Exotic Makgeolli", 2), craft(now, "makgeolli", "Makgeolli", 1)]);
		expect(rows.map((r) => [r.name, r.uses])).toEqual([["Makgeolli", "Dough"], ["Makgeolli", "Corn Dough"]]);
	});

	it("a recipe the data does not have keeps its saved name", () => {
		expect(rowsOf([craft(now, "gone", "Old Stew", 3), craft(now, "gone", "Old Stew", 3), craft(now, "", "Older Stew", 1)])).toMatchObject([
			{ key: "id:gone", name: "Old Stew", amount: 6 },
			{ key: "name:older stew", name: "Older Stew" },
		]);
	});

	it("a processing recipe is only told apart from the other logged ones", () => {
		const processing = catalogs[4][1].recipes as { id: string; name: string; ingredients: { itemId: string }[] }[];
		const first = processing.find((a) => processing.some((b) => b !== a && b.name === a.name && !b.ingredients.some((i) => a.ingredients.some((j) => j.itemId === i.itemId))))!;
		const second = processing.find((b) => b !== first && b.name === first.name && !b.ingredients.some((i) => first.ingredients.some((j) => j.itemId === i.itemId)))!;
		expect(rowsOf([craft(now, first.id, first.name, 1)])[0].uses).toBeUndefined();
		const both = rowsOf([craft(now, first.id, first.name, 2), craft(now, second.id, second.name, 1)]);
		expect(both.map((r) => r.uses)).toEqual([first.ingredients[0].itemId, second.ingredients[0].itemId]);
	});
});

describe("a craft group with and without silver", () => {
	const now = local(2026, 12, 16, 12);
	const mixed = () => collect({ crafting: [craft(now, "beer", "Beer", 4, 6_000_000), craft(now, "beer", "Beer", 3), craft(now, "beer", "Beer", 2, 9_000_000_000)] });

	it("the row sums only the silver there is and counts the crafts that lack it", () => {
		const rows = earningsTable(mixed(), "crafting");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ silver: 9_006_000_000, sessions: 3, amount: 9, withoutSilver: 1 });
	});

	it("the range count names the missing ones; no per-hour figure is made for crafts", () => {
		expect(craftsWithoutSilver(mixed())).toBe(1);
		expect(totalsOf(mixed())).toMatchObject({ silver: 9_006_000_000, silverPerHour: null });
	});

	it("a group without any silver stays at 0 with every craft counted as missing", () => {
		const rows = earningsTable(collect({ crafting: [craft(now, "a", "A", 5), craft(now, "a", "A", 1)] }), "crafting");
		expect(rows[0]).toMatchObject({ silver: 0, withoutSilver: 2, sessions: 2 });
	});
});
