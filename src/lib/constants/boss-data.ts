/**
 * Boss schedule data for BDO world bosses.
 *
 * FORMAT. Every spawn row is the region's LOCAL wall-clock time, as printed in the official
 * boss tables: `time` is "HH:MM" and `day` (0=Mon .. 6=Sun) is the LOCAL weekday, so a late
 * evening Pacific boss is the next UTC day and the timer works that out itself. The zones
 * are in REGION_ZONES: NA = America/Los_Angeles (PT), EU = Europe/Berlin (CET/CEST),
 * SEA = Asia/Singapore (GMT+8), SA = America/Sao_Paulo (UTC-3), MENA = Asia/Riyadh (UTC+3).
 * SEA, SA and MENA have no clock change; NA and EU follow it, so their UTC instants move by one
 * hour in winter.
 *
 * MENA SOURCE. The official Turkey/MENA "World Boss Raids" wiki page,
 * https://blackdesert.pearlabyss.com/tr/en-US/Game/Wiki?_masterWikiNo=66 (table image uploaded
 * 2026-10-30, page edited 2026-12-08). The page does NOT print its time zone: UTC+3 (IANA
 * Asia/Riyadh, no DST) is an ASSUMPTION, not confirmed. If MENA players report every boss one
 * or more hours off, the zone in REGION_ZONES is the thing to change, not the rows.
 *
 * Do NOT edit NA/EU rows when the clocks change: the zone rule moves them. The one exception
 * is the game's own switch date (below).
 *
 * SWITCH DATES. The game moves its boss times at a Thursday maintenance, not on the clock-change
 * date (2026 autumn: NA bosses moved Oct 29, the US clocks changed Nov 1; EU clocks changed
 * Oct 25, EU bosses moved Oct 29). In the gap between the clock change and the game's switch
 * the zone rule is wrong, so DST_OVERRIDES lists those windows. From the official DST notice
 * add one entry: { region, from, until, utcOffsetMinutes }, where `from`/`until` are ISO
 * instants (e.g. "2027-03-14T10:00:00Z") and `utcOffsetMinutes` is the offset the GAME uses in
 * between (NA winter time = -480, NA summer = -420, EU winter = 60, EU summer = 120).
 * Example: the clocks go forward on 2027-03-14 but the game keeps winter times until the
 * maintenance on Thursday 2027-03-18 at 02:00 UTC:
 *   { region: "NA", from: "2027-03-14T10:00:00Z", until: "2027-03-18T02:00:00Z", utcOffsetMinutes: -480 }
 * Between the two instants that region's rows use the fixed offset; outside them the zone's own
 * rule applies. Old entries are inert once past and can be pruned any time.
 */

export type BossId =
	| "garmoth"
	| "bulgasal"
	| "sangoon"
	| "karanda"
	| "kutum"
	| "kzarka"
	| "nouver"
	| "pigking"
	| "uturi"
	| "offin"
	| "quint"
	| "muraka"
	| "rawrrawr"
	| "vell";

export type Region = "EU" | "NA" | "SEA" | "SA" | "MENA";

/** IANA zone whose wall clock each region's schedule rows are written in. */
export const REGION_ZONES: Record<Region, string> = {
	NA: "America/Los_Angeles",
	EU: "Europe/Berlin",
	SEA: "Asia/Singapore",
	SA: "America/Sao_Paulo",
	// Assumed, not printed on the source page (see header).
	MENA: "Asia/Riyadh",
};

/** A window in which the game uses a fixed UTC offset instead of the zone's own rule. */
export interface DstOverride {
	region: Region;
	/** ISO instant, inclusive. */
	from: string;
	/** ISO instant, exclusive. */
	until: string;
	utcOffsetMinutes: number;
}

/** The game's actual switch dates. Empty until BDO announces the next one (see header). */
export const DST_OVERRIDES: DstOverride[] = [];

