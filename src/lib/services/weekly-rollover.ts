import type { WeeklyTaskProgress } from "$lib/models/weekly-tasks";
import { getCurrentWeekStartIso } from "$lib/utils/reset";

const DAY_MS = 86_400_000;

/**
 * Roll weekly progress over to the week containing `now`.
 *
 * - key equals the current week key: kept as is.
 * - legacy Monday key (saved before the fix, week ran Mon-Sun): the entry belongs to
 *   the real (Sunday-based) week the file was last saved in if that save falls
 *   within the entry's old week. Same week as now: kept and re-keyed. Otherwise
 *   reset. Without a save time in that interval, Monday key M is taken as week
 *   M-1 (right for every save from Monday to Saturday).
 * - a reset keeps `firstClearStages` (first-clear rewards are one-time, not weekly).
 * - any other key (older Sunday key, empty): reset.
 */
export function rollWeeklyProgress(
	tasks: WeeklyTaskProgress[],
	now: Date,
	lastResetCheck?: string,
): { tasks: WeeklyTaskProgress[]; changed: boolean } {
	const currentWeek = getCurrentWeekStartIso(now);
	// Keep the same array when all entries already belong to this week.
	if (tasks.every((t) => t.weekStartIso === currentWeek)) return { tasks, changed: false };

	const savedAt = lastResetCheck ? Date.parse(lastResetCheck) : NaN;

	const out = tasks.map((t) => {
		if (t.weekStartIso === currentWeek) return t;
		const keyDate = new Date(`${t.weekStartIso}T00:00:00Z`);
		if (keyDate.getUTCDay() === 1) {
			const monday = keyDate.getTime();
			// A save on the last day of the old week belongs to the new Sunday week.
			const sunday = monday + 6 * DAY_MS;
			const belongsTo = getCurrentWeekStartIso(
				savedAt >= sunday && savedAt < sunday + DAY_MS ? new Date(sunday) : keyDate,
			);
			if (belongsTo === currentWeek) return { ...t, weekStartIso: currentWeek };
		}
		return {
			...t,
			highestStageCleared: 0,
			completedThisWeek: false,
			weekStartIso: currentWeek,
		};
	});
	return { tasks: out, changed: true };
}
