/**
 * Reads a time out of a `/remind` capture ("in 20m", "at 18:30", "tomorrow
 * 9am"), so the reminder gets a `when` and the list's due chip and the
 * titlebar dot work without opening the editor.
 *
 * Rules, deliberately narrow so ordinary words are never taken for a time:
 * - The phrase must sit at the START or the END of the text. "meet at 6pm
 *   by the stable" keeps its text and gets no time; the user sets it in the
 *   editor as before.
 * - A clock needs a colon or am/pm: "at 6" is not a time ("at 6 stacks").
 * - "tomorrow" needs a clock; it never guesses an hour.
 * - A clock already past today means the next one (tomorrow), never the past.
 * - "every day" and "every thursday" need a clock too; they set a repeat.
 * - English and Spanish time phrases share the same `/remind` command.
 *
 * Pure and clock-injected (`now`) so the tests do not depend on the hour they
 * run at. Everything is local time, like the chip that displays it.
 */

import type { NoteRepeat } from "$lib/models/notes";
import { nextWeekdayClock } from "./note-repeat";

const MINUTE = 60_000;

const UNIT_MS: Record<string, number> = {
	m: MINUTE,
	min: MINUTE,
	mins: MINUTE,
	minute: MINUTE,
	minutes: MINUTE,
	h: 60 * MINUTE,
	hr: 60 * MINUTE,
	hrs: 60 * MINUTE,
	hour: 60 * MINUTE,
	hours: 60 * MINUTE,
	d: 24 * 60 * MINUTE,
	day: 24 * 60 * MINUTE,
	days: 24 * 60 * MINUTE,
	minuto: MINUTE,
	minutos: MINUTE,
	hora: 60 * MINUTE,
	horas: 60 * MINUTE,
	día: 24 * 60 * MINUTE,
	días: 24 * 60 * MINUTE,
};

/** Longer spellings first, so "minutes" is not read as "m" + "inutes". */
const UNIT = "(?:minutes|minute|mins|min|m|hours|hour|hrs|hr|h|days|day|d)";
const SPANISH_UNIT = "(?:minutos|minuto|mins|min|m|horas|hora|h|días|día|d)";
const SPAN = `(?:\\d{1,4}\\s*${UNIT})`;
const SPANISH_SPAN = `(?:\\d{1,4}\\s*${SPANISH_UNIT})`;
/** "in 20m", "in 1h30m", "in 1h 30m", "in 2 hours". */
const RELATIVE = `in\\s+${SPAN}(?:\\s*${SPAN})*`;
/** "en 20 minutos", "en 1 hora y 30 minutos", "en 1h 30m". */
const SPANISH_RELATIVE = `en\\s+${SPANISH_SPAN}(?:(?:\\s+y\\s+|\\s*)${SPANISH_SPAN})*`;
/** "18:30", "6pm", "6:30 pm" — a colon or am/pm is required. */
const CLOCK = `(?:\\d{1,2}:\\d{2}(?:\\s*[ap]m)?|\\d{1,2}\\s*[ap]m)`;
/** "at 18:30", "today 18:30", "today at 6pm", "tomorrow 9:00", "tomorrow at 9am". */
const ABSOLUTE = `(?:(?:today|tomorrow)(?:\\s+at)?|at)\\s+${CLOCK}`;
const SPANISH_ABSOLUTE = `(?:(?:hoy|mañana)(?:\\s+a\\s+las?)?|a\\s+las?)\\s+${CLOCK}`;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SPANISH_WEEKDAYS = ["domingos?", "lunes", "martes", "mi[ée]rcoles", "jueves", "viernes", "s[áa]bados?"];
/** "every day", "daily", "every thursday" and "cada día", "todos los jueves". */
const EVERY = `(?:daily|every\\s+(?:day|${WEEKDAYS.join("|")}))`;
const SPANISH_EVERY = `(?:(?:cada|todos\\s+los)\\s+(?:d[íi]as?|${SPANISH_WEEKDAYS.join("|")}))`;
/** The clock may come after or before: "every day at 18:30", "at 18:30 every day". */
const RECURRING = `(?:${EVERY}(?:\\s+at)?\\s+${CLOCK}|at\\s+${CLOCK}\\s+${EVERY})`;
const SPANISH_RECURRING = `(?:${SPANISH_EVERY}(?:\\s+a\\s+las?)?\\s+${CLOCK}|a\\s+las?\\s+${CLOCK}\\s+${SPANISH_EVERY})`;
const PHRASE = `(?:${RECURRING}|${SPANISH_RECURRING}|${RELATIVE}|${SPANISH_RELATIVE}|${ABSOLUTE}|${SPANISH_ABSOLUTE})`;

