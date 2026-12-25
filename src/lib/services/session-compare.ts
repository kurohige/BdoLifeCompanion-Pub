/**
 * Two saved sessions side by side (docs/COMPARE_AND_SEARCH_DESIGN.md): pure, no stores, no clock.
 * A figure that cannot be compared is null, never 0: the component writes a dash there.
 */
import { MIN_RATED_SECONDS, silverPerHour, type DashboardSession } from "./dashboard-data";
import { renamedRecipeName } from "./recipe-renames";

/** Crafts have no time and no loot list, so there is nothing to set side by side. */
export function canCompare(s: DashboardSession): boolean {
	return s.activity !== "crafting" && s.durationSeconds > 0;
}

/**
 * A key per session that survives a reload of the logs. Two logs can share an id, and a session has
 * none here, so the key is what the session says; true twins get a number.
 */
export function sessionKeys(sessions: readonly DashboardSession[]): Map<string, DashboardSession> {
	const out = new Map<string, DashboardSession>();
	for (const s of sessions) {
		const base = [s.activity, s.at, s.groupKey || s.name, s.durationSeconds, s.silver].join("|");
		let key = base;
		for (let n = 2; out.has(key); n++) key = `${base}#${n}`;
		out.set(key, s);
	}
	return out;
}

/** The picks after a click: off when it was picked, else added; a third pick drops the oldest pick. */
export function togglePick(picks: readonly string[], key: string): string[] {
	return picks.includes(key) ? picks.filter((k) => k !== key) : [...picks, key].slice(-2);
}

export interface CompareValue {
	older: number | null;
	newer: number | null;
	/** newer minus older; null when either is missing. */
	change: number | null;
}

export interface CompareItem extends CompareValue {
	name: string;
}

export interface SessionComparison {
	older: DashboardSession;
	newer: DashboardSession;
	seconds: CompareValue;
	silver: CompareValue;
	rate: CompareValue;
	/** Amounts per session, the largest first. */
	items: CompareItem[];
	/** The same items per hour; null when a session is too short to say anything about an hour. */
	itemsPerHour: CompareItem[] | null;
}

function value(older: number | null, newer: number | null): CompareValue {
	return { older, newer, change: older === null || newer === null ? null : newer - older };
}

function countsOf(s: DashboardSession): Map<string, { name: string; count: number }> {
	const counts = new Map<string, { name: string; count: number }>();
	for (const item of s.items) {
		const name = renamedRecipeName(item.name ?? "");
		if (!name || item.count <= 0) continue;
		const entry = counts.get(name.toLowerCase());
		if (entry) entry.count += item.count;
		else counts.set(name.toLowerCase(), { name, count: item.count });
	}
	return counts;
}

function itemRows(older: DashboardSession, newer: DashboardSession, perHour: boolean): CompareItem[] {
	const [a, b] = [countsOf(older), countsOf(newer)];
	const amount = (count: number | undefined, s: DashboardSession) =>
		perHour ? ((count ?? 0) * 3600) / s.durationSeconds : (count ?? 0);
	return [...new Set([...a.keys(), ...b.keys()])]
		.map((key) => ({
			name: (b.get(key) ?? a.get(key))!.name,
			...value(amount(a.get(key)?.count, older), amount(b.get(key)?.count, newer)),
		}))
		.sort((x, y) => Math.max(y.older!, y.newer!) - Math.max(x.older!, x.newer!) || x.name.localeCompare(y.name));
}

/** The older session is always first; without valid dates the picks keep their order. */
export function compareSessions(one: DashboardSession, two: DashboardSession): SessionComparison {
	const [older, newer] = one.at > two.at ? [two, one] : [one, two];
	const silver = (s: DashboardSession) => (s.silver === 0 ? null : s.silver);
	const rate = (s: DashboardSession) => (s.silver === 0 ? null : silverPerHour(s.silver, s.durationSeconds));
	const rated = Math.min(older.durationSeconds, newer.durationSeconds) >= MIN_RATED_SECONDS;
	return {
		older,
		newer,
		seconds: value(older.durationSeconds, newer.durationSeconds),
		silver: value(silver(older), silver(newer)),
		rate: value(rate(older), rate(newer)),
		items: itemRows(older, newer, false),
		itemsPerHour: rated ? itemRows(older, newer, true) : null,
	};
}
