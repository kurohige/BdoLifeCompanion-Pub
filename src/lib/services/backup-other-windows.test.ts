/**
 * The backup must name data whose save failed in the scratchpad or the note
 * editor. Here every window is a separate copy of the REAL notes store,
 * settings store, pending-saves registry and app-exit (like each webview in the
 * app), over one fake disk and one fake event bus.
 */
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";
import type { Note } from "$lib/models/notes";

type Handler = (e: { payload: any }) => void;

const CATS = [{ key: "c", name: "c", color: "amber", order: 0, created: 1 }];
const note = (id: string) =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "" }) as Note;

/** Windows whose writes fail. */
let failing: Set<string>;
/** Every write waits for this many ms before it succeeds or fails. */
let writeMs: number;
/** Writes that never return until `answer` is called, as "window:command". */
let hanging: Set<string>;
let answer: (() => void)[];
/** The notes writes that reached the disk. */
let notesWrites: number;
/** Windows that closed themselves, and whether the app ended. */
let destroyed: string[];
let exited: number;
let minimized: boolean;
let disk: { categories: unknown[]; draft?: string; inventory: unknown; notes: Note[]; revision: number; settings: Record<string, unknown>; settingsRevision: number };
let open: Set<string>;
let listeners: { label: string; event: string; fn: Handler }[];
/** The window being opened. Everything a child listens to is registered then; later listeners are the main window's. */
let opening: string | null;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

function broadcast(event: string, payload: unknown) {
	// Only the main window sends it. It looks its label up when it sends, and gets
	// the window opened last here.
	if (event === "data-cleared") payload = { source: "main" };
	for (const l of [...listeners]) {
		if (l.event === event && open.has(l.label)) setTimeout(() => l.fn({ payload: payload && copy(payload) }), 1);
	}
}

const notesFile = () => copy({ schema_version: 2, categories: disk.categories, notes: disk.notes, draft: disk.draft });

async function invokeFrom(label: string, cmd: string, args: any): Promise<unknown> {
	if (cmd === "take_recovered_files") return [];
	if (cmd === "load_notes") return { data: notesFile(), revision: disk.revision };
	if (cmd === "load_settings_synced") return { settings: copy(disk.settings), revision: disk.settingsRevision };
	if (cmd === "clear_all_data") {
		disk.inventory = null;
		if (args.includeNotes) {
			disk.notes = [];
			disk.categories = [];
			delete disk.draft;
			disk.revision++;
		}
		return [];
	}
	if (cmd !== "save_notes" && cmd !== "update_settings" && cmd !== "save_inventory") return undefined;
	if (hanging.has(`${label}:${cmd}`)) await new Promise<void>((r) => answer.push(r));
	if (writeMs > 0) await sleep(writeMs);
	if (failing.has(label)) throw "disk full";
	if (cmd === "update_settings") {
		Object.assign(disk.settings, args.patch);
		broadcast("settings-changed", { source: label, revision: ++disk.settingsRevision, patch: args.patch });
		return disk.settingsRevision;
	}
	if (cmd === "save_inventory") {
		disk.inventory = copy(args.items);
		return undefined;
	}
	if (args.baseRevision !== disk.revision) {
		return { saved: false, revision: disk.revision, data: notesFile() };
	}
	notesWrites++;
	disk.notes = copy(args.data.notes);
	disk.categories = copy(args.data.categories);
	disk.draft = args.data.draft;
	disk.revision++;
	broadcast("notes-changed", { source: label, revision: disk.revision });
	return { saved: true, revision: disk.revision };
}

