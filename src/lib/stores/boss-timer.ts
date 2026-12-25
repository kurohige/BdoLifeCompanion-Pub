/**
 * Boss timer store - calculates next boss spawn and countdown
 */

import { writable, derived, get } from "svelte/store";
import {
	type BossSpawn,
	type BossId,
	type Region,
	BOSSES,
	getSchedule,
} from "$lib/constants/boss-data";
import { formatElapsed } from "$lib/utils/format";
import { getCurrentLocale } from "$lib/i18n/locale.svelte";
import { getNextSpawnDate, getMostRecentSpawnDate } from "$lib/utils/boss-schedule";
import { settingsStore } from "./settings";

export { formatElapsed };

/** Join a spawn's boss display names with the given separator. */
export function getBossNames(spawn: BossSpawn, separator = " & "): string {
	return spawn.bosses.map((id) => BOSSES[id]?.name ?? id).join(separator);
}

export interface NextBossInfo {
	spawn: BossSpawn;
	remainingMs: number;
	spawnDate: Date;
}

export interface PreviousBossInfo {
	spawn: BossSpawn;
	elapsedMs: number;
	spawnDate: Date;
}

/** Tick store — updates every second to drive boss and reset timer reactivity */
export const tickStore = writable<number>(Date.now());
let tickInterval: ReturnType<typeof setInterval> | null = null;

/** Start the 1-second tick interval for boss countdown updates */
export function startBossTimer(): void {
	if (tickInterval) return;
	tickStore.set(Date.now());
	tickInterval = setInterval(() => {
		try {
			tickStore.set(Date.now());
		} catch (err) {
			console.error("Boss timer tick error:", err);
		}
	}, 1000);
}

/** Stop the boss timer tick interval */
export function stopBossTimer(): void {
	if (tickInterval) {
		clearInterval(tickInterval);
		tickInterval = null;
	}
}


/** Remove hidden boss IDs from a spawn's boss list. Returns null if all bosses were hidden. */
function filterSpawnBosses(spawn: BossSpawn, hidden: Set<BossId>): BossSpawn | null {
	if (hidden.size === 0) return spawn;
	const filtered = spawn.bosses.filter((id) => !hidden.has(id));
	if (filtered.length === 0) return null;
	if (filtered.length === spawn.bosses.length) return spawn;
	return { ...spawn, bosses: filtered };
}

/**
 * Find the next N boss spawns from now, excluding hidden bosses.
 */
function findNextSpawns(
	region: Region,
	now: Date,
	count: number,
	hidden: Set<BossId>,
): NextBossInfo[] {
	const schedule = getSchedule(region);
	const results: NextBossInfo[] = [];

	for (const rawSpawn of schedule) {
		const spawn = filterSpawnBosses(rawSpawn, hidden);
		if (!spawn) continue;
		const spawnDate = getNextSpawnDate(spawn, region, now);
		if (!spawnDate) continue;
		const remainingMs = spawnDate.getTime() - now.getTime();
		results.push({ spawn, remainingMs, spawnDate });
	}

	// Sort by remaining time and take the closest N
	results.sort((a, b) => a.remainingMs - b.remainingMs);
	return results.slice(0, count);
}

/**
 * Find the single most recent past spawn, excluding hidden bosses.
 * Returns null if the schedule is empty or every spawn is fully hidden.
 */
function findPreviousSpawn(
	region: Region,
	now: Date,
	hidden: Set<BossId>,
): PreviousBossInfo | null {
	const schedule = getSchedule(region);
	let best: PreviousBossInfo | null = null;

	for (const rawSpawn of schedule) {
		const spawn = filterSpawnBosses(rawSpawn, hidden);
		if (!spawn) continue;
		const spawnDate = getMostRecentSpawnDate(spawn, region, now);
		if (!spawnDate) continue;
		const elapsedMs = now.getTime() - spawnDate.getTime();
		if (elapsedMs < 0) continue;
		if (!best || elapsedMs < best.elapsedMs) {
			best = { spawn, elapsedMs, spawnDate };
		}
	}

	return best;
}

