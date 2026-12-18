/**
 * Pure boss-spawn time maths. Schedule rows are local wall-clock time in the region's IANA zone
 * (see boss-data.ts); these functions turn a row into UTC instants, following the zone's clock
 * change and the game's own switch dates (DST_OVERRIDES). No store or Tauri import, so it is
 * testable on its own.
 */

import {
	DST_OVERRIDES,
	REGION_ZONES,
	type BossSpawn,
	type DstOverride,
	type Region,
} from "$lib/constants/boss-data";

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
	let f = formatters.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formatters.set(zone, f);
	}
	return f;
}

/** The IANA zone's UTC offset in ms at an instant (ignores overrides). */
export function zoneOffsetMs(zone: string, instant: number): number {
	const t = Math.floor(instant / 1000) * 1000;
	const parts = formatterFor(zone).formatToParts(new Date(t));
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
	const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
	return asUtc - t;
}

/** UTC offset in ms the GAME uses for a region at an instant: an override window, else the zone rule. */
export function regionOffsetMs(
	region: Region,
	instant: number,
	overrides: readonly DstOverride[] = DST_OVERRIDES,
): number {
	for (const o of overrides) {
		if (o.region === region && instant >= Date.parse(o.from) && instant < Date.parse(o.until)) {
			return o.utcOffsetMinutes * 60_000;
		}
	}
	return zoneOffsetMs(REGION_ZONES[region], instant);
}

/**
 * Wall-clock (given as `wallAsUtc`, the wall time read as if it were UTC) to the real UTC instant.
 *
 * Edge cases, defined and tested:
 * - A wall time that exists twice (clocks go back): the EARLIER instant.
 * - A wall time that does not exist (clocks go forward): shifted forward by the gap, i.e. it
 *   fires at the same instant as the first wall time after the gap (02:30 becomes 03:30).
 */
export function wallToUtc(
	region: Region,
	wallAsUtc: number,
	overrides: readonly DstOverride[] = DST_OVERRIDES,
): number {
	const before = regionOffsetMs(region, wallAsUtc - DAY_MS, overrides);
	const after = regionOffsetMs(region, wallAsUtc + DAY_MS, overrides);
	const candidates: number[] = [];
	for (const off of new Set([before, after])) {
		const t = wallAsUtc - off;
		if (regionOffsetMs(region, t, overrides) === off) candidates.push(t);
	}
	if (candidates.length > 0) return Math.min(...candidates);
	// Gap: the offset before the change, applied to a time that does not exist, lands after it.
	return wallAsUtc - before;
}

/** Parse a "YYYY-MM-DD" boundary as a UTC ms timestamp (start or end of that day). */
function parseUtcBoundary(date: string, endOfDay: boolean): number {
	const [y, m, d] = date.split("-").map(Number);
	return endOfDay ? Date.UTC(y, m - 1, d, 23, 59, 59, 999) : Date.UTC(y, m - 1, d);
}

/** Schedule day (0=Mon..6=Sun) of a calendar day given as UTC-midnight ms. */
function weekdayOf(dayMs: number): number {
	const js = new Date(dayMs).getUTCDay();
	return js === 0 ? 6 : js - 1;
}

/** The instant of this spawn on the local calendar day `dayMs` (UTC-midnight ms of the local date). */
function occurrenceOn(spawn: BossSpawn, region: Region, dayMs: number, overrides: readonly DstOverride[]): number {
	const [h, mi] = spawn.time.split(":").map(Number);
	return wallToUtc(region, dayMs + (h * 60 + mi) * 60_000, overrides);
}

/** UTC-midnight ms of the region's local calendar date at an instant. */
function localDay(region: Region, instant: number, overrides: readonly DstOverride[]): number {
	const local = instant + regionOffsetMs(region, instant, overrides);
	return Math.floor(local / DAY_MS) * DAY_MS;
}

/**
 * First occurrence strictly after `now`. Returns null when the spawn's event window
 * (validFrom/validUntil, inclusive UTC dates) has no occurrence left.
 */
export function getNextSpawnDate(
	spawn: BossSpawn,
	region: Region,
	now: Date,
	overrides: readonly DstOverride[] = DST_OVERRIDES,
): Date | null {
	// Before an event starts, look forward from the window start instead of now
	let ref = now.getTime();
	if (spawn.validFrom) {
		const windowStart = parseUtcBoundary(spawn.validFrom, false);
		if (ref < windowStart) ref = windowStart - 1000;
	}

	const base = localDay(region, ref, overrides);
	for (let k = 0; k <= 8; k++) {
		const dayMs = base + k * DAY_MS;
		if (weekdayOf(dayMs) !== spawn.day) continue;
		const t = occurrenceOn(spawn, region, dayMs, overrides);
		if (t <= ref) continue;
		if (spawn.validUntil && t > parseUtcBoundary(spawn.validUntil, true)) return null;
		return new Date(t);
	}
	return null;
}

/**
 * Most recent occurrence at or before `now`. Mirror of getNextSpawnDate. Returns null when
 * no occurrence falls inside the spawn's event window.
 */
export function getMostRecentSpawnDate(
	spawn: BossSpawn,
	region: Region,
	now: Date,
	overrides: readonly DstOverride[] = DST_OVERRIDES,
): Date | null {
	// After an event ends, look backward from the window end instead of now
	let ref = now.getTime();
	if (spawn.validUntil) {
		const windowEnd = parseUtcBoundary(spawn.validUntil, true);
		if (ref > windowEnd) ref = windowEnd;
	}

	const base = localDay(region, ref, overrides);
	for (let k = 0; k >= -8; k--) {
		const dayMs = base + k * DAY_MS;
		if (weekdayOf(dayMs) !== spawn.day) continue;
		const t = occurrenceOn(spawn, region, dayMs, overrides);
		if (t > ref) continue;
		if (spawn.validFrom && t < parseUtcBoundary(spawn.validFrom, false)) return null;
		return new Date(t);
	}
	return null;
}
