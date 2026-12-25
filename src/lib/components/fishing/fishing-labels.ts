/**
 * Labels the Fishing tab composes from message keys and numbers. Group and method names are game
 * terms (Prize, Rare, High-Quality, General, Trash, Rod, Harpoon, Hotspot): message keys whose
 * Spanish values stay in English, so the owner can change them without touching code.
 */
import { m } from "$lib/paraglide/messages";
import { getCurrentLocale } from "$lib/i18n/locale.svelte";
import type { FishGroup, FishMethod } from "$lib/models/fishing";
import type { FishZoneRow } from "$lib/services/fishing-zones";

export function gradeLabel(g: FishGroup): string {
	switch (g) {
		case "prize":
			return m.fishing_grade_prize();
		case "rare":
			return m.fishing_grade_rare();
		case "hq":
			return m.fishing_grade_hq();
		case "general":
			return m.fishing_grade_general();
		case "trash":
			return m.fishing_grade_trash();
	}
}

export function methodLabel(x: FishMethod): string {
	switch (x) {
		case "rod":
			return m.fishing_method_rod();
		case "harpoon":
			return m.fishing_method_harpoon();
		case "hotspot":
			return m.fishing_method_hotspot();
	}
}

export function zonesText(n: number): string {
	return n === 1 ? m.fishing_zones_one() : m.fishing_zones_many({ count: n });
}

/** Up to two decimals, no trailing zeros: 70.5, 8.5, 100. */
export function fmtShare(n: number): string {
	return new Intl.NumberFormat(getCurrentLocale(), { maximumFractionDigits: 2 }).format(n);
}

/** The chance per cast: one decimal, "< 0.1" below that (and 0 stays 0). */
export function fmtPerCast(n: number): string {
	if (n > 0 && n < 0.1) return m.fishing_row_tiny();
	return new Intl.NumberFormat(getCurrentLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
}

/** One zone row of a fish: its group and shares, or that it is a sighting. */
export function zoneRowDetail(r: FishZoneRow): string {
	switch (r.kind) {
		case "rod": {
			const e = r.rod[0];
			return m.fishing_row_rod({ group: gradeLabel(e.group), group_pct: fmtShare(e.groupPct), pct: fmtShare(e.pct) });
		}
		case "harpoon":
			return m.fishing_row_harpoon({ pct: fmtShare(r.harpoon ?? 0) });
		case "zero": {
			const e = r.rod[0];
			return e ? m.fishing_row_zero({ group: gradeLabel(e.group) }) : "";
		}
		default:
			return m.fishing_row_seen();
	}
}

/** The chance per cast of a zone row; empty for harpoon catches and sightings. */
export function zoneRowChance(r: FishZoneRow): string {
	return r.kind === "rod" || r.kind === "zero" ? m.fishing_row_per_cast({ pct: fmtPerCast(r.perCast) }) : "";
}
