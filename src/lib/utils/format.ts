/**
 * Shared formatting utilities for dates, durations, and rates.
 */

import { getCurrentLocale } from "$lib/i18n/locale.svelte";

/**
 * Format an ISO date string for display, in the active app locale.
 * Falls back to the raw string if parsing fails.
 */
export function formatDate(isoString: string): string {
	try {
		const date = new Date(isoString);
		const locale = getCurrentLocale();
		return date.toLocaleDateString(locale) + " " + date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
	} catch {
		return isoString;
	}
}

/**
 * Format a number in the active app locale. Spanish formats with `.` thousands
 * separator and `,` decimal; English uses the inverse. All silver displays
 * route through this so the formatting stays consistent with the UI language.
 */
export function formatNumber(n: number): string {
	return n.toLocaleString(getCurrentLocale());
}

/**
 * Format a duration in seconds as "Xh Xm Xs" or "Xm Xs".
 */
export function formatDuration(seconds: number): string {
	const hrs = Math.floor(seconds / 3600);
	const mins = Math.floor((seconds % 3600) / 60);
	const secs = seconds % 60;
	if (hrs > 0) {
		return `${hrs}h ${mins}m ${secs}s`;
	}
	return `${mins}m ${secs}s`;
}

/** Whole hours and minutes for totals: "4h 05m", "48m", "<1m" for a few seconds. */
export function formatHoursMinutes(seconds: number): string {
	const minutes = Math.floor(seconds / 60);
	if (minutes < 1) return seconds > 0 ? "<1m" : "0m";
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
}

/**
 * Format elapsed milliseconds as "Xm ago" / "Xh Ym ago" / "Xd Yh ago" (>24h).
 * Used for "last spawn ago" indicators.
 */
export function formatElapsed(ms: number): string {
	if (ms <= 0) return "just now";
	const totalMinutes = Math.floor(ms / 60000);
	if (totalMinutes < 1) return "just now";
	if (totalMinutes < 60) return `${totalMinutes}m ago`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours < 24) return `${hours}h ${minutes}m ago`;
	const days = Math.floor(hours / 24);
	const remHours = hours % 24;
	return `${days}d ${remHours}h ago`;
}

/**
 * Format a yield rate as a percentage string (e.g., "125.0%").
 * Returns "0%" if crafted is zero.
 */
/**
 * A saved date for a list: "Apr 15" / "15 abr" this year, "Apr 15, 2025" / "15 abr 2025" in any
 * other year. The rule is per date (a list mixes both); the chart's is per axis (`chartDateLabel`).
 * The locale and "now" are passed in so it can be tested.
 */
export function formatListDate(when: number | string | Date, locale: string, now: Date): string {
	const d = new Date(when);
	if (Number.isNaN(d.getTime())) return String(when);
	const sameYear = d.getFullYear() === now.getFullYear();
	return d.toLocaleDateString(locale, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** Format an ISO timestamp as short date, e.g. "Apr 15" / "15 abr"; with the year when it is not this year. */
export function formatDateShort(isoString: string): string {
	return formatListDate(isoString, getCurrentLocale(), new Date());
}

export function formatYieldRate(crafted: number, yielded: number): string {
	if (crafted === 0) return "0%";
	const rate = (yielded / crafted) * 100;
	return rate.toFixed(1) + "%";
}
