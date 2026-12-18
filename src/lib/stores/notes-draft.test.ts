/**
 * The text typed in the "Write a note..." box and not entered yet. The docked
 * pad (main window) and the detached pad are one box for the user.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";
import { NotesWorld, note, run, type TestWindow } from "./notes-test-windows";

vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 });

const SETTLE = 2000;
let world: NotesWorld;
let main: TestWindow;

const draft = (w: TestWindow) => get(w.store.notesDraftStore);
const type = (w: TestWindow, text: string) => w.store.setNotesDraft(text);
/** A key every 100 ms, like a person. */
async function typeSlowly(w: TestWindow, text: string) {
	for (const ch of text) {
		type(w, draft(w) + ch);
		await run(100);
	}
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	world = new NotesWorld([note("a")]);
	main = await world.open("main");
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("text in the box that was not entered", () => {
	it("is in the box again after a restart, and is no note", async () => {
		type(main, "buy flour");
		await run(SETTLE);
		const restarted = await world.open("main");
		expect(draft(restarted)).toBe("buy flour");
		expect(restarted.notes().map((n) => n.id)).toEqual(["a"]);
	});

	it.each(["/remind 19:30 Kzarka ", "/todo a, b\n  second line\n", "  #tag  ¡ñ! 🐟 \"x\" \\n "])(
		"comes back exactly as typed: %j",
		async (text) => {
			type(main, text);
			await run(SETTLE);
			expect(draft(await world.open("main"))).toBe(text);
		},
	);

	it("is written once the user pauses, not on every key", async () => {
		await typeSlowly(main, "buy twenty flour for beer");
		expect(world.saves).toEqual([]);
		await run(SETTLE);
		expect(world.saves).toEqual(["main"]);
		expect(world.disk!.draft).toBe("buy twenty flour for beer");
	});

	it("is written by the flush of quitting, closing and a Windows shutdown", async () => {
		type(main, "last words");
		const flushed = main.pending.flushPendingSaves();
		await run(50);
		expect(await flushed).toEqual([]);
		expect(world.disk!.draft).toBe("last words");
	});

	it("goes when the note is entered, in the same write as the note", async () => {
		type(main, "buy flour");
		await run(SETTLE);
		main.store.addNote(note("new", { title: "buy flour" }));
		type(main, "");
		await run(SETTLE);
		expect(world.saves).toHaveLength(2);
		expect(world.saved("new")).toBeDefined();
		expect("draft" in world.disk!).toBe(false);
		expect(draft(await world.open("main"))).toBe("");
	});

	it("goes when the box is emptied", async () => {
		type(main, "buy flour");
		await run(SETTLE);
		type(main, "");
		await run(SETTLE);
		expect(draft(await world.open("main"))).toBe("");
	});

	it("typed and emptied before the pause writes nothing", async () => {
		type(main, "x");
		type(main, "");
		await run(SETTLE);
		expect(world.saves).toEqual([]);
		expect(main.pending.pendingSaveKeys()).toEqual([]);
	});

	it("a file from before this has an empty box", async () => {
		expect("draft" in world.disk!).toBe(false);
		expect(draft(main)).toBe("");
	});
});

describe("the docked pad and the detached pad are one box", () => {
	it("detach: the text is in the new window, also when it was typed just before", async () => {
		type(main, "buy flour");
		void main.store.flushNotes(); // what openScratchpadWindow does
		expect(draft(await world.open("scratchpad"))).toBe("buy flour");
	});

	it("detach without that write: the text follows with the next save", async () => {
		world.delay.save = () => 500;
		type(main, "buy flour");
		void main.store.flushNotes();
		const pad = await world.open("scratchpad");
		expect(draft(pad)).toBe("");
		await run(SETTLE);
		expect(draft(pad)).toBe("buy flour");
	});

	it("dock: what was typed in the window is in the docked pad", async () => {
		type(main, "buy");
		await run(SETTLE);
		const pad = await world.open("scratchpad");
		type(pad, "buy flour");
		const closing = pad.store.flushNotes();
		await run(50);
		await closing;
		expect(draft(main)).toBe("buy flour");
	});

	it("entering or emptying in one clears the other", async () => {
		const pad = await world.open("scratchpad");
		type(main, "buy flour");
		await run(SETTLE);
		pad.store.addNote(note("new"));
		type(pad, "");
		await run(SETTLE);
		expect(draft(main)).toBe("");
		expect("draft" in world.disk!).toBe(false);
	});

	it("both typed in at once: every window ends on the text saved last, and it is the one on disk", async () => {
		const pad = await world.open("scratchpad");
		type(main, "start");
		await run(SETTLE);
		type(main, "start main");
		await run(100);
		type(pad, "start pad");
		await run(SETTLE);
		expect([draft(main), draft(pad), world.disk!.draft]).toEqual(["start pad", "start pad", "start pad"]);
		expect(main.pending.pendingSaveKeys()).toEqual([]);
	});

	it("another window's save does not touch the text being typed", async () => {
		const editor = await world.open("note-editor");
		await typeSlowly(main, "buy");
		editor.store.updateNote("a", { body: "typed" });
		const flushed = editor.store.flushNotes();
		await typeSlowly(main, " flour");
		await flushed;
		expect(draft(main)).toBe("buy flour");
		await run(SETTLE);
		expect(world.disk!.draft).toBe("buy flour");
		expect(world.saved("a")!.body).toBe("typed");
		// And the editor's next save keeps it.
		editor.store.updateNote("a", { body: "more" });
		await run(SETTLE);
		expect(world.disk!.draft).toBe("buy flour");
	});
});

describe("a notes file that cannot be read at the start", () => {
	it("keeps the old text and the text typed meanwhile", async () => {
		type(main, "buy flour");
		await run(SETTLE);
		world.failLoads = 1;
		const restarted = await world.open("main");
		expect(draft(restarted)).toBe("");
		type(restarted, "sell beer");
		await run(SETTLE);
		expect(draft(restarted)).toBe("buy flour\nsell beer");
		expect(world.disk!.draft).toBe("buy flour\nsell beer");
		expect(world.saved("a")).toBeDefined();
	});
});

describe("a save that fails", () => {
	it("is tried again, and does not count as a note that is not saved", async () => {
		const edits = get(main.store.noteEditsStore);
		world.failSaves = 1;
		type(main, "buy flour");
		await run(SETTLE);
		expect(main.store.hasUnsavedNoteEdits()).toBe(false);
		expect(get(main.store.noteEditsStore)).toBe(edits);
		expect(draft(main)).toBe("buy flour");
		expect(main.pending.pendingSaveKeys()).toEqual(["notes"]);
		const flushed = main.pending.flushPendingSaves();
		await run(50);
		expect(await flushed).toEqual([]);
		expect(world.disk!.draft).toBe("buy flour");
	});

	it("a note that is not saved still counts, with text in the box too", async () => {
		world.failSaves = 1;
		type(main, "buy flour");
		main.store.updateNote("a", { body: "typed" });
		await run(SETTLE);
		expect(main.store.hasUnsavedNoteEdits()).toBe(true);
	});
});
