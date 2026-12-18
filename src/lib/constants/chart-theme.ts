/**
 * Chart.js Parchment theme configuration.
 * Activity colors, gradient factories, and global chart styling.
 * Series palette: teal is the accent, orange is the second series (spec 3b);
 * the third series is the tier blue (amber stays the warning token).
 */

import { Chart } from "chart.js";
import { m } from "$lib/paraglide/messages";
import type { ActivityType } from "$lib/stores/dashboard";
import { getCurrentLocale } from "$lib/i18n/locale.svelte";
import { formatNumber } from "$lib/utils/format";
import { chartDateLabel } from "$lib/services/dashboard-data";

// Charts draw on canvas, which ignores CSS: set the app font once here.
Chart.defaults.font.family = "'IBM Plex Sans', system-ui, sans-serif";
Chart.defaults.font.weight = 500;

export const ACTIVITY_COLORS: Record<ActivityType, string> = {
	grinding: "#16706a",
	hunting: "#d9722b", // readability 1: 3.3:1 on white (was #ef8f4b, 2.4:1)
	bartering: "#7d5ba6", // the purple of the tier scales; drawn dotted (ACTIVITY_DASH)
	crafting: "#6a9ad6", // lighter than the teal so the two lines differ in luminance; drawn dashed (ACTIVITY_DASH)
};

// Getters, so each read resolves in the current language.
export const ACTIVITY_LABELS: Record<ActivityType, string> = {
	get grinding() { return m.dashboard_tab_grinding(); },
	get hunting() { return m.dashboard_tab_hunting(); },
	get bartering() { return m.dashboard_tab_bartering(); },
	get crafting() { return m.dashboard_tab_crafting(); },
};

// Same names for use inside a sentence: Spanish wants them in lower case there.
export const ACTIVITY_LABELS_INLINE: Record<ActivityType, string> = {
	get grinding() { return m.dashboard_activity_grinding_inline(); },
	get hunting() { return m.dashboard_activity_hunting_inline(); },
	get bartering() { return m.dashboard_activity_bartering_inline(); },
	get crafting() { return m.dashboard_activity_crafting_inline(); },
};

export const GRADE_COLORS: Record<string, string> = {
	legendary: "#a8842e",
	epic: "#7d5ba6",
	rare: "#2f6fa8",
	uncommon: "#3f8560",
	common: "#8d8292",
};

/** Ticks and legends: 11.5 px at 500, readable beside the 500-700 UI text. */
export const CHART_FONT = { size: 11.5, weight: 500 } as const;

/** Line pattern per series, so colour is not the only cue. */
export const ACTIVITY_DASH: Record<ActivityType, number[]> = {
	grinding: [],
	hunting: [],
	bartering: [2, 4],
	crafting: [7, 4],
};

export const CHART_COLORS = {
	gridLines: "rgba(32, 33, 31, 0.07)",
	tickLabels: "#5f5b53",
	tooltipBg: "#ffffff",
	tooltipBorder: "#e9e4da",
	tooltipText: "#20211f",
};

export function createGradient(
	ctx: CanvasRenderingContext2D,
	color: string,
	height: number,
): CanvasGradient {
	const gradient = ctx.createLinearGradient(0, 0, 0, height);
	gradient.addColorStop(0, color + "4D"); // 30% opacity
	gradient.addColorStop(1, color + "00"); // Transparent
	return gradient;
}

/**
 * Format silver values for chart labels (e.g., 1,200,000 -> "1.2M", 100,000,000 -> "100M").
 * A trailing ".0" is dropped so round numbers read as "100M", not "100.0M".
 * Separators and the decimal mark follow the app's language: "100,000B" and "1.2M" in
 * English, "100.000B" and "1,2M" in Spanish.
 */
export function formatSilverShort(value: number): string {
	if (value < 0) return "-" + formatSilverShort(-value);
	const short = (n: number) => formatNumber(Number(n.toFixed(1)));
	if (value >= 1_000_000_000) return short(value / 1_000_000_000) + "B";
	if (value >= 1_000_000) return short(value / 1_000_000) + "M";
	if (value >= 1_000) return (value / 1_000).toFixed(0) + "K";
	return String(Math.round(value));
}

/** "2026-03-05" -> "Mar 5" (or "5 mar" in Spanish); `withYear` adds the year. Falls back to the input when it is not a date. */
export function formatChartDate(iso: string, withYear = false): string {
	return chartDateLabel(iso, getCurrentLocale(), withYear);
}

/** "2026-03-05" -> "Thu" (or "jue" in Spanish), for a week of days. */
export function formatChartWeekday(day: string): string {
	const [y, mo, d] = day.split("-").map(Number);
	return new Date(y, mo - 1, d).toLocaleDateString(getCurrentLocale(), { weekday: "short" });
}

/** X-axis ticks for the date-labelled line charts: short dates, never tilted. */
export function dateTicks(withYear = false) {
	return {
		color: CHART_COLORS.tickLabels,
		font: CHART_FONT,
		maxRotation: 0,
		autoSkipPadding: 12,
		callback(this: { getLabelForValue(v: number): string }, value: number | string) {
			return formatChartDate(this.getLabelForValue(Number(value)), withYear);
		},
	};
}