/**
 * Format milliseconds into countdown string
 */
export function formatCountdown(ms: number): string {
	if (ms <= 0) return "NOW!";

	const totalSeconds = Math.ceil(ms / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;

	if (hours > 0) {
		return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
	}
	return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/**
 * Format milliseconds as a fixed-width clock (`02:47:09`) — the Parchment
 * widgets and status strip render countdowns in tabular mono, so the string
 * must keep a constant shape.
 */
export function formatCountdownClock(ms: number): string {
	if (ms <= 0) return "NOW!";
	const totalSeconds = Math.ceil(ms / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Format milliseconds as `MM:SS` — the mini bar's 5-minute escalation line. */
export function formatCountdownMinSec(ms: number): string {
	if (ms <= 0) return "00:00";
	const totalSeconds = Math.ceil(ms / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Format a spawn time for display
 */
export function formatSpawnTime(spawnDate: Date): string {
	return spawnDate.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit" });
}

function cacheScheduleWithinMinute<T>(
	find: (region: Region, now: Date, hidden: Set<BossId>) => T,
) {
	let cached: { region: Region; hiddenKey: string; tick: number; result: T } | undefined;

	return (region: Region, tick: number, hidden: readonly BossId[]): T => {
		const hiddenKey = hidden.join(",");
		// Spawns occur on UTC minute boundaries. A backward clock jump forces a refresh.
		if (!cached || cached.region !== region || cached.hiddenKey !== hiddenKey
			|| tick < cached.tick || Math.floor(tick / 60_000) !== Math.floor(cached.tick / 60_000)) {
			cached = { region, hiddenKey, tick, result: find(region, new Date(tick), new Set(hidden)) };
		}
		cached.tick = tick;
		return cached.result;
	};
}

const nextSchedule = cacheScheduleWithinMinute((region, now, hidden) => findNextSpawns(region, now, 5, hidden));
const previousSchedule = cacheScheduleWithinMinute(findPreviousSpawn);

// Derived store: next boss spawns (updates every second via tickStore)
export const nextBossSpawns = derived(
	[tickStore, settingsStore],
	([$tick, $settings]) => {
		const region = ($settings.server_region ?? "NA") as Region;
		const hidden = ($settings.hidden_bosses ?? []) as BossId[];
		return nextSchedule(region, $tick, hidden).map((info) => ({
			...info,
			remainingMs: info.spawnDate.getTime() - $tick,
		}));
	}
);

// Convenience: just the very next spawn
export const nextBossSpawn = derived(nextBossSpawns, ($spawns) => $spawns[0] ?? null);

// Most recent past spawn (for "last spawn X ago" indicator)
export const previousBossSpawn = derived(
	[tickStore, settingsStore],
	([$tick, $settings]) => {
		const region = ($settings.server_region ?? "NA") as Region;
		const hidden = ($settings.hidden_bosses ?? []) as BossId[];
		const info = previousSchedule(region, $tick, hidden);
		return info && { ...info, elapsedMs: $tick - info.spawnDate.getTime() };
	}
);

// Formatted "Xh Ym ago" string for the most recent spawn
export const previousBossElapsed = derived(previousBossSpawn, ($prev) =>
	$prev ? formatElapsed($prev.elapsedMs) : "",
);

// Joined boss names for the most recent spawn (e.g. "Kzarka & Karanda")
export const previousBossNames = derived(previousBossSpawn, ($prev) =>
	$prev ? getBossNames($prev.spawn) : "",
);

// Formatted countdown string for the next boss
export const nextBossCountdown = derived(nextBossSpawn, ($next) =>
	$next ? formatCountdown($next.remainingMs) : "--:--",
);

// Joined boss names for the next spawn (e.g. "Kzarka & Karanda")
export const nextBossNames = derived(nextBossSpawn, ($next) =>
	$next ? getBossNames($next.spawn) : "",
);
