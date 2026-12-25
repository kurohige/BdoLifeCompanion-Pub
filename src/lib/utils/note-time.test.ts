import { afterEach, describe, it, expect, vi } from "vitest";
import { parseWhen, resolveReminderClock } from "./note-time";
import { parseCapture } from "./note-parser";
import { sectionOf, startOfLocalDay, dueChip, farDueText, isOverdue, reminderDay } from "./note-format";
import { m } from "$lib/paraglide/messages";
import type { Note } from "$lib/models/notes";

// Local-time construction keeps every expectation independent of the zone
// and the hour the suite runs at. 2026-12-13 10:00 local.
const NOW = new Date(2026, 11, 13, 10, 0, 0, 0).getTime();
const local = (d: number, h: number, min = 0) => new Date(2026, 11, d, h, min, 0, 0).getTime();
const MIN = 60_000;

describe("parseWhen: relative", () => {
	it.each([
		["in 20m", 20],
		["in 20 min", 20],
		["in 20 minutes", 20],
		["in 2h", 120],
		["in 2 hours", 120],
		["in 1h30m", 90],
		["in 1h 30m", 90],
		["in 1 day", 24 * 60],
		["IN 5M", 5],
		["en 20 minutos", 20],
		["en 1 hora y 30 minutos", 90],
		["en 20m", 20],
		["en 1h 30m", 90],
		["EN 1 DÍA", 24 * 60],
	])("%s", (text, minutes) => {
		expect(parseWhen(text, NOW)?.when).toBe(NOW + minutes * MIN);
	});

	it("rejects zero and more than a week", () => {
		expect(parseWhen("in 0m", NOW)).toBeNull();
		expect(parseWhen("in 8d", NOW)).toBeNull();
		expect(parseWhen("en 0 minutos", NOW)).toBeNull();
		expect(parseWhen("en 7 días y 1 minuto", NOW)).toBeNull();
	});
});

describe("parseWhen: clock", () => {
	it.each([
		["at 18:30", local(13, 18, 30)],
		["at 6pm", local(13, 18)],
		["at 6 pm", local(13, 18)],
		["at 6:45pm", local(13, 18, 45)],
		["at 11am", local(13, 11)],
		["at 12pm", local(13, 12)],
		["today 18:30", local(13, 18, 30)],
		["today at 6pm", local(13, 18)],
		["tomorrow 9:00", local(14, 9)],
		["tomorrow at 9am", local(14, 9)],
		["tomorrow 12am", local(14, 0)],
		["hoy a las 18:30", local(13, 18, 30)],
		["a las 9:00", local(14, 9)],
		["mañana a las 9:00", local(14, 9)],
		["mañana 9:00", local(14, 9)],
	])("%s", (text, expected) => {
		expect(parseWhen(text, NOW)?.when).toBe(expected);
	});

	it("a clock already past today means tomorrow", () => {
		expect(parseWhen("at 9:00", NOW)?.when).toBe(local(14, 9));
		expect(parseWhen("at 10:00", NOW)?.when).toBe(local(14, 10));
		expect(parseWhen("at 12am", NOW)?.when).toBe(local(14, 0));
	});

	it("rolls over the end of a month", () => {
		const lastDay = new Date(2026, 11, 31, 23, 0).getTime();
		expect(parseWhen("tomorrow 8:15", lastDay)?.when).toBe(new Date(2027, 0, 1, 8, 15).getTime());
		expect(parseWhen("at 7am", lastDay)?.when).toBe(new Date(2027, 0, 1, 7, 0).getTime());
	});

	it("rejects clocks that are not times", () => {
		expect(parseWhen("at 25:00", NOW)).toBeNull();
		expect(parseWhen("at 18:75", NOW)).toBeNull();
		expect(parseWhen("at 0pm", NOW)).toBeNull();
		expect(parseWhen("at 13pm", NOW)).toBeNull();
		expect(parseWhen("a las 25:00", NOW)).toBeNull();
		expect(parseWhen("mañana a las 18:75", NOW)).toBeNull();
	});
});

