/**
 * The Dashboard's numbers: pure, no stores, no clock ("now" is always passed in).
 *
 * The four logs become one list of sessions (`collectSessions`), and every block reads that list.
 * Days are the user's local days. Every figure that cannot be computed is null, never NaN or
 * Infinity: the component decides what to write there.
 */

import type { CraftingSession } from "$lib/stores/crafting-log";
import type { GrindingSession } from "$lib/stores/grinding";
import type { HuntingSession } from "$lib/stores/hunting";
import type { RouteLog } from "$lib/models/bartering";
import { sameNameDifferences, type CatalogLike } from "./recipe-index";
import { renamedRecipeId, renamedRecipeName } from "./recipe-renames";

// ============== Types ==============

export type TimeRange = "today" | "7d" | "30d" | "all";
export type ActivityType = "grinding" | "hunting" | "bartering" | "crafting";
export type DashboardTab = "all" | ActivityType;

export const ACTIVITIES: readonly ActivityType[] = ["grinding", "hunting", "bartering", "crafting"];

export interface DashboardLogs {
	grinding: readonly GrindingSession[];
	hunting: readonly HuntingSession[];
	crafting: readonly CraftingSession[];
	bartering: readonly RouteLog[];
}

/** A received barter tier; "SP" is a special barter, whatever its tier. */
export type TierKey = number | "SP";

// These IDs are reserved by the portable sample logs. Real sessions use generated IDs.
const sampleLoot = { grinding: /^grind-0(?:0[1-9]|1[0-2])$/, hunting: /^hunt-00[1-9]$/ };

export interface DashboardSession {
	/** Identify the saved record independently of sorting, translated names or chart totals. */
	picture?: { kind: "grinding" | "hunting"; entryId: string };
	activity: ActivityType;
	/** Epoch ms: when the session was saved, or when a route started. NaN when the log has no valid date. */
	at: number;
	/** What the detail table groups by: the spot name, or the recipe. */
	groupKey: string;
	/** Spot, recipe or route label. Empty for a route without a label. */
	name: string;
	/** Crafting: the ingredient that tells two recipes with one name apart. */
	uses?: string;
	durationSeconds: number;
	silver: number;
	/** Crafting only: saved without silver (no price when it was logged). Its 0 is "unknown", not "earned nothing". */
	noSilver?: boolean;
	/** Crafting: items made. Bartering: items received. */
	amount: number;
	items: { name: string; count: number }[];
	tiers: { tier: TierKey; count: number; silver: number }[];
}

export interface SessionTotals {
	sessions: number;
	durationSeconds: number;
	silver: number;
	/** Silver per hour of the sessions of at least MIN_RATED_SECONDS. null without such a session. */
	silverPerHour: number | null;
}

export interface EarningRow extends SessionTotals {
	key: string;
	/** Empty in the activity table and the tier table: the component has those names. */
	name: string;
	activity: ActivityType;
	tier?: TierKey;
	uses?: string;
	amount: number;
	/** Crafts of this row saved without silver: when above 0, `silver` is a partial sum. */
	withoutSilver: number;
	/** Part of the whole range's silver, 0 to 1. null when there is no silver to share or the row lost silver. */
	share: number | null;
	/** Length of the bar against the best row, 0 to 1. null when the row has no value to compare. */
	bar: number | null;
}

export interface DailySilver {
	/** Local days, "YYYY-MM-DD", oldest first. */
	days: string[];
	/** One entry per activity that has silver, aligned with `days`. */
	series: { activity: ActivityType; perDay: number[]; total: number[] }[];
}

export interface TopItem {
	name: string;
	count: number;
	/** Against the first item, 0 to 1. */
	bar: number;
}

// ============== Recipes ==============

export interface LoggedRecipe {
	key: string;
	name: string;
	uses?: string;
}

/**
 * Finds the current recipe of a log entry, by id and then by name, so the entries saved under an
 * old name count with the new one. Recipes that share a name carry the ingredient that differs.
 */
