import type { WeeklyTaskProgress } from "$lib/models/weekly-tasks";
import { getCurrentWeekStartIso } from "$lib/utils/reset";

/** True for a key written before the reset-day fix: a Monday date (new keys are Sundays). */
function isLegacyMondayKey(key: string): boolean {
	const d = new Date(`${key}T00:00:00Z`);
	return !isNaN(d.getTime()) && d.getUTCDay() === 1;
}

/**
 * Roll weekly progress over to the week containing `now`.
 *
 * - key equals the current week key: kept as is.
 * - legacy Monday key (saved before the fix, week ran Mon-Sun): the entry belongs to
 *   whichever real (Sunday-based) week the file was last saved in, read from
 *   `lastResetCheck`. Same week as now: kept and re-keyed. Otherwise reset.
 *   Without a usable `lastResetCheck`, a Monday key M is taken as week M-1 (right for
 *   every save from Monday to Saturday).
 * - a reset keeps `firstClearStages` (first-clear rewards are one-time, not weekly).
 * - any other key (older Sunday key, empty): reset.
 */
export function rollWeeklyProgress(
	tasks: WeeklyTaskProgress[],
	now: Date,
	lastResetCheck?: string,
): { tasks: WeeklyTaskProgress[]; changed: boolean } {
	const currentWeek = getCurrentWeekStartIso(now);
	let changed = false;

	const savedAt = lastResetCheck ? new Date(lastResetCheck) : null;
	const savedWeek = savedAt && !isNaN(savedAt.getTime()) ? getCurrentWeekStartIso(savedAt) : null;

	const out = tasks.map((t) => {
		if (t.weekStartIso === currentWeek) return t;
		changed = true;
		if (isLegacyMondayKey(t.weekStartIso)) {
			let belongsTo = savedWeek;
			if (!belongsTo) {
				const m = new Date(`${t.weekStartIso}T00:00:00Z`);
				m.setUTCDate(m.getUTCDate() - 1);
				belongsTo = m.toISOString().split("T")[0];
			}
			if (belongsTo === currentWeek) return { ...t, weekStartIso: currentWeek };
		}
		return {
			...t,
			highestStageCleared: 0,
			completedThisWeek: false,
			weekStartIso: currentWeek,
		};
	});
	return { tasks: out, changed };
}
