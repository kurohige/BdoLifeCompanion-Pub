/**
 * Next daily reset — 00:00 UTC. "Server time" throughout this app is UTC (see
 * `fmtServer` in utils/time.ts and the weekly reset below); this is the same
 * clock, not a second one.
 */
export function getNextDailyReset(now: Date): Date {
	const t = new Date(now);
	t.setUTCHours(0, 0, 0, 0);
	if (t <= now) t.setUTCDate(t.getUTCDate() + 1);
	return t;
}

/**
 * Key of the weekly-reset week containing `now`: the ISO date (YYYY-MM-DD) of the
 * Sunday 00:00 UTC that started it. The one definition of the week boundary:
 * the countdown (`getNextWeeklyReset`) and the progress week key both derive from it.
 */
export function getCurrentWeekStartIso(now: Date = new Date()): string {
	const t = new Date(now);
	t.setUTCHours(0, 0, 0, 0);
	t.setUTCDate(t.getUTCDate() - t.getUTCDay()); // back to Sunday (0)
	return t.toISOString().split("T")[0];
}

/** Next Sunday 00:00 UTC strictly after the given date (start of this week + 7 days) */
export function getNextWeeklyReset(now: Date): Date {
	const t = new Date(`${getCurrentWeekStartIso(now)}T00:00:00Z`);
	t.setUTCDate(t.getUTCDate() + 7);
	return t;
}

/**
 * Long countdown for a reset: "3d 14h" at a day or more, "14h 13m", "13m".
 * No ticking seconds. Shared by the Weekly screen and the Medium widget.
 */
export function formatResetCountdown(ms: number): string {
	const totalMinutes = Math.max(0, Math.floor(ms / 60000));
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${minutes}m`;
	return `${minutes}m`;
}