describe("parseWhen: every day, every week", () => {
	// 2026-12-13 is a Sunday.
	it.each([
		["every day at 18:30", local(13, 18, 30), "daily"],
		["daily 9am", local(14, 9), "daily"],
		["at 9:00 every day", local(14, 9), "daily"],
		["cada día a las 18:30", local(13, 18, 30), "daily"],
		["todos los dias a las 9:00", local(14, 9), "daily"],
		["every thursday at 10:00", local(17, 10), "weekly"],
		["Every Sunday 9:00", local(20, 9), "weekly"],
		["at 6pm every sunday", local(13, 18), "weekly"],
		["todos los jueves a las 10:00", local(17, 10), "weekly"],
		["cada miércoles 9:00", local(16, 9), "weekly"],
		["a las 9:00 todos los sábados", local(19, 9), "weekly"],
	])("%s", (phrase, when, repeat) => {
		expect(parseWhen(phrase, NOW)).toEqual({ when, repeat, rest: "", phrase });
		expect(parseWhen(`${phrase} check nodes`, NOW)).toEqual({ when, repeat, rest: "check nodes", phrase });
		expect(parseWhen(`check nodes ${phrase}`, NOW)).toEqual({ when, repeat, rest: "check nodes", phrase });
	});

	it("needs a clock, and a real one", () => {
		expect(parseWhen("every day feed the horse", NOW)).toBeNull();
		expect(parseWhen("every thursday", NOW)).toBeNull();
		expect(parseWhen("every day at 25:00", NOW)).toBeNull();
	});

	it("reaches the note from /remind; a normal time leaves repeat out", () => {
		expect(parseCapture("/remind every thursday at 10:00 weekly reset", "c", NOW)).toMatchObject({
			title: "weekly reset", when: local(17, 10), repeat: "weekly", fired: false,
		});
		expect(parseCapture("/remind daily quests at 18:30", "c", NOW)).toMatchObject({ title: "daily quests", when: local(13, 18, 30) });
		expect(parseCapture("/remind daily quests at 18:30", "c", NOW)).not.toHaveProperty("repeat");
	});
});

describe("parseWhen: where the phrase may sit", () => {
	it("at the start, stripped from the text", () => {
		expect(parseWhen("in 20m feed the horse", NOW)).toEqual({
			when: NOW + 20 * MIN,
			rest: "feed the horse",
			phrase: "in 20m",
		});
	});

	it("at the end, stripped from the text", () => {
		expect(parseWhen("Kzarka spawn at 18:30", NOW)).toEqual({
			when: local(13, 18, 30),
			rest: "Kzarka spawn",
			phrase: "at 18:30",
		});
	});

	it("never in the middle", () => {
		expect(parseWhen("meet at 6pm by the stable", NOW)).toBeNull();
		expect(parseWhen("revisar a las 18:30 en el establo", NOW)).toBeNull();
	});

	it("never a bare number or a word that only starts like a time", () => {
		expect(parseWhen("sell at 6 stacks", NOW)).toBeNull();
		expect(parseWhen("at 6", NOW)).toBeNull();
		expect(parseWhen("craft 6 amulets at 6amulet", NOW)).toBeNull();
		expect(parseWhen("tomorrow", NOW)).toBeNull();
		expect(parseWhen("tomorrow buy reagents", NOW)).toBeNull();
		expect(parseWhen("put it in 2 boxes", NOW)).toBeNull();
		expect(parseWhen("guardar en 2 cajas", NOW)).toBeNull();
		expect(parseWhen("revisar a las 9", NOW)).toBeNull();
	});

	it("strips a Spanish phrase at the end and preserves its spelling", () => {
		expect(parseWhen("revisar nodos MAÑANA a las 9:00", NOW)).toEqual({
			when: local(14, 9),
			rest: "revisar nodos",
			phrase: "MAÑANA a las 9:00",
		});
	});
});

describe("reminder dates", () => {
	const initialZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;

	it("reserves today and tomorrow for their own calendar days", () => {
		const later = parseCapture("/remind in 3d stable", "cat", NOW)?.when;
		expect(later).toBe(NOW + 3 * 24 * 60 * MIN);
		expect(reminderDay(later!, NOW)).toBe("date");
		expect(reminderDay(local(12, 18), NOW)).toBe("date");
		expect(reminderDay(local(13, 9), NOW)).toBe("today");
		expect(reminderDay(local(14, 23), NOW)).toBe("tomorrow");
	});

	afterEach(() => {
		// On Windows, deleting TZ leaves Node using the last assigned zone.
		vi.stubEnv("TZ", initialZone);
		vi.unstubAllEnvs();
	});

	it("keeps the requested clock tomorrow after today's spring-forward gap has passed", () => {
		vi.stubEnv("TZ", "America/New_York");
		const noonAfterGap = Date.UTC(2026, 2, 8, 16);
		const nextClock = Date.UTC(2026, 2, 9, 6, 30);
		expect(new Date(noonAfterGap).getHours()).toBe(12);
		expect(resolveReminderClock(2, 30, noonAfterGap)).toBe(nextClock);
		expect(parseWhen("at 02:30", noonAfterGap)?.when).toBe(nextClock);

		const noonBeforeGap = Date.UTC(2026, 2, 7, 17);
		const clockInGap = Date.UTC(2026, 2, 8, 7, 30);
		expect(parseWhen("tomorrow 02:30", noonBeforeGap)?.when).toBe(clockInGap);
		expect(reminderDay(clockInGap, noonBeforeGap)).toBe("tomorrow");
	});

	it("formats far and overdue chips in the latest zone and the requested locale", () => {
		const now = Date.UTC(2026, 11, 13, 14);
		const when = Date.UTC(2026, 11, 16, 5);
		const note = { when } as Note;
		for (const zone of ["America/New_York", "America/Los_Angeles"]) {
			vi.stubEnv("TZ", zone);
			const date = new Date(when);
			expect(date.getHours()).toBe(zone === "America/New_York" ? 0 : 21);
			for (const locale of ["en", "es"]) {
				const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
				const day = date.toLocaleDateString(locale, { weekday: "short" });
				expect(farDueText(when, now, locale)).toBe(m.scratchpad_due_on({ day, time }));
				expect(dueChip(note, when, locale)).toEqual({ text: m.scratchpad_was_due({ time }), overdue: true });
			}
		}
	});
});