async function openWindow(label: string) {
	vi.resetModules();
	opening = label;
	const toasts: string[] = [];
	/** What is on the screen now: text by id. */
	const showing = new Map<string, string>();
	vi.doMock("$lib/stores/toast", () => ({
		showToast: (t: string) => {
			const id = `t${toasts.push(t)}`;
			showing.set(id, t);
			return id;
		},
		dismissToast: (id: string) => showing.delete(id),
		toastStore: { subscribe: (fn: (v: unknown) => void) => (fn([...showing].map(([id, message]) => ({ id, message }))), () => undefined) },
	}));
	vi.doMock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
	vi.doMock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
	vi.doMock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
	vi.doMock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
	vi.doMock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
	vi.doMock("@tauri-apps/plugin-process", () => ({ exit: async () => void exited++ }));
	vi.doMock("./note-window", () => ({ releaseNoteEditorForExit: vi.fn(), saveNoteEditorBoundsNow: vi.fn() }));
	vi.doMock("./scratchpad-window", () => ({ releaseScratchpadWindowForExit: vi.fn() }));
	vi.doMock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: unknown) => invokeFrom(label, cmd, args) }));
	vi.doMock("@tauri-apps/api/window", () => ({
		getCurrentWindow: () => ({
			label,
			isMinimized: async () => minimized,
			unminimize: async () => void (minimized = false),
			destroy: async () => void (destroyed.push(label), open.delete(label)),
		}),
	}));
	vi.doMock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label }) }));
	vi.doMock("@tauri-apps/api/webviewWindow", () => ({
		WebviewWindow: { getByLabel: async (l: string) => (open.has(l) ? {} : null) },
	}));
	vi.doMock("@tauri-apps/api/event", () => ({
		emit: async (event: string, payload: unknown) => broadcast(event, payload),
		listen: async (event: string, fn: Handler) => {
			const entry = { label: opening ?? "main", event, fn };
			listeners.push(entry);
			return () => void listeners.splice(listeners.indexOf(entry), 1);
		},
	}));
	const pending = await import("./pending-saves");
	const failure = await import("./save-failure");
	const exit = await import("./app-exit");
	const notes = await import("$lib/stores/notes");
	const settings = await import("$lib/stores/settings");
	const { setInventoryQuantity } = await import("$lib/stores/inventory");
	const close = await import("./window-close");
	const { clearAllData } = await import("./clear-data");
	const { listenForDataClear } = await import("./data-clear-sync");
	open.add(label);
	// The order of the app's routes.
	await settings.initSettings();
	await notes.initNotesSync();
	await notes.loadNotesData();
	if (label !== "main") {
		await listenForDataClear();
		await exit.listenForExitFlush();
	}
	opening = null;
	return {
		label, toasts, showing, pending, notes, settings, close, clearAllData, setInventoryQuantity, exit,
		/** The note ids this window shows. */
		shown: () => get(notes.notesStore).map((n) => n.id),
		/** Why this window is held open, if it is. */
		held: () => get(close.closeBlockStore)?.reason ?? null,
		/** What SettingsView does before the copy: the labels it names, and whether a window stayed silent. */
		async askBeforeCopy() {
			const children = await exit.flushChildWindowsForBackup();
			const keys = [...children.failed, ...(await pending.flushPendingSaves())];
			return { labels: [...new Set(keys.map(failure.pendingSaveLabel))], silent: children.silent };
		},
	};
}

/** Run `p` to its end on fake time. The modules it imports on the way load in real time, so wait for those first. */
async function finish<T>(p: Promise<T>, ms = 5000): Promise<T> {
	await vi.dynamicImportSettled();
	await vi.advanceTimersByTimeAsync(ms);
	return p;
}

const CLEAN = { labels: [], silent: [] };