export interface BossInfo {
	id: BossId;
	name: string;
	image: string;
	color: string;
	isRare: boolean;
	/**
	 * Present only on limited-time event bosses. Dates are "YYYY-MM-DD" (UTC, inclusive).
	 * Once `until` has passed, the boss disappears from the settings panel automatically
	 * and its schedule entries stop producing spawns — no manual removal deadline.
	 */
	event?: { from: string; until: string };
}

export interface BossSpawn {
	time: string; // "HH:MM" local wall clock of the region's zone (REGION_ZONES)
	day: number; // LOCAL weekday: 0=Monday, 1=Tuesday, ..., 6=Sunday
	bosses: BossId[];
	/**
	 * Optional event window ("YYYY-MM-DD" UTC, inclusive). Occurrences outside the
	 * window are ignored by the timer, so expired event entries are inert and can be
	 * pruned whenever convenient instead of on a deadline.
	 *
	 * To add an event boss: add its BossId + BOSSES entry (with `event`), then spawn
	 * rows carrying `validFrom`/`validUntil` in the affected region schedules.
	 */
	validFrom?: string;
	validUntil?: string;
}

export const BOSSES: Record<BossId, BossInfo> = {
	garmoth: { id: "garmoth", name: "Garmoth", image: "/bosses/garmoth.png", color: "#E85D75", isRare: false },
	bulgasal: { id: "bulgasal", name: "Bulgasal", image: "/bosses/bulgasal.png", color: "#E85D75", isRare: false },
	sangoon: { id: "sangoon", name: "Sangoon", image: "/bosses/sangoon.png", color: "#00FF9D", isRare: false },
	karanda: { id: "karanda", name: "Karanda", image: "/bosses/karanda.png", color: "#5B9FFF", isRare: false },
	kutum: { id: "kutum", name: "Kutum", image: "/bosses/kutum.png", color: "#C77DFF", isRare: false },
	kzarka: { id: "kzarka", name: "Kzarka", image: "/bosses/kzarka.png", color: "#E85D75", isRare: false },
	nouver: { id: "nouver", name: "Nouver", image: "/bosses/nouver.png", color: "#FF9D3D", isRare: false },
	pigking: { id: "pigking", name: "Golden Pig King", image: "/bosses/pigking.png", color: "#FFD700", isRare: false },
	uturi: { id: "uturi", name: "Uturi", image: "/bosses/uturi.png", color: "#A0A0A0", isRare: false },
	offin: { id: "offin", name: "Offin", image: "/bosses/offin.png", color: "#A0A0A0", isRare: true },
	quint: { id: "quint", name: "Quint", image: "/bosses/quint.png", color: "#A0A0A0", isRare: true },
	muraka: { id: "muraka", name: "Muraka", image: "/bosses/muraka.png", color: "#A0A0A0", isRare: true },
	rawrrawr: { id: "rawrrawr", name: "Rawr-Rawr", image: "/bosses/rawrrawr.png", color: "#2EC4A0", isRare: false },
	vell: { id: "vell", name: "Vell", image: "/bosses/vell.png", color: "#00E5FF", isRare: false },
};

// Day indices: 0=Monday, 1=Tuesday, 2=Wednesday, 3=Thursday, 4=Friday, 5=Saturday, 6=Sunday
// EU rows are CET/CEST wall clock (converted mechanically from the old summer-time UTC table: +2 h),
// NA rows are Pacific wall clock (-7 h), SEA rows GMT+8 (+8 h), SA rows UTC-3 (-3 h).
// Rawr-Rawr (permanent daily world boss since 2026-10-29): NA 16:00 PT, EU 18:00 CET, SEA 17:00.
// Pearl Abyss SA's 2026-10-29 Laurau notice lists a daily spawn at 19:30 São Paulo time.

