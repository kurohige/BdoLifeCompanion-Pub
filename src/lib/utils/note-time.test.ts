import { describe, it, expect } from "vitest";
import { parseWhen } from "./note-time";
import { parseCapture } from "./note-parser";
import { sectionOf, startOfLocalDay, dueChip, farDueText, isOverdue } from "./note-format";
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
	])("%s", (text, minutes) => {
		expect(parseWhen(text, NOW)?.when).toBe(NOW + minutes * MIN);
	});

	it("rejects zero and more than a week", () => {
		expect(parseWhen("in 0m", NOW)).toBeNull();
		expect(parseWhen("in 8d", NOW)).toBeNull();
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
	});

	it("never a bare number or a word that only starts like a time", () => {
		expect(parseWhen("sell at 6 stacks", NOW)).toBeNull();
		expect(parseWhen("at 6", NOW)).toBeNull();
		expect(parseWhen("craft 6 amulets at 6amulet", NOW)).toBeNull();
		expect(parseWhen("tomorrow", NOW)).toBeNull();
		expect(parseWhen("tomorrow buy reagents", NOW)).toBeNull();
		expect(parseWhen("put it in 2 boxes", NOW)).toBeNull();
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
