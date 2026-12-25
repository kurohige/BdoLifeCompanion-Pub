import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NotesWorld, cat, note, run, type TestWindow } from "./notes-test-windows";

// Rows 1 to 8: docs/superpowers/specs/2026-12-15-notes-merge-design.md,
// "What loses an edit today". Leaving a field writes it to the store at once
// (time 0); the click that caused it lands about 90 ms later.

// Every window loads its own copy of the store. On a busy computer the first
// load can pass the default limits (10 s a hook, 5 s a test).
vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 });

const START = 1_000_000;
const CLICK = 90;
const SETTLE = 2000;

let world: NotesWorld;
let main: TestWindow;
let pad: TestWindow;
let editor: TestWindow;

function expectSameEverywhere() {
	const want = [...world.disk!.notes].sort((a, b) => a.id.localeCompare(b.id));
	for (const w of [main, pad, editor]) {
		expect(JSON.parse(JSON.stringify(w.notes())).sort((a: any, b: any) => a.id.localeCompare(b.id)), w.label).toEqual(want);
		expect(w.categories(), w.label).toEqual(world.disk!.categories);
		expect(w.pending.pendingSaveKeys(), w.label).toEqual([]);
	}
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.setSystemTime(START);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	world = new NotesWorld([
		note("a", { items: [{ t: "x", d: false }] }),
		note("b", { items: [{ t: "y", d: false }] }),
		note("r", { when: START + 20_000, fired: false }),
	]);
	main = await world.open("main");
	pad = await world.open("scratchpad");
	editor = await world.open("note-editor");
});