/** Every fake starts clean; also used by the warm-up below. */
async function reset() {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	failing = new Set();
	hanging = new Set();
	answer = [];
	notesWrites = exited = 0;
	minimized = false;
	destroyed = [];
	writeMs = 0;
	open = new Set();
	listeners = [];
	opening = null;
	const { DEFAULT_SETTINGS } = await import("$lib/services/persistence");
	disk = {
		categories: copy(CATS),
		inventory: null,
		notes: [],
		revision: 1,
		settings: { ...copy(DEFAULT_SETTINGS), locale: "en", scratchpad_default_migrated: true },
		settingsRevision: 1,
	};
}
beforeEach(reset);
// The first window loads (and compiles) the whole module graph, which can take
// longer than one test may. Later windows are quick.
beforeAll(async () => {
	await reset();
	await openWindow("main");
}, 60_000);
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("the backup and a failed save in another window", () => {
	it("names notes whose save failed in the scratchpad and still fails", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		failing.add("scratchpad");
		pad.notes.addNote(note("a"));
		await vi.advanceTimersByTimeAsync(400);
		expect(main.toasts).toHaveLength(1);
		expect(await finish(main.askBeforeCopy())).toEqual({ labels: ["Notes"], silent: [] });
	});

	it("says nothing when the scratchpad's next save repaired it", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		failing.add("scratchpad");
		pad.notes.addNote(note("a"));
		await vi.advanceTimersByTimeAsync(400);
		failing.clear();
		pad.notes.addNote(note("b"));
		await vi.advanceTimersByTimeAsync(400);
		expect(pad.pending.pendingSaveKeys()).toEqual([]);
		expect(await finish(main.askBeforeCopy())).toEqual(CLEAN);
		expect(disk.notes.map((n) => n.id)).toEqual(["b", "a"]);
	});

	it("says nothing when the backup's own ask repaired it", async () => {
		const main = await openWindow("main");
		const editor = await openWindow("note-editor");
		failing.add("note-editor");
		editor.notes.addNote(note("a"));
		await vi.advanceTimersByTimeAsync(400);
		failing.clear();
		expect(await finish(main.askBeforeCopy())).toEqual(CLEAN);
		expect(disk.notes.map((n) => n.id)).toEqual(["a"]);
	});

	it("names notes once when both windows and the main window failed, and settings beside them", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		const editor = await openWindow("note-editor");
		failing = new Set(["main", "scratchpad", "note-editor"]);
		main.notes.addNote(note("m"));
		pad.notes.addNote(note("p"));
		editor.notes.addNote(note("e"));
		editor.settings.updateSetting("note_editing_id", "e");
		await vi.advanceTimersByTimeAsync(700);
		const answer = await finish(main.askBeforeCopy());
		expect([...answer.labels].sort()).toEqual(["Notes", "Settings"]);
		expect(answer.silent).toEqual([]);
	});

	it("asks nobody and does not wait when no other window was opened, or the one that was is closed", async () => {
		const main = await openWindow("main");
		expect(await finish(main.askBeforeCopy(), 0)).toEqual(CLEAN);
		await openWindow("scratchpad");
		open.delete("scratchpad");
		expect(await finish(main.askBeforeCopy(), 0)).toEqual(CLEAN);
	});

	it("gives up after the limit on a window that does not answer, and names no data", async () => {
		const main = await openWindow("main");
		open.add("scratchpad"); // exists, but still starting: it listens to nothing
		expect(await finish(main.askBeforeCopy(), 4000)).toEqual({ labels: [], silent: ["scratchpad"] });
	});

	// The message for a silent window says "wait a moment, then try again".
	it("a second try while the first ask's save is still running does not pass as saved", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		failing.add("scratchpad");
		writeMs = 6000;
		pad.notes.addNote(note("a"));
		expect(await finish(main.askBeforeCopy(), 4100)).toEqual({ labels: [], silent: ["scratchpad"] });
		expect(await finish(main.askBeforeCopy(), 4100)).toEqual({ labels: ["Notes"], silent: [] });
		// Only a save that works clears it.
		failing.clear();
		writeMs = 0;
		expect(await finish(main.askBeforeCopy())).toEqual(CLEAN);
		expect(disk.notes.map((n) => n.id)).toEqual(["a"]);
	});

	it("waits for a settings save of the other window that is on its way, and names it when it fails", async () => {
		const main = await openWindow("main");
		const editor = await openWindow("note-editor");
		failing.add("note-editor");
		writeMs = 1000;
		editor.settings.updateSetting("note_editing_id", "e");
		await vi.advanceTimersByTimeAsync(600); // the timer ran, the write has not returned
		expect(await finish(main.askBeforeCopy())).toEqual({ labels: ["Settings"], silent: [] });
		expect(main.toasts).toHaveLength(1);
	});

	it("a settings save of the other window that is on its way and works is no failure", async () => {
		const main = await openWindow("main");
		const editor = await openWindow("note-editor");
		writeMs = 1000;
		editor.settings.updateSetting("note_editing_id", "e");
		await vi.advanceTimersByTimeAsync(600);
		expect(await finish(main.askBeforeCopy())).toEqual(CLEAN);
		expect(disk.settings.note_editing_id).toBe("e");
		expect(editor.pending.pendingSaveKeys()).toEqual([]);
	});
});