export const EU_SCHEDULE: BossSpawn[] = [
	// 00:15
	{ time: "00:15", day: 0, bosses: ["uturi", "kutum"] }, // Mon
	{ time: "00:15", day: 1, bosses: ["sangoon", "karanda"] }, // Tue
	{ time: "00:15", day: 2, bosses: ["pigking", "kzarka"] }, // Wed
	{ time: "00:15", day: 3, bosses: ["uturi", "nouver"] }, // Thu
	{ time: "00:15", day: 4, bosses: ["pigking", "karanda"] }, // Fri
	{ time: "00:15", day: 5, bosses: ["bulgasal", "kzarka"] }, // Sat
	{ time: "00:15", day: 6, bosses: ["bulgasal", "nouver"] }, // Sun

	// 02:00
	{ time: "02:00", day: 0, bosses: ["sangoon", "karanda"] }, // Mon
	{ time: "02:00", day: 3, bosses: ["pigking", "kzarka"] }, // Thu
	{ time: "02:00", day: 4, bosses: ["bulgasal", "nouver"] }, // Fri
	{ time: "02:00", day: 5, bosses: ["uturi", "offin"] }, // Sat
	{ time: "02:00", day: 6, bosses: ["pigking", "kutum"] }, // Sun

	// 12:00
	{ time: "12:00", day: 0, bosses: ["sangoon", "nouver"] }, // Mon
	{ time: "12:00", day: 1, bosses: ["bulgasal", "kutum"] }, // Tue
	{ time: "12:00", day: 2, bosses: ["sangoon", "karanda"] }, // Wed
	{ time: "12:00", day: 4, bosses: ["uturi", "kutum"] }, // Fri
	{ time: "12:00", day: 5, bosses: ["pigking", "nouver"] }, // Sat
	{ time: "12:00", day: 6, bosses: ["uturi", "kzarka"] }, // Sun

	// 14:00
	{ time: "14:00", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "14:00", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "14:00", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "14:00", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "14:00", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "14:00", day: 5, bosses: ["garmoth"] }, // Sat
	{ time: "14:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 16:00
	{ time: "16:00", day: 0, bosses: ["uturi", "kutum"] }, // Mon
	{ time: "16:00", day: 1, bosses: ["pigking", "nouver"] }, // Tue
	{ time: "16:00", day: 2, bosses: ["bulgasal", "offin"] }, // Wed
	{ time: "16:00", day: 3, bosses: ["sangoon", "karanda"] }, // Thu
	{ time: "16:00", day: 4, bosses: ["bulgasal", "kzarka"] }, // Fri
	{ time: "16:00", day: 6, bosses: ["vell"] }, // Sun

	// 18:00
	{ time: "18:00", day: 0, bosses: ["rawrrawr"] }, // Mon
	{ time: "18:00", day: 1, bosses: ["rawrrawr"] }, // Tue
	{ time: "18:00", day: 2, bosses: ["rawrrawr"] }, // Wed
	{ time: "18:00", day: 3, bosses: ["rawrrawr"] }, // Thu
	{ time: "18:00", day: 4, bosses: ["rawrrawr"] }, // Fri
	{ time: "18:00", day: 5, bosses: ["rawrrawr"] }, // Sat
	{ time: "18:00", day: 6, bosses: ["rawrrawr"] }, // Sun

	// 19:00
	{ time: "19:00", day: 0, bosses: ["pigking", "nouver"] }, // Mon
	{ time: "19:00", day: 1, bosses: ["uturi", "kzarka"] }, // Tue
	{ time: "19:00", day: 2, bosses: ["vell"] }, // Wed
	{ time: "19:00", day: 3, bosses: ["bulgasal", "kutum"] }, // Thu
	{ time: "19:00", day: 4, bosses: ["sangoon", "offin"] }, // Fri
	{ time: "19:00", day: 5, bosses: ["sangoon", "karanda"] }, // Sat

	// 19:15
	{ time: "19:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 22:15
	{ time: "22:15", day: 0, bosses: ["bulgasal", "kzarka"] }, // Mon
	{ time: "22:15", day: 1, bosses: ["quint", "muraka"] }, // Tue
	{ time: "22:15", day: 2, bosses: ["uturi", "nouver"] }, // Wed
	{ time: "22:15", day: 3, bosses: ["quint", "muraka"] }, // Thu
	{ time: "22:15", day: 4, bosses: ["pigking", "kutum"] }, // Fri
	{ time: "22:15", day: 6, bosses: ["sangoon", "karanda"] }, // Sun

	// 23:15
	{ time: "23:15", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "23:15", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "23:15", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "23:15", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "23:15", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "23:15", day: 6, bosses: ["garmoth"] }, // Sun
];

export const NA_SCHEDULE: BossSpawn[] = [
	// 00:00
	{ time: "00:00", day: 0, bosses: ["pigking", "kzarka"] }, // Mon
	{ time: "00:00", day: 1, bosses: ["sangoon", "nouver"] }, // Tue
	{ time: "00:00", day: 2, bosses: ["pigking", "kutum"] }, // Wed
	{ time: "00:00", day: 3, bosses: ["bulgasal", "karanda"] }, // Thu
	{ time: "00:00", day: 4, bosses: ["uturi", "kzarka"] }, // Fri
	{ time: "00:00", day: 5, bosses: ["bulgasal", "nouver"] }, // Sat
	{ time: "00:00", day: 6, bosses: ["sangoon", "offin"] }, // Sun

	// 10:00
	{ time: "10:00", day: 0, bosses: ["uturi", "nouver"] }, // Mon
	{ time: "10:00", day: 1, bosses: ["pigking", "kutum"] }, // Tue
	{ time: "10:00", day: 2, bosses: ["bulgasal", "nouver"] }, // Wed
	{ time: "10:00", day: 3, bosses: ["sangoon", "kzarka"] }, // Thu
	{ time: "10:00", day: 4, bosses: ["bulgasal", "karanda"] }, // Fri
	{ time: "10:00", day: 5, bosses: ["uturi", "kzarka"] }, // Sat
	{ time: "10:00", day: 6, bosses: ["pigking", "kutum"] }, // Sun

	// 12:00
	{ time: "12:00", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "12:00", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "12:00", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "12:00", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "12:00", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "12:00", day: 5, bosses: ["garmoth"] }, // Sat
	{ time: "12:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 14:00
	{ time: "14:00", day: 3, bosses: ["quint", "muraka"] }, // Thu
	{ time: "14:00", day: 4, bosses: ["sangoon", "kutum"] }, // Fri
	{ time: "14:00", day: 6, bosses: ["vell"] }, // Sun

	// 16:00
	{ time: "16:00", day: 0, bosses: ["rawrrawr"] }, // Mon
	{ time: "16:00", day: 1, bosses: ["rawrrawr"] }, // Tue
	{ time: "16:00", day: 2, bosses: ["rawrrawr"] }, // Wed
	{ time: "16:00", day: 3, bosses: ["rawrrawr"] }, // Thu
	{ time: "16:00", day: 4, bosses: ["rawrrawr"] }, // Fri
	{ time: "16:00", day: 5, bosses: ["rawrrawr"] }, // Sat
	{ time: "16:00", day: 6, bosses: ["rawrrawr"] }, // Sun

	// 17:00
	{ time: "17:00", day: 0, bosses: ["sangoon", "karanda"] }, // Mon
	{ time: "17:00", day: 1, bosses: ["bulgasal", "kzarka"] }, // Tue
	{ time: "17:00", day: 2, bosses: ["vell"] }, // Wed
	{ time: "17:00", day: 3, bosses: ["uturi", "offin"] }, // Thu
	{ time: "17:00", day: 4, bosses: ["pigking", "nouver"] }, // Fri
	{ time: "17:00", day: 5, bosses: ["quint", "muraka"] }, // Sat
	{ time: "17:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 20:15
	{ time: "20:15", day: 0, bosses: ["pigking", "kutum"] }, // Mon
	{ time: "20:15", day: 1, bosses: ["sangoon", "nouver"] }, // Tue
	{ time: "20:15", day: 2, bosses: ["sangoon", "karanda"] }, // Wed
	{ time: "20:15", day: 3, bosses: ["bulgasal", "kutum"] }, // Thu
	{ time: "20:15", day: 4, bosses: ["uturi", "kzarka"] }, // Fri
	{ time: "20:15", day: 6, bosses: ["uturi", "karanda"] }, // Sun

	// 21:15
	{ time: "21:15", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "21:15", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "21:15", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "21:15", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "21:15", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "21:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 22:15
	{ time: "22:15", day: 0, bosses: ["bulgasal", "offin"] }, // Mon
	{ time: "22:15", day: 1, bosses: ["uturi", "karanda"] }, // Tue
	{ time: "22:15", day: 2, bosses: ["uturi", "kzarka"] }, // Wed
	{ time: "22:15", day: 3, bosses: ["pigking", "nouver"] }, // Thu
	{ time: "22:15", day: 4, bosses: ["sangoon", "karanda"] }, // Fri
	{ time: "22:15", day: 5, bosses: ["pigking", "kutum"] }, // Sat
	{ time: "22:15", day: 6, bosses: ["bulgasal", "nouver"] }, // Sun
];

export const SEA_SCHEDULE: BossSpawn[] = [
	// 00:00
	{ time: "00:00", day: 3, bosses: ["vell"] }, // Thu

	// 01:30
	{ time: "01:30", day: 0, bosses: ["karanda", "bulgasal"] }, // Mon
	{ time: "01:30", day: 1, bosses: ["nouver", "sangoon"] }, // Tue
	{ time: "01:30", day: 2, bosses: ["offin", "pigking"] }, // Wed
	{ time: "01:30", day: 3, bosses: ["kutum", "uturi"] }, // Thu
	{ time: "01:30", day: 4, bosses: ["nouver", "sangoon"] }, // Fri
	{ time: "01:30", day: 6, bosses: ["kzarka", "pigking"] }, // Sun

	// 11:00
	{ time: "11:00", day: 0, bosses: ["kzarka", "uturi"] }, // Mon
	{ time: "11:00", day: 1, bosses: ["kutum", "pigking"] }, // Tue
	{ time: "11:00", day: 2, bosses: ["nouver", "bulgasal"] }, // Wed
	{ time: "11:00", day: 3, bosses: ["kzarka", "sangoon"] }, // Thu
	{ time: "11:00", day: 4, bosses: ["kutum", "bulgasal"] }, // Fri
	{ time: "11:00", day: 5, bosses: ["karanda", "pigking"] }, // Sat
	{ time: "11:00", day: 6, bosses: ["nouver", "sangoon"] }, // Sun

	// 14:00
	{ time: "14:00", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "14:00", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "14:00", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "14:00", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "14:00", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "14:00", day: 5, bosses: ["garmoth"] }, // Sat
	{ time: "14:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 15:00
	{ time: "15:00", day: 0, bosses: ["kutum", "pigking"] }, // Mon
	{ time: "15:00", day: 1, bosses: ["kzarka", "sangoon"] }, // Tue
	{ time: "15:00", day: 2, bosses: ["karanda", "uturi"] }, // Wed
	{ time: "15:00", day: 3, bosses: ["nouver", "pigking"] }, // Thu
	{ time: "15:00", day: 4, bosses: ["karanda", "uturi"] }, // Fri
	{ time: "15:00", day: 5, bosses: ["kutum", "sangoon"] }, // Sat
	{ time: "15:00", day: 6, bosses: ["kutum", "bulgasal"] }, // Sun

	// 16:00
	{ time: "16:00", day: 6, bosses: ["vell"] }, // Sun

	// 17:00
	{ time: "17:00", day: 0, bosses: ["rawrrawr"] }, // Mon
	{ time: "17:00", day: 1, bosses: ["rawrrawr"] }, // Tue
	{ time: "17:00", day: 2, bosses: ["rawrrawr"] }, // Wed
	{ time: "17:00", day: 3, bosses: ["rawrrawr"] }, // Thu
	{ time: "17:00", day: 4, bosses: ["rawrrawr"] }, // Fri
	{ time: "17:00", day: 5, bosses: ["rawrrawr"] }, // Sat
	{ time: "17:00", day: 6, bosses: ["rawrrawr"] }, // Sun

	// 18:00
	{ time: "18:00", day: 5, bosses: ["garmoth"] }, // Sat

	// 19:00
	{ time: "19:00", day: 1, bosses: ["quint", "muraka"] }, // Tue
	{ time: "19:00", day: 5, bosses: ["quint", "muraka"] }, // Sat

	// 20:00
	{ time: "20:00", day: 0, bosses: ["karanda", "sangoon"] }, // Mon
	{ time: "20:00", day: 1, bosses: ["kzarka", "uturi"] }, // Tue
	{ time: "20:00", day: 2, bosses: ["kutum", "bulgasal"] }, // Wed
	{ time: "20:00", day: 3, bosses: ["kzarka", "sangoon"] }, // Thu
	{ time: "20:00", day: 4, bosses: ["nouver", "pigking"] }, // Fri
	{ time: "20:00", day: 5, bosses: ["karanda", "bulgasal"] }, // Sat

	// 20:15
	{ time: "20:15", day: 6, bosses: ["kzarka", "uturi"] }, // Sun

	// 23:15
	{ time: "23:15", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "23:15", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "23:15", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "23:15", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "23:15", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "23:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 23:30
	{ time: "23:30", day: 0, bosses: ["offin", "uturi"] }, // Mon
	{ time: "23:30", day: 1, bosses: ["nouver", "bulgasal"] }, // Tue
	{ time: "23:30", day: 3, bosses: ["karanda", "uturi"] }, // Thu
	{ time: "23:30", day: 4, bosses: ["offin", "bulgasal"] }, // Fri
	{ time: "23:30", day: 6, bosses: ["nouver", "pigking"] }, // Sun
];

export const SA_SCHEDULE: BossSpawn[] = [
	// 02:00
	{ time: "02:00", day: 0, bosses: ["kzarka", "bulgasal"] }, // Mon
	{ time: "02:00", day: 1, bosses: ["nouver", "uturi"] }, // Tue
	{ time: "02:00", day: 2, bosses: ["offin", "pigking"] }, // Wed
	{ time: "02:00", day: 4, bosses: ["karanda", "sangoon"] }, // Fri
	{ time: "02:00", day: 5, bosses: ["kutum", "bulgasal"] }, // Sat
	{ time: "02:00", day: 6, bosses: ["nouver", "sangoon"] }, // Sun

	// 11:00
	{ time: "11:00", day: 0, bosses: ["nouver", "sangoon"] }, // Mon
	{ time: "11:00", day: 1, bosses: ["kutum", "pigking"] }, // Tue
	{ time: "11:00", day: 2, bosses: ["nouver", "uturi"] }, // Wed
	{ time: "11:00", day: 3, bosses: ["kzarka", "sangoon"] }, // Thu
	{ time: "11:00", day: 4, bosses: ["offin", "bulgasal"] }, // Fri
	{ time: "11:00", day: 5, bosses: ["karanda", "uturi"] }, // Sat
	{ time: "11:00", day: 6, bosses: ["kutum", "bulgasal"] }, // Sun

	// 14:00
	{ time: "14:00", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "14:00", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "14:00", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "14:00", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "14:00", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "14:00", day: 5, bosses: ["garmoth"] }, // Sat
	{ time: "14:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 16:00
	{ time: "16:00", day: 0, bosses: ["kutum", "pigking"] }, // Mon
	{ time: "16:00", day: 1, bosses: ["nouver", "sangoon"] }, // Tue
	{ time: "16:00", day: 2, bosses: ["karanda", "sangoon"] }, // Wed
	{ time: "16:00", day: 3, bosses: ["nouver", "bulgasal"] }, // Thu
	{ time: "16:00", day: 4, bosses: ["kzarka", "uturi"] }, // Fri
	{ time: "16:00", day: 5, bosses: ["kzarka", "pigking"] }, // Sat
	{ time: "16:00", day: 6, bosses: ["karanda", "uturi"] }, // Sun

	// 17:00
	{ time: "17:00", day: 6, bosses: ["vell"] }, // Sun

	// 17:30
	{ time: "17:30", day: 6, bosses: ["garmoth"] }, // Sun

	// 19:00
	{ time: "19:00", day: 2, bosses: ["quint", "muraka"] }, // Wed
	{ time: "19:00", day: 4, bosses: ["vell"] }, // Fri
	{ time: "19:00", day: 5, bosses: ["quint", "muraka"] }, // Sat

	// 19:30
	{ time: "19:30", day: 0, bosses: ["rawrrawr"] }, // Mon
	{ time: "19:30", day: 1, bosses: ["rawrrawr"] }, // Tue
	{ time: "19:30", day: 2, bosses: ["rawrrawr"] }, // Wed
	{ time: "19:30", day: 3, bosses: ["rawrrawr"] }, // Thu
	{ time: "19:30", day: 4, bosses: ["rawrrawr"] }, // Fri
	{ time: "19:30", day: 5, bosses: ["rawrrawr"] }, // Sat
	{ time: "19:30", day: 6, bosses: ["rawrrawr"] }, // Sun

	// 20:00
	{ time: "20:00", day: 0, bosses: ["karanda", "uturi"] }, // Mon
	{ time: "20:00", day: 1, bosses: ["kzarka", "bulgasal"] }, // Tue
	{ time: "20:00", day: 2, bosses: ["kutum", "pigking"] }, // Wed
	{ time: "20:00", day: 3, bosses: ["karanda", "uturi"] }, // Thu
	{ time: "20:00", day: 4, bosses: ["kutum", "pigking"] }, // Fri
	{ time: "20:00", day: 6, bosses: ["kzarka", "sangoon"] }, // Sun

	// 23:15
	{ time: "23:15", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "23:15", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "23:15", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "23:15", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "23:15", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "23:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 23:30
	{ time: "23:30", day: 0, bosses: ["offin", "bulgasal"] }, // Mon
	{ time: "23:30", day: 1, bosses: ["karanda", "uturi"] }, // Tue
	{ time: "23:30", day: 2, bosses: ["kzarka", "bulgasal"] }, // Wed
	{ time: "23:30", day: 3, bosses: ["kutum", "pigking"] }, // Thu
	{ time: "23:30", day: 4, bosses: ["nouver", "sangoon"] }, // Fri
	{ time: "23:30", day: 6, bosses: ["nouver", "pigking"] }, // Sun
];

// MENA rows are UTC+3 wall clock (assumed zone, see header), copied from the official table.
// Rawr-Rawr is 17:00 Mon-Sat and 15:00 on Sunday, where Vell takes 17:00. No 20:00 row on
// Saturday or Sunday (Sunday has 20:15), no 01:00 row on Monday, and no 23:15 / 23:30 on Saturday.
export const MENA_SCHEDULE: BossSpawn[] = [
	// 00:15
	{ time: "00:15", day: 3, bosses: ["vell"] }, // Thu
	{ time: "00:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 01:00
	{ time: "01:00", day: 1, bosses: ["kutum", "sangoon"] }, // Tue
	{ time: "01:00", day: 2, bosses: ["offin", "pigking"] }, // Wed
	{ time: "01:00", day: 3, bosses: ["kzarka", "uturi"] }, // Thu
	{ time: "01:00", day: 4, bosses: ["nouver", "sangoon"] }, // Fri
	{ time: "01:00", day: 5, bosses: ["karanda", "bulgasal"] }, // Sat
	{ time: "01:00", day: 6, bosses: ["nouver", "uturi"] }, // Sun

	// 11:00
	{ time: "11:00", day: 0, bosses: ["nouver", "uturi"] }, // Mon
	{ time: "11:00", day: 1, bosses: ["kzarka", "pigking"] }, // Tue
	{ time: "11:00", day: 2, bosses: ["nouver", "bulgasal"] }, // Wed
	{ time: "11:00", day: 3, bosses: ["kutum", "sangoon"] }, // Thu
	{ time: "11:00", day: 4, bosses: ["kzarka", "bulgasal"] }, // Fri
	{ time: "11:00", day: 5, bosses: ["kutum", "pigking"] }, // Sat
	{ time: "11:00", day: 6, bosses: ["karanda", "sangoon"] }, // Sun

	// 14:00
	{ time: "14:00", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "14:00", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "14:00", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "14:00", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "14:00", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "14:00", day: 5, bosses: ["garmoth"] }, // Sat
	{ time: "14:00", day: 6, bosses: ["garmoth"] }, // Sun

	// 15:00
	{ time: "15:00", day: 6, bosses: ["rawrrawr"] }, // Sun

	// 16:00
	{ time: "16:00", day: 0, bosses: ["kutum", "pigking"] }, // Mon
	{ time: "16:00", day: 1, bosses: ["karanda", "bulgasal"] }, // Tue
	{ time: "16:00", day: 2, bosses: ["kzarka", "sangoon"] }, // Wed
	{ time: "16:00", day: 3, bosses: ["karanda", "uturi"] }, // Thu
	{ time: "16:00", day: 4, bosses: ["nouver", "uturi"] }, // Fri
	{ time: "16:00", day: 5, bosses: ["kzarka", "sangoon"] }, // Sat
	{ time: "16:00", day: 6, bosses: ["nouver", "pigking"] }, // Sun

	// 17:00
	{ time: "17:00", day: 0, bosses: ["rawrrawr"] }, // Mon
	{ time: "17:00", day: 1, bosses: ["rawrrawr"] }, // Tue
	{ time: "17:00", day: 2, bosses: ["rawrrawr"] }, // Wed
	{ time: "17:00", day: 3, bosses: ["rawrrawr"] }, // Thu
	{ time: "17:00", day: 4, bosses: ["rawrrawr"] }, // Fri
	{ time: "17:00", day: 5, bosses: ["rawrrawr"] }, // Sat
	{ time: "17:00", day: 6, bosses: ["vell"] }, // Sun

	// 19:00
	{ time: "19:00", day: 1, bosses: ["quint", "muraka"] }, // Tue
	{ time: "19:00", day: 5, bosses: ["quint", "muraka"] }, // Sat

	// 20:00
	{ time: "20:00", day: 0, bosses: ["karanda", "sangoon"] }, // Mon
	{ time: "20:00", day: 1, bosses: ["kzarka", "uturi"] }, // Tue
	{ time: "20:00", day: 2, bosses: ["karanda", "uturi"] }, // Wed
	{ time: "20:00", day: 3, bosses: ["nouver", "pigking"] }, // Thu
	{ time: "20:00", day: 4, bosses: ["kutum", "bulgasal"] }, // Fri

	// 20:15
	{ time: "20:15", day: 6, bosses: ["kutum", "bulgasal"] }, // Sun

	// 23:15
	{ time: "23:15", day: 0, bosses: ["garmoth"] }, // Mon
	{ time: "23:15", day: 1, bosses: ["garmoth"] }, // Tue
	{ time: "23:15", day: 2, bosses: ["garmoth"] }, // Wed
	{ time: "23:15", day: 3, bosses: ["garmoth"] }, // Thu
	{ time: "23:15", day: 4, bosses: ["garmoth"] }, // Fri
	{ time: "23:15", day: 6, bosses: ["garmoth"] }, // Sun

	// 23:30
	{ time: "23:30", day: 0, bosses: ["offin", "pigking"] }, // Mon
	{ time: "23:30", day: 1, bosses: ["nouver", "sangoon"] }, // Tue
	{ time: "23:30", day: 2, bosses: ["kutum", "bulgasal"] }, // Wed
	{ time: "23:30", day: 3, bosses: ["karanda", "bulgasal"] }, // Thu
	{ time: "23:30", day: 4, bosses: ["offin", "uturi"] }, // Fri
	{ time: "23:30", day: 6, bosses: ["kzarka", "pigking"] }, // Sun
];

export function getSchedule(region: Region): BossSpawn[] {
	if (region === "EU") return EU_SCHEDULE;
	if (region === "MENA") return MENA_SCHEDULE;
	if (region === "SEA") return SEA_SCHEDULE;
	if (region === "SA") return SA_SCHEDULE;
	return NA_SCHEDULE;
}