export function createRecipeLookup(
	catalogs: Iterable<readonly [string, CatalogLike]>,
	log: readonly CraftingSession[],
): (recipeId: string, savedName: string) => LoggedRecipe {
	type Row = CatalogLike["recipes"][number];
	const logged = new Set(log.map((s) => renamedRecipeId(s.recipeId).toLowerCase()));
	const byId = new Map<string, Row>();
	const byName = new Map<string, Row[]>();
	const compared: Row[] = [];
	for (const [category, catalog] of catalogs) {
		for (const recipe of catalog.recipes) {
			const id = recipe.id.toLowerCase();
			byId.set(id, recipe);
			if (category === "processing") {
				// One item has many processing recipes: only the logged ones have to be told apart.
				if (logged.has(id)) compared.push(recipe);
				continue;
			}
			if (category !== "furniture") compared.push(recipe);
			const name = recipe.name.toLowerCase();
			byName.set(name, [...(byName.get(name) ?? []), recipe]);
		}
	}
	const differences = sameNameDifferences(compared);

	return (recipeId, savedName) => {
		const id = renamedRecipeId(recipeId ?? "");
		const name = renamedRecipeName(savedName ?? "");
		const named = byName.get(name.toLowerCase());
		const recipe = byId.get(id.toLowerCase()) ?? (named?.length === 1 ? named[0] : undefined);
		if (!recipe) return { key: id ? `id:${id.toLowerCase()}` : `name:${name.toLowerCase()}`, name: name || id };
		return { key: `id:${recipe.id.toLowerCase()}`, name: recipe.name, uses: differences.get(recipe.id) };
	};
}

// ============== Sessions ==============

/** A saved number that can be added up: a missing or broken one counts as 0. */
function num(value: number | null | undefined): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function lootSession(activity: "grinding" | "hunting", s: GrindingSession | HuntingSession): DashboardSession {
	const loot = s.loot ?? [];
	return {
		activity,
		picture: s.id?.trim() && !sampleLoot[activity].test(s.id) && (loot.length || s.durationSeconds > 0)
			? { kind: activity, entryId: s.id } : undefined,
		at: Date.parse(s.timestamp),
		groupKey: s.spotName,
		name: s.spotName,
		durationSeconds: Math.max(0, num(s.durationSeconds)),
		silver: loot.reduce((sum, l) => sum + num(l.count) * num(l.value), 0),
		amount: 0,
		items: loot.map((l) => ({ name: l.itemName, count: num(l.count) })),
		tiers: [],
	};
}

/** Every saved session of the four activities, newest first. The route in progress is not a log, so it is not here. */
export function collectSessions(
	logs: DashboardLogs,
	recipeOf: (recipeId: string, savedName: string) => LoggedRecipe,
): DashboardSession[] {
	const sessions: DashboardSession[] = [
		...logs.grinding.map((s) => lootSession("grinding", s)),
		...logs.hunting.map((s) => lootSession("hunting", s)),
		...logs.crafting.map((s): DashboardSession => {
			const recipe = recipeOf(s.recipeId, s.recipeName);
			return {
				activity: "crafting",
				at: Date.parse(s.timestamp),
				groupKey: recipe.key,
				name: recipe.name,
				uses: recipe.uses,
				durationSeconds: 0,
				silver: num(s.silverEarned),
				noSilver: num(s.silverEarned) === 0,
				amount: num(s.yielded),
				items: [],
				tiers: [],
			};
		}),
		...logs.bartering.map((log): DashboardSession => {
			const trades = log.trades ?? [];
			return {
				activity: "bartering",
				at: num(log.startedAt) > 0 ? log.startedAt : NaN,
				groupKey: "",
				name: log.label?.trim() ?? "",
				durationSeconds: Math.max(0, num(log.durationSeconds)),
				silver: num(log.totalSilver),
				amount: trades.reduce((sum, t) => sum + num(t.qty), 0),
				items: trades.map((t) => ({ name: t.receiveName, count: num(t.qty) })),
				tiers: trades.map((t) => ({
					tier: t.receiveSp ? "SP" : t.receiveTier,
					count: num(t.qty),
					silver: num(t.qty) * num(t.silverPerUnit),
				})),
			};
		}),
	];
	// A session without a valid date goes last.
	const order = (s: DashboardSession) => (Number.isNaN(s.at) ? -Infinity : s.at);
	return sessions.sort((a, b) => (order(a) === order(b) ? 0 : order(b) - order(a)));
}

// ============== Ranges ==============

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the range. null for All time. */
export function rangeStart(range: TimeRange, now: Date): Date | null {
	switch (range) {
		case "today":
			return new Date(now.getFullYear(), now.getMonth(), now.getDate());
		case "7d":
			return new Date(now.getTime() - 7 * DAY_MS);
		case "30d":
			return new Date(now.getTime() - 30 * DAY_MS);
		case "all":
			return null;
	}
}

/**
 * What a range is compared with; `end` is not part of it. Today: yesterday up to this time of the
 * day (the clock's time, also when the clocks changed in between). 7 and 30 days: the same length
 * just before. All time: nothing.
 */