describe("list sections (TODAY / EARLIER)", () => {
	const dayStart = startOfLocalDay(NOW);

	it("starts at local midnight", () => {
		expect(dayStart).toBe(local(13, 0));
	});

	it("pinned wins over any date", () => {
		expect(sectionOf(true, local(1, 9), dayStart)).toBe("pinned");
		expect(sectionOf(true, NOW, dayStart)).toBe("pinned");
	});

	it("today from local midnight on, earlier before it", () => {
		expect(sectionOf(false, local(13, 0), dayStart)).toBe("today");
		expect(sectionOf(false, NOW - MIN, dayStart)).toBe("today");
		expect(sectionOf(false, local(13, 0) - 1, dayStart)).toBe("earlier");
		expect(sectionOf(false, local(10, 18), dayStart)).toBe("earlier");
	});
});

describe("parseCapture with a time", () => {
	it("/remind sets when and strips the phrase from the title", () => {
		const n = parseCapture("/remind in 20m feed the horse", "cat", NOW);
		expect(n?.type).toBe("reminder");
		expect(n?.when).toBe(NOW + 20 * MIN);
		expect(n?.title).toBe("feed the horse");
		expect(n && "fired" in n ? n.fired : undefined).toBe(false);
	});

	it("/remind keeps the tag", () => {
		const n = parseCapture("/remind Kzarka at 6pm #boss", "cat", NOW);
		expect(n?.when).toBe(local(13, 18));
		expect(n?.title).toBe("Kzarka");
		expect(n?.tag).toBe("#boss");
	});

	it("captures Spanish reminder text or keeps the invalid time as text", () => {
		expect(parseCapture("/remind mañana a las 9:00 revisar nodos", "cat", NOW)).toMatchObject({
			title: "revisar nodos",
			when: local(14, 9),
		});
		expect(parseCapture("/remind a las 25:00", "cat", NOW)).toMatchObject({
			title: "a las 25:00",
			when: null,
		});
		expect(parseCapture("revisar nodos mañana a las 9:00", "cat", NOW)?.when).toBeUndefined();
	});

	it("/remind with only a time keeps the phrase as its title", () => {
		const n = parseCapture("/remind in 2h", "cat", NOW);
		expect(n?.when).toBe(NOW + 120 * MIN);
		expect(n?.title).toBe("in 2h");
	});

	it("/remind without a time still writes when: null (the section exists, unset)", () => {
		const n = parseCapture("/remind sell Caphras", "cat", NOW);
		expect(n?.type).toBe("reminder");
		expect(n?.when).toBeNull();
		expect(n?.title).toBe("sell Caphras");
	});

	it("a plain note never gains a time", () => {
		const n = parseCapture("guild war at 20:00", "cat", NOW);
		expect(n?.type).toBe("text");
		expect(n?.when).toBeUndefined();
		expect(n?.title).toBe("guild war at 20:00");
	});

	it("a todo never gains a time", () => {
		const n = parseCapture("/todo buy reagents in 2h", "cat", NOW);
		expect(n?.type).toBe("todo");
		expect(n?.when).toBeUndefined();
	});
});

describe("dueChip: far reminders show a clock time (owner, 2026-12-13)", () => {
	const note = (when: number) => ({ when }) as unknown as Note;

	it("keeps the countdown up to 6 hours", () => {
		expect(dueChip(note(NOW + 5 * 60 * MIN), NOW)?.text).toBe("in 5h 0m");
	});
	it("shows 'at HH:MM' later today", () => {
		expect(dueChip(note(local(13, 18, 30)), NOW)?.text).toBe("at 18:30");
	});
	it("shows 'tomorrow HH:MM' for the next day", () => {
		expect(dueChip(note(local(14, 9)), NOW)?.text).toBe("tomorrow 09:00");
	});
	it("shows the weekday further out", () => {
		expect(farDueText(local(16, 9), NOW, "en")).toBe("Wed 09:00");
	});
	it("still marks a past time overdue", () => {
		expect(dueChip(note(NOW - MIN), NOW)?.overdue).toBe(true);
	});
});

describe("isOverdue: the pad rows and the title bar dot", () => {
	it.each(["reminder", "text", "todo"])("a due time counts on a %s note", (type) => {
		const note = (when?: number | null) => ({ type, when }) as unknown as Note;
		expect(isOverdue(note(NOW), NOW)).toBe(true);
		expect(isOverdue(note(NOW + 1), NOW)).toBe(false);
		expect(isOverdue(note(null), NOW)).toBe(false);
		expect(isOverdue(note(), NOW)).toBe(false);
	});
});