afterEach(() => {
	main.store.stopReminderTick();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("two windows change notes less than 0.3 s apart", () => {
	it("row 1: type in the editor, then tick, pin or delete in the pad", async () => {
		editor.store.updateNote("a", { body: "typed" });
		await run(CLICK);
		pad.store.toggleTodoItem("b", 0);
		pad.store.togglePinNote("a");
		pad.store.deleteNote("r");
		await run(SETTLE);
		expect(world.saved("a")).toMatchObject({ body: "typed", pinned: true });
		expect(world.saved("b")!.items![0].d).toBe(true);
		expect(world.saved("r")).toBeUndefined();
		expectSameEverywhere();
	});

	it("row 1, same note: edit a checklist row in the editor, tick another in the pad", async () => {
		editor.store.insertTodoItem("a", -1);
		editor.store.setTodoItemText("a", 0, "new");
		await run(CLICK);
		pad.store.toggleTodoItem("a", 0);
		await run(SETTLE);
		expect(world.saved("a")!.items).toEqual([{ t: "new", d: false }, { t: "x", d: true }]);
		expectSameEverywhere();
	});

	it("row 2: rename a category in Settings, then tick in the pad", async () => {
		main.store.renameCategory("c", "New");
		await run(CLICK);
		pad.store.toggleTodoItem("b", 0);
		await run(SETTLE);
		expect(world.disk!.categories[0].name).toBe("New");
		expect(world.saved("b")!.items![0].d).toBe(true);
		expectSameEverywhere();
	});

	it("row 3: rename a category in Settings, then '+ New note' in the pad", async () => {
		main.store.renameCategory("c", "New");
		await run(CLICK);
		pad.store.addNote(note("new"));
		void pad.store.flushNotes(); // openNoteEditor writes it at once
		await run(SETTLE);
		expect(world.disk!.categories[0].name).toBe("New");
		expect(world.saved("new")).toBeDefined();
		expectSameEverywhere();
	});

	it("row 4: pause after typing in the editor, then '+ New note' in the pad", async () => {
		editor.store.updateNote("a", { body: "typed" }); // the 400 ms draft lands
		await run(100);
		pad.store.addNote(note("new"));
		void pad.store.flushNotes();
		await run(SETTLE);
		expect(world.saved("a")!.body).toBe("typed");
		expect(world.saved("new")).toBeDefined();
		expectSameEverywhere();
	});

	it("row 5: a reminder rings while a checklist item is being typed", async () => {
		main.store.startReminderTick();
		await run(28_000); // rings at the 30 s tick
		const text = "buy twenty flour for beer";
		for (const ch of text) {
			// The input shows what the store holds, and the next key adds to that.
			editor.store.setTodoItemText("a", 0, editor.note("a")!.items![0].t + ch);
			await run(150);
		}
		await run(SETTLE);
		expect(world.saved("a")!.items![0].t).toBe("x" + text);
		expect(world.saved("r")!.fired).toBe(true);
		expectSameEverywhere();
	});

	it("row 6: another save lands just after Enter in the composer", async () => {
		editor.store.updateNote("a", { body: "typed" });
		await run(150);
		pad.store.addNote(note("captured"));
		await run(SETTLE);
		expect(world.saved("captured")).toBeDefined();
		expect(world.saved("a")!.body).toBe("typed");
		expectSameEverywhere();
	});

	it("row 7: an editor save lands just after a reminder rang: it rings once", async () => {
		let rings = 0;
		main.store.setReminderFireCallback(() => rings++);
		main.store.startReminderTick();
		await run(29_900);
		editor.store.updateNote("a", { body: "typed" });
		await run(65_000);
		expect(rings).toBe(1);
		expect(world.saved("r")!.fired).toBe(true);
		expect(world.saved("a")!.body).toBe("typed");
		expectSameEverywhere();
	});

	it("marks the first reminder scan as startup and latches each occurrence before microtasks", async () => {
		main.store.addNote(note("already-due", { when: START - 1, fired: false }));
		const scans: Array<{ id: string; startup: boolean; latched: boolean | undefined }> = [];
		main.store.setReminderFireCallback((reminder, _observedMs, startup) => {
			queueMicrotask(() => scans.push({ id: reminder.id, startup, latched: main.note(reminder.id)?.fired }));
		});
		main.store.startReminderTick();
		await run(32_000);
		main.store.setNoteWhen("r", Date.now() + 1000);
		await run(32_000);
		expect(scans).toEqual([
			{ id: "already-due", startup: true, latched: true },
			{ id: "r", startup: false, latched: true },
			{ id: "r", startup: false, latched: true },
		]);
		expect(world.saved("r")?.fired).toBe(true);
		expectSameEverywhere();
	});

	it("rings a daily reminder, keeps it due for an hour, then moves it to the next day in every window", async () => {
		const first = main.note("r")!.when!;
		const nextDay = new Date(first).setDate(new Date(first).getDate() + 1);
		const rings: number[] = [];
		main.store.setNoteRepeat("r", "daily");
		main.store.setReminderFireCallback((r) => rings.push(r.when!));
		main.store.startReminderTick();
		await run(60_000);
		expect(rings).toEqual([first]);
		expect(world.saved("r")).toMatchObject({ when: first, fired: true, repeat: "daily" });
		await run(3_600_000);
		expect(world.saved("r")).toMatchObject({ when: nextDay, fired: false, repeat: "daily" });
		await run(nextDay - Date.now() + 31_000);
		expect(rings).toEqual([first, nextDay]);
		expectSameEverywhere();
	});

	it("turning repeat on for a past reminder does not ring for it; removing the reminder removes the repeat", async () => {
		let rings = 0;
		main.store.addNote(note("old", { when: START - 60_000, fired: true }));
		main.store.setNoteRepeat("old", "weekly");
		main.store.setReminderFireCallback((r) => { if (r.id === "old") rings++; });
		main.store.startReminderTick();
		await run(SETTLE);
		expect(rings).toBe(0);
		expect(world.saved("old")).toMatchObject({ fired: false, repeat: "weekly" });
		expect(world.saved("old")!.when!).toBeGreaterThan(START);
		main.store.removeReminderSection("old");
		await run(SETTLE);
		expect("repeat" in world.saved("old")!).toBe(false);
	});

	it("row 8: quit while the editor and the main window both have a change waiting", async () => {
		editor.store.updateNote("a", { body: "last words" });
		main.store.updateNote("r", { fired: true });
		await run(50);
		// The exit order: the child windows flush, then the main window.
		const quitting = (async () => {
			await editor.store.flushNotes();
			await main.pending.flushPendingSaves();
			await main.store.flushNotes();
		})();
		await run(100);
		await quitting;
		expect(world.saved("a")!.body).toBe("last words");
		expect(world.saved("r")!.fired).toBe(true);
	});
});

describe("the save loop", () => {
	it("control: changes 0.4 s apart both survive", async () => {
		editor.store.updateNote("a", { body: "typed" });
		await run(400);
		pad.store.toggleTodoItem("b", 0);
		await run(SETTLE);
		expect(world.saved("a")!.body).toBe("typed");
		expect(world.saved("b")!.items![0].d).toBe(true);
		expectSameEverywhere();
	});

	it("two saves in flight at once: the refused one merges and saves again", async () => {
		editor.store.updateNote("a", { body: "typed" });
		await run(5);
		pad.store.toggleTodoItem("b", 0);
		await run(SETTLE);
		expect(world.refusals).toBeGreaterThan(0);
		expect(world.saved("a")!.body).toBe("typed");
		expect(world.saved("b")!.items![0].d).toBe(true);
		expectSameEverywhere();
	});

	it("an edit made while a save is running is saved too", async () => {
		world.delay.save = () => 100;
		pad.store.toggleTodoItem("b", 0);
		await run(350); // the save left at 300
		pad.store.togglePinNote("b");
		await run(SETTLE);
		expect(world.saved("b")).toMatchObject({ pinned: true, items: [{ t: "y", d: true }] });
		expectSameEverywhere();
	});

	it("a delete wins over text still waiting in the editor", async () => {
		pad.store.deleteNote("a");
		await run(50);
		editor.store.updateNote("a", { body: "late" });
		await run(SETTLE);
		expect(world.saved("a")).toBeUndefined();
		expectSameEverywhere();
	});

	it("keeps `when` absent, null and set through a refused save", async () => {
		editor.store.addReminderSection("a");
		await run(5);
		pad.store.togglePinNote("a");
		pad.store.togglePinNote("b");
		await run(SETTLE);
		expect(world.saved("a")).toMatchObject({ when: null, pinned: true });
		expect("when" in world.saved("b")!).toBe(false);
		expect(world.saved("r")!.when).toBe(START + 20_000);
		editor.store.removeReminderSection("a");
		await run(SETTLE);
		expect("when" in world.saved("a")!).toBe(false);
		expectSameEverywhere();
	});

	it("keeps the note objects on screen when another window saved something else", async () => {
		const before = editor.note("a");
		pad.store.toggleTodoItem("b", 0);
		await run(SETTLE);
		expect(editor.note("b")!.items![0].d).toBe(true);
		expect(editor.note("a")).toBe(before);
	});

	it("gives up after a bounded number of refusals and keeps the change waiting", async () => {
		world.refuseAll = true;
		pad.store.togglePinNote("a");
		await run(60_000);
		const tries = world.refusals;
		expect(tries).toBeGreaterThan(1);
		expect(tries).toBeLessThanOrEqual(10);
		expect(pad.note("a")!.pinned).toBe(true);
		expect(pad.pending.pendingSaveKeys()).toEqual(["notes"]);
		// The exit and backup flush does not hang either, and tries again later.
		const flushed = pad.pending.flushPendingSaves();
		await run(1000);
		await flushed;
		expect(world.refusals).toBeLessThanOrEqual(tries * 2);
		expect(pad.pending.pendingSaveKeys()).toEqual(["notes"]);
		world.refuseAll = false;
		pad.store.togglePinNote("b");
		await run(SETTLE);
		expect(world.saved("a")!.pinned).toBe(true);
		expect(world.saved("b")!.pinned).toBe(true);
	});
});

describe("flushPendingSaves means this window's notes are on disk", () => {
	async function flushed(w: TestWindow) {
		const p = w.pending.flushPendingSaves();
		await run(500);
		await p;
	}

	it("with the timer still running", async () => {
		main.store.renameCategory("c", "New");
		await flushed(main);
		expect(world.disk!.categories[0].name).toBe("New");
	});

	it("after a refused save", async () => {
		main.store.renameCategory("c", "New");
		editor.store.updateNote("a", { body: "typed" });
		const e = editor.store.flushNotes();
		await run(11); // the file moved on; main has not heard yet
		await flushed(main);
		await e;
		expect(world.refusals).toBeGreaterThan(0);
		expect(world.disk!.categories[0].name).toBe("New");
		expect(world.saved("a")!.body).toBe("typed");
	});

	it("while a save is already on its way", async () => {
		world.delay.save = () => 200;
		main.store.renameCategory("c", "New");
		await run(350); // left at 300, not written yet
		let done = false;
		const p = main.pending.flushPendingSaves().then(() => (done = true));
		await run(50);
		expect(done).toBe(false);
		await run(500);
		await p;
		expect(world.disk!.categories[0].name).toBe("New");
	});
});

/** What services/clear-data does in main, and data-clear-sync in the other windows. */
async function clearAllData(includeNotes: boolean, canDelete = true) {
	const { survivesClear } = await import("$lib/services/data-clear-sync");
	// Every window writes what it holds, then the delete.
	for (const w of includeNotes ? [pad, editor, main] : [main]) {
		const flush = w.pending.flushPendingSaves();
		await run(100);
		await flush;
	}
	const deleted = includeNotes && canDelete;
	if (deleted) world.clear();
	main.pending.discardPendingSaves((key) => !survivesClear(key, deleted));
	if (!deleted) return;
	for (const w of [pad, editor]) w.pending.discardPendingSaves((key) => !survivesClear(key, true));
	const reset = main.store.resetNotesAfterClear();
	await run(100);
	await reset;
}

describe("Clear All Data", () => {
	it("with notes: drops every waiting change and ends on one starter set in every window", async () => {
		main.store.renameCategory("c", "Late");
		pad.store.addNote(note("late"));
		editor.store.updateNote("a", { body: "late" });
		await run(50);
		await clearAllData(true);
		await run(SETTLE);
		expect(world.disk!.notes).toEqual([]);
		expect(world.disk!.categories).toHaveLength(6);
		expectSameEverywhere();
	});

	it("with notes: a save already on its way when the file goes brings nothing back", async () => {
		world.delay.save = () => 40;
		pad.store.addNote(note("late"));
		await run(320); // left at 300, reaches Rust after the delete
		world.clear();
		pad.pending.discardPendingSaves();
		const reset = main.store.resetNotesAfterClear();
		await run(SETTLE);
		await reset;
		expect(world.refusals).toBeGreaterThan(0);
		expect(world.disk!.notes).toEqual([]);
		expect(world.disk!.categories).toHaveLength(6);
		expectSameEverywhere();
	});

	it("with notes: a note made just after the clear is kept, in a category that exists", async () => {
		world.clear(); // main has not reloaded yet
		pad.store.addNote(note("quick", { category_key: "k" }));
		const saving = pad.store.flushNotes();
		await run(100);
		await saving;
		const reset = main.store.resetNotesAfterClear();
		await run(SETTLE);
		await reset;
		expect(world.disk!.categories).toHaveLength(6);
		expect(world.saved("quick")!.category_key).toBe(world.disk!.categories[0].key);
		expectSameEverywhere();
	});

	it("with notes: notes written afterwards are kept", async () => {
		await clearAllData(true);
		await run(SETTLE);
		pad.store.addNote(note("fresh", { category_key: pad.categories()[0].key }));
		await run(SETTLE);
		expect(world.disk!.notes.map((n) => n.id)).toEqual(["fresh"]);
		expectSameEverywhere();
	});

	it("with notes, but the file cannot be deleted: every window keeps its notes, late edits included", async () => {
		main.store.renameCategory("c", "Late");
		pad.store.addNote(note("late"));
		editor.store.updateNote("a", { body: "late" });
		await run(50);
		await clearAllData(true, false);
		await run(SETTLE);
		expect(world.disk!.notes).toHaveLength(4);
		expect(world.saved("late")).toBeDefined();
		expect(world.saved("a")!.body).toBe("late");
		expect(world.disk!.categories[0].name).toBe("Late");
		expectSameEverywhere();
		// And nothing is left waiting or blocked: the next edit is saved too.
		pad.store.addNote(note("next"));
		await run(SETTLE);
		expect(world.saved("next")).toBeDefined();
		expectSameEverywhere();
	});

	it("notes kept: an edit waiting in the main window is still saved", async () => {
		main.store.renameCategory("c", "New");
		await run(50);
		await clearAllData(false);
		await run(SETTLE);
		expect(world.disk!.categories[0].name).toBe("New");
		expect(world.disk!.notes).toHaveLength(3);
		expectSameEverywhere();
	});
});

describe("first run", () => {
	it("windows seeding together give one starter set", async () => {
		world.clear();
		const loads = [main, pad, editor].map((w) => w.store.loadNotesData());
		await run(SETTLE);
		await Promise.all(loads);
		expect(world.refusals).toBeGreaterThan(0);
		expect(world.disk!.categories).toHaveLength(6);
		expectSameEverywhere();
	});
});

describe("a load that fails", () => {
	it("first load: shows a notice once, writes nothing, and recovers with the next edit", async () => {
		const before = JSON.stringify(world.disk);
		world.failLoads = 2;
		const late = await world.open("late");
		expect(late.toasts).toEqual(["load failed"]);
		expect(late.notes()).toEqual([]);
		await run(5000);
		expect(JSON.stringify(world.disk)).toBe(before);

		// The first retry fails too: the note waits, the file is untouched.
		late.store.addNote(note("n1", { category_key: late.categories()[0].key }));
		await run(SETTLE);
		expect(JSON.stringify(world.disk)).toBe(before);
		expect(late.note("n1")).toBeDefined();
		expect(late.pending.pendingSaveKeys()).toEqual(["notes"]);

		late.store.addNote(note("n2", { category_key: late.categories()[0].key }));
		await run(SETTLE);
		expect(late.toasts).toEqual(["load failed"]);
		expect(world.disk!.notes.map((n) => n.id).sort()).toEqual(["a", "b", "n1", "n2", "r"]);
		expect(world.saved("n1")!.category_key).toBe("c");
		expect(world.disk!.categories.map((c) => c.key)).toEqual(["c", "k"]);
		expect(late.notes()).toHaveLength(5);
		expectSameEverywhere();
	});

	it("first load: quitting right after an edit tries once more", async () => {
		world.failLoads = 1;
		const late = await world.open("late");
		late.store.addNote(note("n1", { category_key: late.categories()[0].key }));
		const quit = late.store.flushNotes();
		await run(200);
		await quit;
		expect(world.disk!.notes.map((n) => n.id).sort()).toEqual(["a", "b", "n1", "r"]);
	});

	it("a later reload: keeps the notes on screen and loses nothing", async () => {
		world.failLoads = 1;
		pad.store.togglePinNote("a"); // the editor or main fails to read this one
		await run(SETTLE);
		for (const w of [main, pad, editor]) {
			expect(w.notes(), w.label).toHaveLength(3);
			expect(w.toasts, w.label).toEqual([]);
		}
		main.store.renameCategory("c", "New");
		await run(SETTLE);
		editor.store.updateNote("b", { body: "typed" });
		await run(SETTLE);
		expect(world.saved("a")!.pinned).toBe(true);
		expect(world.saved("b")!.body).toBe("typed");
		expect(world.disk!.categories[0].name).toBe("New");
		expectSameEverywhere();
	});
});

describe("a save that fails", () => {
	it("keeps the change waiting and sends it with the next edit", async () => {
		world.failSaves = 1;
		pad.store.togglePinNote("a");
		await run(SETTLE);
		expect(world.saved("a")!.pinned).toBe(false);
		expect(pad.note("a")!.pinned).toBe(true);
		expect(pad.pending.pendingSaveKeys()).toEqual(["notes"]);
		pad.store.togglePinNote("b");
		await run(SETTLE);
		expect(world.saved("a")!.pinned).toBe(true);
		expect(world.saved("b")!.pinned).toBe(true);
		expectSameEverywhere();
	});

	it("sends it with the next reload, or at quit", async () => {
		world.failSaves = 1;
		pad.store.togglePinNote("a");
		await run(SETTLE);
		editor.store.updateNote("b", { body: "typed" });
		await run(SETTLE);
		expect(world.saved("a")!.pinned).toBe(true);

		world.failSaves = 1;
		pad.store.togglePinNote("b");
		await run(SETTLE);
		const quit = pad.store.flushNotes();
		await run(200);
		await quit;
		expect(world.saved("b")).toMatchObject({ pinned: true, body: "typed" });
	});
});

describe("quit", () => {
	it("inside the delay, in all three windows at once, in any order", async () => {
		editor.store.updateNote("a", { body: "last words" });
		pad.store.addNote(note("new"));
		main.store.renameCategory("c", "New");
		await run(20);
		const quit = Promise.all([main.store.flushNotes(), pad.store.flushNotes(), editor.store.flushNotes()]);
		await run(500);
		await quit;
		expect(world.saved("a")!.body).toBe("last words");
		expect(world.saved("new")).toBeDefined();
		expect(world.disk!.categories[0].name).toBe("New");
	});
});

describe("an old notes file", () => {
	it("is not written by opening it, and an edit leaves every other note as it was", async () => {
		const old = [
			{ type: "text", id: "t", category_key: "c", pinned: false, title: "T", tag: null, created: 1, updated: 2, body: "B" },
			{ type: "todo", id: "l", category_key: "gone", pinned: true, title: "L", tag: "x", created: 3, updated: 4, items: [{ t: "one", d: false }] },
			{ type: "reminder", id: "m", category_key: "c", pinned: false, title: "R", tag: null, created: 5, updated: 6, when: null, body: "", fired: false },
			note("e"),
		];
		world = new NotesWorld(old as never);
		main = await world.open("main");
		pad = await world.open("scratchpad");
		editor = await world.open("note-editor");
		await run(SETTLE);
		expect(world.revision).toBe(0);

		editor.store.updateNote("e", { body: "typed" });
		await run(5);
		pad.store.togglePinNote("e"); // through a refused save and a merge
		await run(SETTLE);
		expect(world.refusals).toBeGreaterThan(0);
		expect(world.saved("e")).toMatchObject({ body: "typed", pinned: true });
		expect(JSON.stringify(world.disk!.notes.filter((n) => n.id !== "e"))).toBe(JSON.stringify(old.slice(0, 3)));
		expectSameEverywhere();
	});
});
