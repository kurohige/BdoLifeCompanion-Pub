import { describe, it, expect, vi } from "vitest";
import { get } from "svelte/store";
import {
	formatCountdown,
	formatCountdownClock,
	formatCountdownMinSec,
	formatSpawnTime,
	nextBossSpawn,
	previousBossSpawn,
	tickStore,
} from "./boss-timer";
import { settingsStore } from "./settings";
import * as bossData from "$lib/constants/boss-data";
import {
	BOSSES,
	EU_SCHEDULE,
	NA_SCHEDULE,
	SEA_SCHEDULE,
	SA_SCHEDULE,
	MENA_SCHEDULE,
	REGION_ZONES,
	getSchedule,
	DST_OVERRIDES,
	type BossSpawn,
	type DstOverride,
	type Region,
} from "$lib/constants/boss-data";
import {
	getNextSpawnDate,
	getMostRecentSpawnDate,
	wallToUtc,
	zoneOffsetMs,
} from "$lib/utils/boss-schedule";
import { LEGACY_UTC } from "$lib/utils/boss-legacy-utc.fixture";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ server_region: "SA", market_region: "MENA", hidden_bosses: [] }) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

describe("boss timer ticks", () => {
	it("shows one second until the countdown actually expires", () => {
		for (const ms of [1, 999, 1000]) {
			expect(formatCountdown(ms)).toBe("0m 01s");
			expect(formatCountdownClock(ms)).toBe("00:00:01");
			expect(formatCountdownMinSec(ms)).toBe("00:01");
		}
		expect(formatCountdownClock(59_001)).toBe("00:01:00");
		expect(formatCountdown(0)).toBe("NOW!");
		expect(formatCountdownClock(-1)).toBe("NOW!");
		expect(formatCountdownMinSec(0)).toBe("00:00");
	});

	it("reuses each schedule within a minute and refreshes on clock and settings changes", () => {
		const settings = get(settingsStore);
		const tick = get(tickStore);
		const boundary = Date.parse("2026-12-14T08:00:00Z");
		const schedule = vi.spyOn(bossData, "getSchedule");
		try {
			settingsStore.set({ ...settings, server_region: "MENA", hidden_bosses: [] });
			tickStore.set(boundary - 1500);
			const next = get(nextBossSpawn)!;
			const previous = get(previousBossSpawn)!;
			expect(next.remainingMs).toBe(1500);
			expect(next.spawn.bosses).toEqual(["nouver", "uturi"]);
			schedule.mockClear();

			tickStore.set(boundary - 500);
			expect(get(nextBossSpawn)?.remainingMs).toBe(500);
			expect(get(previousBossSpawn)?.elapsedMs).toBe(previous.elapsedMs + 1000);
			expect(schedule).not.toHaveBeenCalled();

			tickStore.set(boundary);
			expect(get(nextBossSpawn)?.spawnDate.getTime()).toBeGreaterThan(boundary);
			expect(get(previousBossSpawn)?.elapsedMs).toBe(0);
			expect(schedule).toHaveBeenCalledTimes(2);

			settingsStore.update((current) => ({ ...current, hidden_bosses: ["nouver"] }));
			expect(get(previousBossSpawn)?.spawn.bosses).toEqual(["uturi"]);
			expect(get(nextBossSpawn)?.spawn.bosses).not.toContain("nouver");
			expect(schedule).toHaveBeenCalledTimes(4);

			settingsStore.update((current) => ({ ...current, server_region: "SA" }));
			get(nextBossSpawn);
			get(previousBossSpawn);
			expect(schedule.mock.calls.slice(-2)).toEqual([["SA"], ["SA"]]);
			expect(schedule).toHaveBeenCalledTimes(6);

			tickStore.set(boundary + 500);
			get(nextBossSpawn);
			get(previousBossSpawn);
			expect(schedule).toHaveBeenCalledTimes(6);
			tickStore.set(boundary + 100);
			get(nextBossSpawn);
			get(previousBossSpawn);
			expect(schedule).toHaveBeenCalledTimes(8);

			settingsStore.set({ ...settings, server_region: "MENA", hidden_bosses: [] });
			tickStore.set(boundary - 500);
			expect(get(nextBossSpawn)?.spawnDate.getTime()).toBe(boundary);
			expect(get(previousBossSpawn)?.spawnDate.getTime()).toBeLessThan(boundary);
		} finally {
			schedule.mockRestore();
			settingsStore.set(settings);
			tickStore.set(tick);
		}
	});
});