describe("a notes window that cannot save, and the rest of the app", () => {
	const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	type Win = Awaited<ReturnType<typeof openWindow>>;
	/** The user writes a note and presses ✕. */
	async function writeAndClose(w: Win) {
		w.notes.addNote(note("new"));
		const p = w.close.requestClose();
		await run(w.close.CLOSE_SAVE_LIMIT_MS + 10);
		await p;
	}

	it("closes on time while its settings save hangs", async () => {
		const pad = await openWindow("scratchpad");
		hanging.add("scratchpad:update_settings");
		pad.settings.updateSetting("note_editing_id", "x");
		await run(600);
		expect(answer).toHaveLength(1);
		await writeAndClose(pad);
		expect(disk.notes.map((n) => n.id)).toEqual(["new"]);
		expect(destroyed).toEqual(["scratchpad"]);
	});

	it("Clear All Data with notes: one held open by a failed save lets its note go, for good", async () => {
		disk.notes = [note("old")];
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		failing.add("scratchpad");
		await writeAndClose(pad);
		expect(pad.held()).toBe("failed");
		await finish(main.clearAllData(true));
		expect(disk.notes).toEqual([]);
		expect(pad.held()).toBeNull();
		expect(pad.shown()).toEqual([]);
		failing.clear();
		await run(60_000);
		expect(disk.notes).toEqual([]);
		await pad.close.requestClose();
		expect(destroyed).toEqual(["scratchpad"]);
	});

	it("Clear All Data clears the text in the pad's box in every window only when the notes go", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		const boxes = () => [main, pad].map((w) => get(w.notes.notesDraftStore));
		pad.notes.setNotesDraft("buy flour");
		await run(1000);
		pad.notes.setNotesDraft("buy flour now"); // still inside its debounce
		await finish(main.clearAllData(false));
		expect(boxes()).toEqual(["buy flour now", "buy flour now"]);
		expect(disk.draft).toBe("buy flour now");
		pad.notes.setNotesDraft("buy flour now!");
		main.notes.setNotesDraft("buy flour now?");
		await finish(main.clearAllData(true));
		expect(boxes()).toEqual(["", ""]);
		expect(disk.draft).toBeUndefined();
	});

	it("Clear All Data with notes: one whose save hangs stops the clear, and the note is still there", async () => {
		disk.notes = [note("old")];
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		hanging.add("scratchpad:save_notes");
		await writeAndClose(pad);
		expect(pad.held()).toBe("slow");
		main.toasts.length = 0;
		await finish(main.clearAllData(true));
		expect(main.toasts).toEqual([expect.stringContaining("did not answer")]);
		expect(disk.notes.map((n) => n.id)).toEqual(["old"]);
		expect(pad.shown()).toEqual(["new", "old"]);
		hanging.clear();
		answer.forEach((a) => a());
		await run(10);
		expect(disk.notes.map((n) => n.id)).toEqual(["new", "old"]);
		expect(pad.held()).toBeNull();
	});

	it("Clear All Data with notes: a save of the window that runs during the delete does not bring the note back", async () => {
		const pad = await openWindow("scratchpad");
		writeMs = 500;
		pad.notes.addNote(note("new"));
		const p = pad.close.requestClose();
		await run(100); // the write is running: it left the list of waiting ones
		disk.notes = [];
		disk.revision++;
		broadcast("data-cleared", { source: "main" });
		await run(5000);
		await p;
		expect(disk.notes).toEqual([]);
	});

	it("quitting while the notes save hangs in both windows: everything else is written, then the app ends", async () => {
		const main = await openWindow("main");
		const pad = await openWindow("scratchpad");
		hanging = new Set(["main:save_notes", "scratchpad:save_notes"]);
		pad.notes.addNote(note("p"));
		pad.settings.updateSetting("note_editing_id", "p");
		main.notes.addNote(note("m"));
		main.settings.updateSetting("barter_level", "Skilled 1");
		main.setInventoryQuantity("beer", 3);
		// The order of +page.svelte.
		main.exit.setShutdownTask(async () => {
			await main.exit.flushChildWindows();
			await main.pending.flushPendingSaves();
			throw new Error("not reached: the notes save never returns");
		});
		// The first press only warns (see "quitting the app while a note cannot be saved").
		const first = main.exit.shutdownApp();
		await vi.dynamicImportSettled();
		await run(2000);
		await first;
		const quit = main.exit.shutdownApp();
		await vi.dynamicImportSettled();
		await run(4900);
		expect(disk.settings).toMatchObject({ note_editing_id: "p", barter_level: "Skilled 1" });
		expect(disk.inventory).toEqual([{ item_id: "beer", quantity: 3 }]);
		expect(exited).toBe(0);
		await run(200);
		await quit;
		expect(exited).toBe(1);
	});

	it("a draft of the editor is in the notes write that the same flush starts, also when one was waiting already", async () => {
		disk.notes = [note("a")];
		const editor = await openWindow("note-editor");
		editor.notes.updateNote("a", { title: "typed" });
		editor.pending.registerPendingSave("note-editor:drafts", () => editor.notes.updateNote("a", { body: "draft" }), editor.pending.ORDER_DRAFTS);
		expect(editor.pending.pendingSaveKeys()).toEqual(["notes", "note-editor:drafts"]);
		expect(await finish(editor.pending.flushPendingSaves(), 10)).toEqual([]);
		expect(disk.notes[0]).toMatchObject({ title: "typed", body: "draft" });
		expect(notesWrites).toBe(1);
	});
});