export function previousPeriod(range: TimeRange, now: Date): { start: Date; end: Date } | null {
	const start = rangeStart(range, now);
	if (!start) return null;
	if (range === "today") {
		const [y, mo, d] = [now.getFullYear(), now.getMonth(), now.getDate() - 1];
		return {
			start: new Date(y, mo, d),
			end: new Date(y, mo, d, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds()),
		};
	}
	return { start: new Date(start.getTime() - (now.getTime() - start.getTime())), end: start };
}

export function sessionsInRange(sessions: readonly DashboardSession[], range: TimeRange, now: Date): DashboardSession[] {
	const start = rangeStart(range, now)?.getTime();
	const end = now.getTime();
	return start === undefined ? [...sessions] : sessions.filter((s) => s.at >= start && s.at <= end);
}

/** Silver of the range minus silver of the period it is compared with. null on All time. */
export function silverChange(sessions: readonly DashboardSession[], range: TimeRange, now: Date): number | null {
	const before = previousPeriod(range, now);
	if (!before) return null;
	const start = rangeStart(range, now)!.getTime();
	const end = now.getTime();
	const previousStart = before.start.getTime();
	const previousEnd = before.end.getTime();
	let current = 0;
	let previous = 0;
	for (const s of sessions) {
		if (s.at >= start && s.at <= end) current += s.silver;
		else if (s.at >= previousStart && s.at < previousEnd) previous += s.silver;
	}
	return current - previous;
}

// ============== Totals and the earnings table ==============

/** Crafts of the sessions saved without silver. Their silver is missing from every sum. */
export function craftsWithoutSilver(sessions: readonly DashboardSession[]): number {
	return sessions.filter((s) => s.noSilver).length;
}

/** Shorter sessions say nothing about an hour: a barter run of one second read as 2,160B per hour. */
export const MIN_RATED_SECONDS = 5 * 60;

/** A running session shows its rate sooner, as in Grinding and Hunting: the figure settles while you watch. */
export const MIN_LIVE_RATED_SECONDS = 60;

/** null when the time is too short to say anything about an hour. */
export function silverPerHour(silver: number, seconds: number, minSeconds = MIN_RATED_SECONDS): number | null {
	return seconds > 0 && seconds >= minSeconds ? Math.round((silver * 3600) / seconds) : null;
}

export function totalsOf(sessions: readonly DashboardSession[]): SessionTotals {
	let durationSeconds = 0;
	let silver = 0;
	// A session with no time or too little would raise the rate of the others, so it stays out of it.
	let ratedSeconds = 0;
	let ratedSilver = 0;
	for (const s of sessions) {
		durationSeconds += s.durationSeconds;
		silver += s.silver;
		if (s.durationSeconds < MIN_RATED_SECONDS) continue;
		ratedSeconds += s.durationSeconds;
		ratedSilver += s.silver;
	}
	return {
		sessions: sessions.length,
		durationSeconds,
		silver,
		silverPerHour: silverPerHour(ratedSilver, ratedSeconds),
	};
}

type RowDraft = Omit<EarningRow, "share" | "bar">;

/** What a table is sorted by: silver per hour, or silver where a row has no time of its own. */
export function earningsMetric(tab: DashboardTab): "rate" | "silver" {
	return tab === "crafting" || tab === "bartering" ? "silver" : "rate";
}

function groupBy<T, K>(list: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const item of list) {
		const key = keyOf(item);
		const group = groups.get(key);
		if (group) group.push(item);
		else groups.set(key, [item]);
	}
	return groups;
}

/**
 * "What earns the most" for the sessions of a range (already filtered by range, not by activity):
 * the activities, or for one activity its spots, recipes or received barter tiers.
 */