const AT_START = new RegExp(`^(${PHRASE})(?:\\s+|$)`, "i");
const AT_END = new RegExp(`(?:^|\\s+)(${PHRASE})$`, "i");

/** Cap on a relative span: a week. Anything longer is almost certainly a typo. */
const MAX_RELATIVE_MS = 7 * 24 * 60 * MINUTE;

export interface ParsedWhen {
	/** Unix ms, local time. */
	when: number;
	/** The text with the time phrase removed (may be empty). */
	rest: string;
	/** Set for "every day ..." and "every thursday ...". */
	repeat?: NoteRepeat;
	/** The phrase as typed, for a title when nothing else is left. */
	phrase: string;
}

function relativeMs(phrase: string): number | null {
	let total = 0;
	const unit = /^en\s/i.test(phrase) ? SPANISH_UNIT : UNIT;
	for (const m of phrase.matchAll(new RegExp(`(\\d{1,4})\\s*(${unit})`, "gi"))) {
		total += Number(m[1]) * UNIT_MS[m[2].toLowerCase()];
	}
	if (total <= 0 || total > MAX_RELATIVE_MS) return null;
	return total;
}

/** Hours and minutes of a clock, or null when the clock is not a real time. */
function clockOf(text: string): { h: number; min: number } | null {
	const m = text.match(/(\d{1,2})(?::(\d{2}))?\s*([ap]m)?$/i);
	if (!m) return null;
	let h = Number(m[1]);
	const min = m[2] ? Number(m[2]) : 0;
	const ampm = m[3]?.toLowerCase();
	if (min > 59) return null;
	if (ampm) {
		if (h < 1 || h > 12) return null;
		if (ampm === "am") h = h === 12 ? 0 : h;
		else h = h === 12 ? 12 : h + 12;
	} else if (h > 23) {
		return null;
	}
	return { h, min };
}

function absoluteMs(phrase: string, now: number): number | null {
	const clock = clockOf(phrase);
	if (!clock) return null;
	return resolveReminderClock(clock.h, clock.min, now, /^(?:tomorrow|mañana)\s/i.test(phrase));
}

const EVERY_IN = new RegExp(`(?:${EVERY}|${SPANISH_EVERY})`, "i");
const CLOCK_IN = new RegExp(CLOCK, "i");

/** The first occurrence of "every day at 18:30"; null when the phrase does not repeat or its clock is no time. */
function recurring(phrase: string, now: number): { when: number | null; repeat: NoteRepeat } | null {
	const every = phrase.match(EVERY_IN)?.[0];
	if (!every) return null;
	const clock = clockOf(phrase.match(CLOCK_IN)?.[0] ?? "");
	const day = every.split(/\s+/).at(-1)!;
	const weekday = [WEEKDAYS, SPANISH_WEEKDAYS]
		.map((names) => names.findIndex((name) => new RegExp(`^${name}$`, "i").test(day)))
		.find((i) => i >= 0);
	if (weekday === undefined) return { when: clock && resolveReminderClock(clock.h, clock.min, now), repeat: "daily" };
	return { when: clock && nextWeekdayClock(weekday, clock.h, clock.min, now), repeat: "weekly" };
}

/** Resolve a local clock to its next occurrence, or explicitly to tomorrow. */
export function resolveReminderClock(hour: number, minute: number, now: number, tomorrow = false): number {
	const at = new Date(now);
	if (!tomorrow) {
		const today = new Date(now).setHours(hour, minute, 0, 0);
		if (today > now) return today;
	}
	// Advance the original date before applying the clock. Today's DST gap
	// may have moved the trial time forward, which must not carry into tomorrow.
	at.setDate(at.getDate() + 1);
	return at.setHours(hour, minute, 0, 0);
}

/**
 * Find a time phrase at the start or the end of `text`. Returns null when
 * there is none, or when the phrase does not make a real time (25:00, 0pm,
 * "in 0m", more than a week ahead).
 */
export function parseWhen(text: string, now: number = Date.now()): ParsedWhen | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	for (const re of [AT_START, AT_END]) {
		const m = trimmed.match(re);
		if (!m) continue;
		const phrase = m[1];
		const every = recurring(phrase, now);
		const when = every ? every.when : /^(?:in|en)\s/i.test(phrase) ? (() => {
			const ms = relativeMs(phrase);
			return ms == null ? null : now + ms;
		})() : absoluteMs(phrase, now);
		if (when == null) continue;
		const rest = (re === AT_START ? trimmed.slice(m[0].length) : trimmed.slice(0, m.index)).trim();
		return { when, rest, phrase: phrase.trim(), ...(every && { repeat: every.repeat }) };
	}
	return null;
}