// Owner, 2026-12-16: quitting with a note that cannot be saved warns once, the
// second press quits. Nothing but a note may hold the app.
describe("quitting the app while a note cannot be saved", () => {
	const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	type Win = Awaited<ReturnType<typeof openWindow>>;
	/** The main window with the exit steps of +page.svelte that matter here. */
	async function openMain(): Promise<Win & { steps: string[] }> {
		const main = await openWindow("main");
		const steps: string[] = [];
		main.exit.setShutdownTask(async () => {
			steps.push("leaving");
			await main.exit.flushChildWindows();
			await main.pending.flushPendingSaves();
		});
		return { ...main, steps };
	}
	/** ✕ in the main window, Alt+F4 and the taskbar all end here. */
	async function press(main: Win, ms = 2000) {
		const p = main.exit.shutdownApp();
		await vi.dynamicImportSettled();
		await run(ms);
		return p;
	}
	const warnings = (w: Win) => w.toasts.filter((t) => t.includes("Press close again")).length;
	const isShowing = (w: Win) => [...w.showing.values()].some((t) => t.includes("Press close again"));

	it("one press and no wait when everything is saved, with the last edits of every window on disk", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		main.notes.addNote(note("m"));
		pad.notes.addNote(note("p"));
		await press(main, 50);
		expect(exited).toBe(1);
		expect(disk.notes.map((n) => n.id).sort()).toEqual(["m", "p"]);
		expect(main.toasts).toEqual([]);
	});

	it.each(["main", "scratchpad"])("text not entered in the pad's box of %s: written, and no warning when it cannot be", async (label) => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		(label === "main" ? main : pad).notes.setNotesDraft("buy flour");
		await press(main, 50);
		expect(exited).toBe(1);
		expect(disk.draft).toBe("buy flour");

		const again = await openMain();
		const padAgain = await openWindow("scratchpad");
		failing.add(label);
		(label === "main" ? again : padAgain).notes.setNotesDraft("buy more");
		await press(again);
		expect(exited).toBe(2);
		expect(warnings(again)).toBe(0);
	});

	it("text typed in the box after the warning gets no second warning: only a note does", async () => {
		const main = await openMain();
		main.notes.addNote(note("m"));
		failing.add("main");
		await press(main);
		expect(warnings(main)).toBe(1);
		main.notes.setNotesDraft("buy flour");
		await press(main);
		expect(exited).toBe(1);
	});

	it("a note of the main window fails: the first press warns and changes nothing, the second quits", async () => {
		const main = await openMain();
		main.notes.addNote(note("m"));
		failing.add("main");
		await press(main);
		expect(exited).toBe(0);
		expect(main.steps).toEqual([]); // nothing was released or taken down
		expect(warnings(main)).toBe(1);
		expect(main.shown()).toEqual(["m"]);
		// One message, not the general "could not save" beside it.
		expect(main.showing.size).toBe(1);
		await press(main);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(1);
	});

	it.each(["scratchpad", "note-editor"])("a note fails only in the %s window", async (label) => {
		const main = await openMain();
		const child = await openWindow(label);
		child.notes.addNote(note("c"));
		failing.add(label);
		await press(main);
		expect(exited).toBe(0);
		expect(warnings(main)).toBe(1);
		expect(child.shown()).toEqual(["c"]);
		expect(child.held()).toBeNull(); // that window was not asked to close
		await press(main);
		expect(exited).toBe(1);
	});

	it("a save that does not return counts as not saved, and the second press still quits", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		hanging = new Set(["main:save_notes", "scratchpad:save_notes"]);
		main.notes.addNote(note("m"));
		pad.notes.addNote(note("p"));
		await press(main, 2000);
		expect(exited).toBe(0);
		expect(warnings(main)).toBe(1);
		main.showing.clear(); // dismissed
		await press(main, 5100);
		expect(exited).toBe(1);
	});

	it("the save works between the two presses: the message goes, and the next press quits without a word", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		pad.notes.addNote(note("p"));
		failing.add("scratchpad");
		await press(main);
		expect(isShowing(main)).toBe(true);
		failing.clear();
		pad.notes.addNote(note("q"));
		await run(400);
		expect(isShowing(main)).toBe(false);
		expect(disk.notes.map((n) => n.id)).toEqual(["q", "p"]);
		await press(main, 50);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(1);
	});

	it.each(["main", "scratchpad"])("once saved, a later note that fails in %s is warned about again", async (label) => {
		const main = await openMain();
		const w = label === "main" ? main : await openWindow(label);
		for (let round = 1; round <= 2; round++) {
			failing.add(label);
			w.notes.addNote(note(`n${round}`));
			await press(main);
			expect(warnings(main)).toBe(round);
			failing.clear();
			w.notes.addNote(note(`ok${round}`));
			await run(400);
		}
		expect(exited).toBe(0);
	});

	it("the owing window closed without saving: the next unsaved note is warned about", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		pad.notes.addNote(note("p"));
		failing = new Set(["main", "scratchpad"]);
		await press(main);
		await pad.close.closeWithoutSaving();
		await run(10);
		expect(isShowing(main)).toBe(false);
		main.notes.addNote(note("m"));
		await press(main);
		expect(warnings(main)).toBe(2);
		expect(exited).toBe(0);
	});

	it("the owing window crashed: it does not use up the warning for the next unsaved note", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		pad.notes.addNote(note("p"));
		failing = new Set(["main", "scratchpad"]);
		await press(main);
		open.delete("scratchpad");
		main.notes.addNote(note("m"));
		await press(main);
		expect(warnings(main)).toBe(2);
		expect(exited).toBe(0);
		await press(main);
		expect(exited).toBe(1);
	});

	it("a hung save that comes back after the warning takes it away", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		hanging.add("scratchpad:save_notes");
		pad.notes.addNote(note("p"));
		await press(main);
		expect(isShowing(main)).toBe(true);
		answer.forEach((a) => a());
		await run(20);
		expect(isShowing(main)).toBe(false);
		expect(disk.notes.map((n) => n.id)).toEqual(["p"]);
	});

	it("a hung save that fails after the warning adds no second message over it", async () => {
		const main = await openMain();
		hanging.add("main:save_notes");
		main.notes.addNote(note("m"));
		await press(main);
		failing.add("main");
		answer.forEach((a) => a());
		await run(20);
		expect(main.showing.size).toBe(1);
		expect(isShowing(main)).toBe(true);
	});

	it("a double click is one press: it warns, it does not quit", async () => {
		const main = await openMain();
		failing.add("main");
		main.notes.addNote(note("m"));
		const a = main.exit.shutdownApp();
		const b = main.exit.shutdownApp(); // while the first still asks
		await vi.dynamicImportSettled();
		await run(100);
		await Promise.all([a, b]);
		await press(main, 100); // right after the message came up
		expect(exited).toBe(0);
		expect(warnings(main)).toBe(1);
		await run(600);
		await press(main);
		expect(exited).toBe(1);
	});

	it("settings and inventory that fail or hang never hold the app", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		hanging = new Set(["main:save_inventory", "scratchpad:update_settings"]);
		failing.add("main");
		main.setInventoryQuantity("beer", 3);
		main.settings.updateSetting("barter_level", "Skilled 1");
		pad.settings.updateSetting("note_editing_id", "x");
		await press(main, 5100);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(0);
	});

	it("a settings save that hangs in every window keeps no other change off the disk when the app quits", async () => {
		const main = await openMain();
		const pad = await openWindow("scratchpad");
		hanging = new Set(["main:update_settings", "scratchpad:update_settings"]);
		main.settings.updateSetting("barter_level", "Skilled 1");
		pad.settings.updateSetting("note_editing_id", "x");
		await run(600);
		expect(answer).toHaveLength(2);
		main.setInventoryQuantity("beer", 3);
		pad.notes.addNote(note("p"));
		await press(main, 5100);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(0);
		expect(disk.notes.map((n) => n.id)).toEqual(["p"]);
		expect(JSON.stringify(disk.inventory)).toContain("beer");
	});

	it("starter categories that cannot be written are no note of the user", async () => {
		disk.categories = [];
		failing.add("main");
		const main = await openMain();
		await press(main);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(0);
	});

	it("a window that is still starting holds no note, and does not make quitting slower than before", async () => {
		const main = await openMain();
		open.add("scratchpad"); // exists, listens to nothing yet
		await press(main, 1600);
		expect(exited).toBe(1);
		expect(warnings(main)).toBe(0);
	});

	it("a hung save is not given more than the exit cap in all", async () => {
		const main = await openMain();
		main.exit.setShutdownTask(() => new Promise(() => undefined));
		open.add("scratchpad"); // the check waits for it in vain
		const quit = main.exit.shutdownApp();
		await vi.dynamicImportSettled();
		await run(4900);
		expect(exited).toBe(0);
		await run(200);
		await quit;
		expect(exited).toBe(1);
	});

	it("brings a minimized main window back, so the message is seen", async () => {
		const main = await openMain();
		await openWindow("scratchpad");
		failing.add("main");
		main.notes.addNote(note("m"));
		minimized = true;
		await press(main);
		expect(minimized).toBe(false);
	});

	// Owner, 2026-12-16: text written after the warning gets its own warning.
	describe("and the user writes on after the warning", () => {
		/** Both windows open, `label` cannot save, and the first warning is up. */
		async function warned(label: string, how: "failing" | "hanging" = "failing") {
			disk.notes = [note("old")];
			const main = await openMain();
			const w = label === "main" ? main : await openWindow(label);
			if (how === "failing") failing.add(label);
			else hanging.add(`${label}:save_notes`);
			w.notes.updateNote("old", { body: "first" });
			await press(main);
			expect(warnings(main)).toBe(1);
			return { main, w };
		}
		/** A message from one window to another takes a moment; going from one window to the other takes longer. */
		const goToMain = () => run(50);
		/** What NoteEditor.svelte does on a key press: the text is not in the store yet. */
		function typeDraft(w: Win, id: string, body: string) {
			w.notes.countNoteEdit();
			w.pending.registerPendingSave("note-editor:drafts", () => w.notes.writeNoteDraft(id, { body }), w.pending.ORDER_DRAFTS);
		}

		it.each(["main", "scratchpad", "note-editor"])("in %s: warned once more, then the app quits", async (label) => {
			const { main, w } = await warned(label);
			w.notes.updateNote("old", { body: "second" });
			await run(400);
			const before = [...main.showing.keys()];
			await press(main);
			expect(exited).toBe(0);
			expect(warnings(main)).toBe(2);
			// Shown again as a new message, in the place of the old one.
			expect(main.showing.size).toBe(1);
			expect([...main.showing.keys()]).not.toEqual(before);
			await press(main);
			expect(exited).toBe(1);
		});

		it("a draft that is not in the store yet counts", async () => {
			const { main, w } = await warned("note-editor");
			typeDraft(w, "old", "typed");
			await goToMain();
			await press(main);
			expect(warnings(main)).toBe(2);
			expect(get(w.notes.notesStore)[0].body).toBe("typed");
			await press(main);
			expect(exited).toBe(1);
		});

		it("nothing written: the next press quits, however late, also after retries, reloads and a reminder", async () => {
			disk.notes = [note("old")];
			const main = await openMain();
			const pad = await openWindow("scratchpad");
			const editor = await openWindow("note-editor");
			failing = new Set(["main", "scratchpad"]);
			main.notes.addNote({ ...note("due"), when: Date.now() + 60_000 } as Note);
			pad.notes.addNote(note("p"));
			await press(main);
			expect(warnings(main)).toBe(1);
			await finish(main.askBeforeCopy()); // the backup retries the save
			editor.notes.addNote(note("e")); // both others reload and try again
			await run(1000);
			expect(pad.shown()).toContain("e");
			main.notes.startReminderTick();
			await run(2 * 60 * 60_000);
			main.notes.stopReminderTick();
			expect(get(main.notes.notesStore).find((n) => n.id === "due")?.fired).toBe(true);
			await press(main);
			expect(warnings(main)).toBe(1);
			expect(exited).toBe(1);
		});

		it.each(["main", "scratchpad"])("while the save of %s hangs, the press does not wait to find out", async (label) => {
			const { main, w } = await warned(label, "hanging");
			w.notes.updateNote("old", { body: "second" });
			await run(1000);
			await press(main, 60);
			expect(warnings(main)).toBe(2);
			await run(1000);
			const quit = main.exit.shutdownApp();
			await vi.dynamicImportSettled();
			await run(5100);
			await quit;
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(2);
		});

		it("text typed while the first press still asks belongs to that warning", async () => {
			disk.notes = [note("old")];
			const main = await openMain();
			const editor = await openWindow("note-editor");
			hanging.add("note-editor:save_notes");
			editor.notes.updateNote("old", { body: "first" });
			const p = main.exit.shutdownApp();
			await vi.dynamicImportSettled();
			await run(600);
			typeDraft(editor, "old", "typed meanwhile");
			await run(1500);
			await p;
			expect(warnings(main)).toBe(1);
			await editor.pending.flushPendingSave("note-editor:drafts"); // its own timer
			await run(10);
			await press(main, 5100);
			expect(warnings(main)).toBe(1);
			expect(exited).toBe(1);
		});

		it("the new text is saved: no second warning", async () => {
			const { main, w } = await warned("scratchpad");
			failing.clear();
			w.notes.updateNote("old", { body: "second" });
			await goToMain();
			await press(main);
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(1);
			expect(disk.notes[0].body).toBe("second");
		});

		it("the new text is saved in another window while the old one is still not: no second warning", async () => {
			const { main } = await warned("scratchpad");
			main.notes.addNote(note("m"));
			await press(main);
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(1);
			expect(disk.notes.map((n) => n.id)).toContain("m");
		});

		it("the new text is not saved in another window than the first", async () => {
			const { main } = await warned("main");
			const pad = await openWindow("scratchpad"); // opened after the warning
			failing.add("scratchpad");
			pad.notes.addNote(note("p"));
			await goToMain();
			await press(main);
			expect(warnings(main)).toBe(2);
			await press(main);
			expect(exited).toBe(1);
		});

		it("a third and fourth text each get their warning", async () => {
			const { main, w } = await warned("scratchpad");
			for (let n = 2; n <= 4; n++) {
				w.notes.updateNote("old", { body: `text ${n}` });
				await goToMain();
				await press(main);
				expect(warnings(main)).toBe(n);
			}
			await press(main);
			expect(exited).toBe(1);
		});

		it("a double click on the second warning does not quit", async () => {
			const { main, w } = await warned("scratchpad");
			w.notes.updateNote("old", { body: "second" });
			await goToMain();
			await press(main, 100);
			expect(warnings(main)).toBe(2);
			await press(main, 100);
			expect(exited).toBe(0);
			await run(600);
			await press(main);
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(2);
		});

		it("the unsaved note is deleted again: nothing is lost, so the next press just quits", async () => {
			const main = await openMain();
			const pad = await openWindow("scratchpad");
			failing.add("scratchpad");
			pad.notes.addNote(note("p"));
			await press(main);
			pad.notes.deleteNote("p");
			await run(10);
			expect(isShowing(main)).toBe(false);
			await press(main);
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(1);
		});

		it("a saved note is deleted and that cannot be saved: it would come back, so it is warned about", async () => {
			const { main, w } = await warned("scratchpad");
			w.notes.deleteNote("old");
			await goToMain();
			await press(main);
			expect(warnings(main)).toBe(2);
			await press(main);
			expect(exited).toBe(1);
		});

		it("the note is deleted in another window: the edit is gone with it, no second warning", async () => {
			const { main } = await warned("scratchpad");
			main.notes.deleteNote("old");
			await run(1000);
			expect(isShowing(main)).toBe(false);
			await press(main);
			expect(exited).toBe(1);
			expect(warnings(main)).toBe(1);
		});
	});
});