export function earningsTable(inRange: readonly DashboardSession[], tab: DashboardTab): EarningRow[] {
	const sessions = tab === "all" ? inRange : inRange.filter((s) => s.activity === tab);
	const drafts: RowDraft[] = [];
	if (tab === "bartering") {
		for (const [tier, trades] of groupBy(sessions.flatMap((s) => s.tiers), (t) => t.tier)) {
			drafts.push({
				key: `tier:${tier}`,
				name: "",
				activity: "bartering",
				tier,
				sessions: sessions.filter((s) => s.tiers.some((t) => t.tier === tier)).length,
				durationSeconds: 0,
				silverPerHour: null,
				withoutSilver: 0,
				silver: trades.reduce((sum, t) => sum + t.silver, 0),
				amount: trades.reduce((sum, t) => sum + t.count, 0),
			});
		}
	} else {
		for (const [key, group] of groupBy(sessions, (s) => (tab === "all" ? s.activity : s.groupKey))) {
			drafts.push({
				key,
				name: tab === "all" ? "" : group[0].name,
				activity: group[0].activity,
				uses: tab === "all" ? undefined : group[0].uses,
				amount: group.reduce((sum, s) => sum + s.amount, 0),
				withoutSilver: craftsWithoutSilver(group),
				...totalsOf(group),
			});
		}
	}

	const byRate = earningsMetric(tab) === "rate";
	// Crafts saved without silver have nothing to compare: they go last, like activities without time.
	const valueOf = (r: RowDraft) => (byRate ? r.silverPerHour : r.silver === 0 ? null : r.silver);
	const best = Math.max(0, ...drafts.map((r) => valueOf(r) ?? 0));
	const whole = sessions.reduce((sum, s) => sum + s.silver, 0);
	return drafts
		.sort((a, b) => {
			const [x, y] = [valueOf(a), valueOf(b)];
			if ((x === null) !== (y === null)) return x === null ? 1 : -1;
			return (y ?? 0) - (x ?? 0) || b.silver - a.silver || b.amount - a.amount || a.name.localeCompare(b.name);
		})
		.map((r) => {
			const value = valueOf(r);
			return {
				...r,
				share: whole > 0 && r.silver >= 0 ? r.silver / whole : null,
				bar: value === null ? null : best > 0 ? Math.max(0, value) / best : 0,
			};
		});
}

// ============== Chart ==============

/** Local day of a moment, "YYYY-MM-DD". */
export function localDay(at: Date | number): string {
	const d = new Date(at);
	const pad = (n: number, length = 2) => String(n).padStart(length, "0");
	return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Silver per local day and activity, and its running total. 7 and 30 days show every day, also the
 * empty ones; All time shows the days that have a session. The range starts at this time of the day,
 * so its first day is a part of a day: it is only shown when it has a session.
 */
export function dailySilver(
	inRange: readonly DashboardSession[],
	range: TimeRange,
	now: Date,
	order: readonly ActivityType[] = ACTIVITIES,
): DailySilver {
	const dated = inRange.filter((s) => !Number.isNaN(s.at));
	const days = new Set(dated.map((s) => localDay(s.at)));
	const start = rangeStart(range, now);
	if (start && dated.length > 0) {
		const last = localDay(now);
		// Day by day with the calendar, never 24 h: a day can have 23 or 25 hours.
		for (let i = range === "today" ? 0 : 1; ; i++) {
			const day = localDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
			if (day > last) break;
			days.add(day);
		}
	}
	const sorted = [...days].sort();
	const series: DailySilver["series"] = [];
	for (const activity of order) {
		const silverOf = new Map<string, number>();
		for (const s of dated) {
			if (s.activity !== activity) continue;
			const day = localDay(s.at);
			silverOf.set(day, (silverOf.get(day) ?? 0) + s.silver);
		}
		const perDay = sorted.map((day) => silverOf.get(day) ?? 0);
		if (perDay.every((v) => v === 0)) continue;
		let sum = 0;
		series.push({ activity, perDay, total: perDay.map((v) => (sum += v)) });
	}
	return { days: sorted, series };
}

// ============== Top items ==============

/** The items received most, by amount. One row per name: an item can come from two activities. */
export function topItems(inRange: readonly DashboardSession[], limit = 8): TopItem[] {
	const counts = new Map<string, { name: string; count: number }>();
	for (const { name: saved, count } of inRange.flatMap((s) => s.items)) {
		const name = renamedRecipeName(saved ?? "");
		if (!name || count <= 0) continue;
		const entry = counts.get(name.toLowerCase());
		if (entry) entry.count += count;
		else counts.set(name.toLowerCase(), { name, count });
	}
	const items = [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
	return items.map((item) => ({ ...item, bar: item.count / items[0].count }));
}

// ============== Session rows ==============

/** Which day a session row names: today, yesterday, or a date. null without a valid date. */
export function dayLabelKind(at: number, now: Date): "today" | "yesterday" | "date" | null {
	if (Number.isNaN(at)) return null;
	const day = localDay(at);
	if (day === localDay(now)) return "today";
	if (day === localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return "yesterday";
	return "date";
}

/** True when the chart's days are not all in `now`'s calendar year: then the labels carry the year. */
export function chartShowsYear(days: readonly string[], now: Date): boolean {
	const year = String(now.getFullYear());
	return days.some((d) => !d.startsWith(year + "-"));
}

/** "2026-03-05" -> "Mar 5" / "5 mar"; with `withYear` "Mar 5, 2026" / "5 mar 2026". The locale is passed in. */
export function chartDateLabel(iso: string, locale: string, withYear: boolean): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
	if (!m) return iso;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return d.toLocaleDateString(locale, withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
}