/** The regions with an old UTC table (LEGACY_UTC). MENA came later and has its own tests below. */
type LegacyRegion = keyof typeof LEGACY_UTC;
const REGIONS: LegacyRegion[] = ["EU", "NA", "SEA", "SA"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The old UTC-only maths, kept here as the reference the conversion must reproduce. */
function legacyNext(time: string, day: number, ref: number): number {
	const [h, m] = time.split(":").map(Number);
	const jsDay = day === 6 ? 0 : day + 1;
	const r = new Date(ref);
	let daysUntil = jsDay - r.getUTCDay();
	if (daysUntil < 0) daysUntil += 7;
	const t = new Date(r);
	t.setUTCDate(t.getUTCDate() + daysUntil);
	t.setUTCHours(h, m, 0, 0);
	if (daysUntil === 0 && t.getTime() <= ref) t.setUTCDate(t.getUTCDate() + 7);
	return t.getTime();
}

/** One sorted "instant|bosses" line per schedule row that is NOT Rawr-Rawr. */
function newOccurrences(region: Region, ref: number): string[] {
	return getSchedule(region)
		.filter((s) => !s.bosses.includes("rawrrawr"))
		.map((s) => `${getNextSpawnDate(s, region, new Date(ref))!.toISOString()}|${s.bosses.join(",")}`)
		.sort();
}

function legacyOccurrences(region: LegacyRegion, ref: number, shiftMs: number): string[] {
	return LEGACY_UTC[region]
		.map(([time, day, bosses]) => `${new Date(legacyNext(time, day, ref - shiftMs) + shiftMs).toISOString()}|${bosses.join(",")}`)
		.sort();
}

const spawn = (time: string, day: number, extra: Partial<BossSpawn> = {}): BossSpawn => ({
	time,
	day,
	bosses: ["garmoth"],
	...extra,
});

describe("converted schedule matches the old UTC tables", () => {
	it("SEA and SA give the old UTC instants all year", () => {
		for (const region of ["SEA", "SA"] as LegacyRegion[]) {
			for (const ref of [Date.UTC(2026, 6, 6), Date.UTC(2027, 0, 11)]) {
				expect(newOccurrences(region, ref)).toEqual(legacyOccurrences(region, ref, 0));
			}
		}
	});

	it("NA and EU give the old UTC instants in July (summer time)", () => {
		for (const region of ["NA", "EU"] as LegacyRegion[]) {
			const ref = Date.UTC(2026, 6, 6);
			expect(newOccurrences(region, ref)).toEqual(legacyOccurrences(region, ref, 0));
		}
	});

	it("NA and EU give the old UTC instants + 1 h in January (winter time)", () => {
		for (const region of ["NA", "EU"] as LegacyRegion[]) {
			const ref = Date.UTC(2027, 0, 11);
			expect(newOccurrences(region, ref)).toEqual(legacyOccurrences(region, ref, HOUR));
		}
	});

	it("every region has the same number of rows as the old table (minus Black Shadow, plus 7 Rawr-Rawr)", () => {
		for (const region of REGIONS) {
			expect(getSchedule(region).length).toBe(LEGACY_UTC[region].length + 7);
		}
	});
});

describe("named examples", () => {
	const rawr = (region: Region) => getSchedule(region).find((s) => s.bosses.includes("rawrrawr") && s.day === 0)!;

	it("NA Rawr-Rawr on 2026-12-14 is 2026-12-15T00:00Z (16:00 PT)", () => {
		const t = getNextSpawnDate(rawr("NA"), "NA", new Date("2026-12-14T00:00:00Z"));
		// Monday 16:00 PT = Tuesday 00:00 UTC; from Sunday-night UTC the next Monday-local row is 12-14 16:00 PT
		expect(t!.toISOString()).toBe("2026-12-15T00:00:00.000Z");
	});

	it("EU Rawr-Rawr on 2026-12-14 is 17:00Z (18:00 CET)", () => {
		const t = getNextSpawnDate(rawr("EU"), "EU", new Date("2026-12-14T00:00:00Z"));
		expect(t!.toISOString()).toBe("2026-12-14T17:00:00.000Z");
	});

	it("SEA Rawr-Rawr is 09:00Z", () => {
		const ref = new Date("2026-12-14T00:00:00Z");
		expect(getNextSpawnDate(rawr("SEA"), "SEA", ref)!.toISOString()).toBe("2026-12-14T09:00:00.000Z");
	});

	it("SA Rawr-Rawr is 22:30Z every day", () => {
		const ref = new Date("2026-12-14T00:00:00Z");
		const rows = SA_SCHEDULE.filter((s) => s.bosses.includes("rawrrawr"));
		expect(rows.map((s) => getNextSpawnDate(s, "SA", ref)?.toISOString())).toEqual(
			[14, 15, 16, 17, 18, 19, 20].map((day) => `2026-12-${day}T22:30:00.000Z`),
		);
	});

	it("uses the same SA spawn instant and threshold for the strip and alert, including week rollover", () => {
		const before = get(settingsStore);
		const beforeTick = get(tickStore);
		const hidden = Object.keys(BOSSES).filter((id) => id !== "rawrrawr");
		try {
			settingsStore.update((s) => ({ ...s, server_region: "SA", market_region: "MENA", hidden_bosses: hidden }));
			tickStore.set(Date.parse("2026-12-20T22:25:00Z"));
			const sunday = get(nextBossSpawn)!;
			expect(sunday.spawn.bosses).toEqual(["rawrrawr"]);
			expect(sunday.spawnDate.toISOString()).toBe("2026-12-20T22:30:00.000Z");
			expect(sunday.remainingMs).toBe(5 * 60_000);
			expect(formatSpawnTime(sunday.spawnDate)).toBe(
				new Date("2026-12-20T22:30:00Z").toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" }),
			);
			tickStore.set(Date.parse("2026-12-20T22:30:01Z"));
			expect(get(nextBossSpawn)?.spawnDate.toISOString()).toBe("2026-12-21T22:30:00.000Z");
		} finally {
			settingsStore.set(before);
			tickStore.set(beforeTick);
		}
	});

	it("an NA row whose local weekday differs from its UTC weekday keeps the local weekday", () => {
		// Local Monday 17:00 PT Garmoth-less row: Sangoon+Karanda, Monday 17:00 PT = Tuesday 00:00/01:00 UTC.
		const row = NA_SCHEDULE.find((s) => s.time === "17:00" && s.day === 0 && s.bosses.includes("karanda"))!;
		expect(row).toBeDefined();
		const t = getNextSpawnDate(row, "NA", new Date("2026-12-14T00:00:00Z"))!;
		// 2026-12-14 is a Monday; 17:00 PST = 01:00Z on the 15th (a Tuesday in UTC)
		expect(t.toISOString()).toBe("2026-12-15T01:00:00.000Z");
		expect(t.getUTCDay()).toBe(2);
	});
});

describe("across a clock change", () => {
	// US clocks go forward 2027-03-14 at 10:00Z; a Monday 16:00 PT row.
	const row = spawn("16:00", 0);

	it("next spawn moves by one hour of UTC across the change", () => {
		const before = getNextSpawnDate(row, "NA", new Date("2027-03-08T00:00:00Z"))!; // Mon 03-08, PST
		expect(before.toISOString()).toBe("2027-03-09T00:00:00.000Z");
		const after = getNextSpawnDate(row, "NA", new Date("2027-03-13T00:00:00Z"))!; // next Mon 03-15, PDT
		expect(after.toISOString()).toBe("2027-03-15T23:00:00.000Z");
	});

	it("next spawn from 2027-03-13 to 2027-03-15 for an NA daily row", () => {
		const daily = (d: number) => spawn("16:00", d);
		const sat = getNextSpawnDate(daily(5), "NA", new Date("2027-03-13T00:00:00Z"))!; // Sat 03-13 16:00 PST
		const sun = getNextSpawnDate(daily(6), "NA", new Date("2027-03-13T00:00:00Z"))!; // Sun 03-14 16:00 PDT
		const mon = getNextSpawnDate(daily(0), "NA", new Date("2027-03-13T00:00:00Z"))!; // Mon 03-15 16:00 PDT
		expect(sat.toISOString()).toBe("2027-03-14T00:00:00.000Z");
		expect(sun.toISOString()).toBe("2027-03-14T23:00:00.000Z");
		expect(mon.toISOString()).toBe("2027-03-15T23:00:00.000Z");
	});

	it("most recent spawn on both sides of the change", () => {
		const sun = spawn("16:00", 6);
		// Before the change: Sun 03-07 16:00 PST = 03-08T00:00Z
		expect(getMostRecentSpawnDate(sun, "NA", new Date("2027-03-12T00:00:00Z"))!.toISOString()).toBe("2027-03-08T00:00:00.000Z");
		// After the change: Sun 03-14 16:00 PDT = 23:00Z
		expect(getMostRecentSpawnDate(sun, "NA", new Date("2027-03-16T00:00:00Z"))!.toISOString()).toBe("2027-03-14T23:00:00.000Z");
	});

	it("EU follows its own change date (2027-03-28 at 01:00Z)", () => {
		const eu = spawn("18:00", 6);
		expect(getNextSpawnDate(eu, "EU", new Date("2027-03-22T00:00:00Z"))!.toISOString()).toBe("2027-03-28T16:00:00.000Z");
		expect(getNextSpawnDate(eu, "EU", new Date("2027-03-15T00:00:00Z"))!.toISOString()).toBe("2027-03-21T17:00:00.000Z");
	});
});

describe("game switch-date overrides", () => {
	// The clocks changed but the game keeps winter times until its maintenance.
	const override: DstOverride = {
		region: "NA",
		from: "2027-03-14T10:00:00Z",
		until: "2027-03-18T02:00:00Z",
		utcOffsetMinutes: -480,
	};
	const sun = spawn("16:00", 6); // Sunday 16:00 PT

	it("inside the window the fixed offset wins", () => {
		const t = getNextSpawnDate(sun, "NA", new Date("2027-03-14T10:30:00Z"), [override])!;
		// zone rule (PDT) would say 23:00Z; the game still uses PST: 16:00 + 8 h = 00:00Z next day
		expect(t.toISOString()).toBe("2027-03-15T00:00:00.000Z");
		expect(getNextSpawnDate(sun, "NA", new Date("2027-03-14T10:30:00Z"), [])!.toISOString()).toBe("2027-03-14T23:00:00.000Z");
	});

	it("outside the window the zone rule applies", () => {
		const t = getNextSpawnDate(sun, "NA", new Date("2027-03-18T03:00:00Z"), [override])!;
		expect(t.toISOString()).toBe("2027-03-21T23:00:00.000Z");
		const early = getNextSpawnDate(sun, "NA", new Date("2027-02-01T00:00:00Z"), [override])!;
		expect(early.toISOString()).toBe("2027-02-08T00:00:00.000Z"); // Sun 02-07 16:00 PST
	});

	it("an override for another region does not apply", () => {
		const t = getNextSpawnDate(sun, "NA", new Date("2027-03-14T10:30:00Z"), [{ ...override, region: "EU" }])!;
		expect(t.toISOString()).toBe("2027-03-14T23:00:00.000Z");
	});

	it("the shipped override list is empty", () => {
		expect(DST_OVERRIDES).toEqual([]);
	});
});

describe("wall-clock edge cases", () => {
	it("a wall time inside the spring gap does not crash and shifts forward by the gap", () => {
		// 2027-03-14 02:30 PT does not exist; it fires with 03:30 PDT = 10:30Z
		const t = wallToUtc("NA", Date.UTC(2027, 2, 14, 2, 30));
		expect(new Date(t).toISOString()).toBe("2027-03-14T10:30:00.000Z");
	});

	it("a wall time that exists twice picks the earlier instant", () => {
		// 2026-11-01 01:30 PT occurs as PDT (08:30Z) then PST (09:30Z)
		expect(new Date(wallToUtc("NA", Date.UTC(2026, 10, 1, 1, 30))).toISOString()).toBe("2026-11-01T08:30:00.000Z");
		// 2026-10-25 02:30 CET occurs as CEST (00:30Z) then CET (01:30Z)
		expect(new Date(wallToUtc("EU", Date.UTC(2026, 9, 25, 2, 30))).toISOString()).toBe("2026-10-25T00:30:00.000Z");
	});

	it("a spawn in the gap is still found by the next-spawn search", () => {
		const t = getNextSpawnDate(spawn("02:30", 6), "NA", new Date("2027-03-10T00:00:00Z"))!;
		expect(t.toISOString()).toBe("2027-03-14T10:30:00.000Z");
	});

	it("zone offsets are what the zone says", () => {
		expect(zoneOffsetMs("America/Los_Angeles", Date.UTC(2026, 6, 1))).toBe(-7 * HOUR);
		expect(zoneOffsetMs("America/Los_Angeles", Date.UTC(2026, 11, 1))).toBe(-8 * HOUR);
		expect(zoneOffsetMs("Europe/Berlin", Date.UTC(2026, 6, 1))).toBe(2 * HOUR);
		expect(zoneOffsetMs("Europe/Berlin", Date.UTC(2026, 11, 1))).toBe(HOUR);
	});
});

describe("event windows still work", () => {
	const ev = spawn("12:00", 2, { validFrom: "2027-01-10", validUntil: "2027-01-20" });

	it("next spawn before the window starts is the first one inside it", () => {
		expect(getNextSpawnDate(ev, "SEA", new Date("2027-01-01T00:00:00Z"))!.toISOString()).toBe("2027-01-13T04:00:00.000Z");
	});

	it("no next spawn after the window ends", () => {
		expect(getNextSpawnDate(ev, "SEA", new Date("2027-01-21T00:00:00Z"))).toBeNull();
	});

	it("most recent spawn after the window ends is the last one inside it", () => {
		expect(getMostRecentSpawnDate(ev, "SEA", new Date("2027-03-01T00:00:00Z"))!.toISOString()).toBe("2027-01-20T04:00:00.000Z");
	});

	it("no most recent spawn before the window starts", () => {
		expect(getMostRecentSpawnDate(ev, "SEA", new Date("2027-01-05T00:00:00Z"))).toBeNull();
	});
});

describe("roster", () => {
	it("Black Shadow is gone from every region and from the boss list", () => {
		for (const region of REGIONS) {
			for (const s of getSchedule(region)) expect(s.bosses as string[]).not.toContain("blackshadow");
		}
		expect(Object.keys(BOSSES)).not.toContain("blackshadow");
	});

	it("Rawr-Rawr spawns daily in all five regions", () => {
		const tables: Record<Region, BossSpawn[]> = {
			EU: EU_SCHEDULE,
			NA: NA_SCHEDULE,
			SEA: SEA_SCHEDULE,
			SA: SA_SCHEDULE,
			MENA: MENA_SCHEDULE,
		};
		for (const region of REGIONS) {
			const days = tables[region].filter((s) => s.bosses.includes("rawrrawr")).map((s) => s.day).sort();
			expect(days).toEqual([0, 1, 2, 3, 4, 5, 6]);
		}
		expect(BOSSES.rawrrawr.image).toBe("/bosses/rawrrawr.png");
	});

	it("each legacy region has a consistent local time for Rawr-Rawr", () => {
		// MENA is not in REGIONS: its Sunday Rawr-Rawr is 15:00 (tested in the MENA block).
		const hours: Record<LegacyRegion, string> = { NA: "16:00", EU: "18:00", SEA: "17:00", SA: "19:30" };
		for (const region of REGIONS) {
			for (const s of getSchedule(region).filter((r) => r.bosses.includes("rawrrawr"))) expect(s.time).toBe(hours[region]);
		}
	});

	it("one-day span: every row yields a next spawn within 7 days", () => {
		const now = new Date("2026-12-14T12:00:00Z");
		for (const region of REGIONS) {
			for (const s of getSchedule(region)) {
				const t = getNextSpawnDate(s, region, now)!;
				expect(t.getTime() - now.getTime()).toBeGreaterThan(0);
				expect(t.getTime() - now.getTime()).toBeLessThanOrEqual(7 * DAY + HOUR);
			}
		}
	});
});

describe("MENA (UTC+3, confirmed in game on 2026-12-23)", () => {
	/** The soonest spawn of the whole MENA table from `ref`, as "instant|bosses". */
	function nextMena(ref: string, rows: BossSpawn[] = MENA_SCHEDULE): string {
		const hits = rows
			.map((s) => ({ s, t: getNextSpawnDate(s, "MENA", new Date(ref))! }))
			.sort((a, b) => a.t.getTime() - b.t.getTime());
		return `${hits[0].t.toISOString()}|${hits[0].s.bosses.join(",")}`;
	}

	it("is its own table, in Asia/Riyadh, with every row of the official page", () => {
		expect(getSchedule("MENA")).toBe(MENA_SCHEDULE);
		expect(REGION_ZONES.MENA).toBe("Asia/Riyadh");
		expect(MENA_SCHEDULE).toHaveLength(57);
		for (const s of MENA_SCHEDULE) for (const id of s.bosses) expect(BOSSES[id]).toBeDefined();
	});

	it("Monday 03:00 local: no 01:00 row on Monday, the next spawn is 11:00 Nouver + Uturi (08:00Z)", () => {
		// 2026-12-14 is a Monday; 00:00Z = 03:00 in UTC+3.
		expect(nextMena("2026-12-14T00:00:00Z")).toBe("2026-12-14T08:00:00.000Z|nouver,uturi");
	});

	it("Garmoth 14:00 local is 11:00Z every day, winter and summer alike", () => {
		const row = MENA_SCHEDULE.find((s) => s.time === "14:00" && s.day === 2)!;
		expect(getNextSpawnDate(row, "MENA", new Date("2026-12-14T00:00:00Z"))!.toISOString()).toBe("2026-12-16T11:00:00.000Z");
		expect(getNextSpawnDate(row, "MENA", new Date("2027-07-05T00:00:00Z"))!.toISOString()).toBe("2027-07-07T11:00:00.000Z");
	});

	it("Saturday night has no 23:15 or 23:30 spawn: after 22:50 the next is Sunday 00:15 Garmoth", () => {
		expect(MENA_SCHEDULE.some((s) => s.day === 5 && (s.time === "23:15" || s.time === "23:30"))).toBe(false);
		// Saturday 2026-12-19 19:50Z = 22:50 local.
		expect(nextMena("2026-12-19T19:50:00Z")).toBe("2026-12-19T21:15:00.000Z|garmoth");
		// The next 23:30 row is Sunday's (Kzarka + Golden Pig King), 20:30Z.
		const late = MENA_SCHEDULE.filter((s) => s.time === "23:30");
		expect(nextMena("2026-12-19T19:50:00Z", late)).toBe("2026-12-20T20:30:00.000Z|kzarka,pigking");
	});

	it("every row yields a next spawn within 7 days", () => {
		const now = new Date("2026-12-14T12:00:00Z");
		for (const s of MENA_SCHEDULE) {
			const t = getNextSpawnDate(s, "MENA", now)!;
			expect(t.getTime() - now.getTime()).toBeGreaterThan(0);
			expect(t.getTime() - now.getTime()).toBeLessThanOrEqual(7 * DAY);
		}
	});

	it("Rawr-Rawr is 17:00 Monday to Saturday and 15:00 on Sunday, where Vell has 17:00", () => {
		const rawr = MENA_SCHEDULE.filter((s) => s.bosses.includes("rawrrawr"));
		expect(rawr.map((s) => s.day).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
		expect(rawr.filter((s) => s.day < 6).map((s) => s.time)).toEqual(Array(6).fill("17:00"));
		expect(getNextSpawnDate(rawr.find((s) => s.day === 0)!, "MENA", new Date("2026-12-14T00:00:00Z"))!.toISOString()).toBe(
			"2026-12-14T14:00:00.000Z",
		);
		expect(rawr.find((s) => s.day === 6)!.time).toBe("15:00");
		expect(MENA_SCHEDULE.find((s) => s.day === 6 && s.time === "17:00")!.bosses).toEqual(["vell"]);
		// Sunday 2026-12-20 15:00 local = 12:00Z.
		expect(getNextSpawnDate(rawr.find((s) => s.day === 6)!, "MENA", new Date("2026-12-14T00:00:00Z"))!.toISOString()).toBe(
			"2026-12-20T12:00:00.000Z",
		);
	});
});
