/**
 * Repeating reminders (docs/RECURRING_REMINDERS_DESIGN.md): which occurrence of a
 * daily or weekly reminder came last and which comes next.
 *
 * Steps are calendar days in local time, never 24 h blocks, so 09:00 stays 09:00
 * across a clock change. Pure and clock-injected.
 */

import type { Note, NoteRepeat } from "$lib/models/notes";

const DAY_MS = 86_400_000;
const STEP_DAYS: Record<NoteRepeat, number> = { daily: 1, weekly: 7 };

/** How long a repeating reminder stays "Was due ..." after it rang, before it moves on. */
export const REPEAT_STAYS_DUE_MS = 3_600_000;

/** The note's repeat, or null when it has none (or a value this version does not know). */
export function repeatOf(note: Pick<Note, "repeat">): NoteRepeat | null {
	return note.repeat === "daily" || note.repeat === "weekly" ? note.repeat : null;
}

function addDays(ms: number, days: number): number {
	const d = new Date(ms);
	return d.setDate(d.getDate() + days);
}

/** The latest occurrence at or before `now` (null when `when` is still ahead) and the first one after it. */
export function occurrencesAround(when: number, repeat: NoteRepeat, now: number): { last: number | null; next: number } {
	if (when > now) return { last: null, next: when };
	const step = STEP_DAYS[repeat];
	// One short of the estimate: a clock change can make a calendar day 23 h or 25 h long.
	let k = Math.max(0, Math.floor((now - when) / (step * DAY_MS)) - 1);
	while (addDays(when, (k + 1) * step) <= now) k++;
	return { last: addDays(when, k * step), next: addDays(when, (k + 1) * step) };
}

/** Is `to` a later occurrence of the reminder that was at `from`? */
export function isLaterOccurrence(from: number, to: number, repeat: NoteRepeat): boolean {
	if (to <= from) return false;
	const step = STEP_DAYS[repeat];
	return addDays(from, Math.round((to - from) / (step * DAY_MS)) * step) === to;
}

/** The next time it is `hour:minute` on `weekday` (0 = Sunday), strictly after `now`. */
export function nextWeekdayClock(weekday: number, hour: number, minute: number, now: number): number {
	const ahead = (weekday - new Date(now).getDay() + 7) % 7;
	const at = (days: number) => new Date(addDays(now, days)).setHours(hour, minute, 0, 0);
	const first = at(ahead);
	return first > now ? first : at(ahead + 7);
}

export type RepeatStep =
	/** It rings now, for the occurrence `when`. */
	| { kind: "ring"; when: number }
	/** It rang long enough ago: the next occurrence takes its place. */
	| { kind: "move"; when: number };

/** What a repeating reminder does at `now`; null = nothing. Missed occurrences ring once, for the latest. */
export function repeatStep(when: number, fired: boolean, repeat: NoteRepeat, now: number): RepeatStep | null {
	const { last, next } = occurrencesAround(when, repeat, now);
	if (last === null) return null;
	if (!fired || last > when) return { kind: "ring", when: last };
	return now - when >= REPEAT_STAYS_DUE_MS ? { kind: "move", when: next } : null;
}
