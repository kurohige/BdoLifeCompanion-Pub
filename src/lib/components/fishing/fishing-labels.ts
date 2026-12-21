/**
 * Labels the Fishing tab composes from message keys and numbers. Group and method names are game
 * terms (Prize, Rare, High-Quality, General, Trash, Rod, Harpoon, Hotspot): message keys whose
 * Spanish values stay in English, so the owner can change them without touching code.
 */
import { m } from "$lib/paraglide/messages";
import { getCurrentLocale } from "$lib/i18n/locale.svelte";
import type { FishGroup, FishMethod } from "$lib/models/fishing";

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
