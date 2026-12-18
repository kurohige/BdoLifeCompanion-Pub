/**
 * Closing the scratchpad or the note editor while a save fails or hangs. Real
 * notes store, settings store and pending-saves registry over a fake disk and a
 * fake window that answers a close request like @tauri-apps/api does: the
 * handler runs first, then the window is destroyed unless it was prevented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { Note } from "$lib/models/notes";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: vi.fn() }));
vi.mock("$lib/utils/audio", () => ({ playTimerAlert: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ locale: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ label: "note-editor" }) }));

type Handler = (e: { payload: unknown }) => void;
let listeners: Map<string, Handler>;
const emitted: string[] = [];
vi.mock("@tauri-apps/api/event", () => ({
	listen: async (event: string, fn: Handler) => {
		listeners.set(event, fn);
		return () => undefined;
	},
	emit: async (event: string) => void emitted.push(event),
}));

let onClose: ((e: { preventDefault(): void }) => Promise<void>) | null;
let destroyed: number;
let destroyFails: boolean;
let minimized: boolean;
const appWindow = {
	label: "note-editor",
	onCloseRequested: async (h: typeof onClose) => void (onClose = h),
	isMinimized: async () => minimized,
	unminimize: async () => void (minimized = false),
	destroy: async () => {
		if (destroyFails) throw "no";
		destroyed++;
	},
};
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => appWindow }));
/** ✕, Alt+F4 and the taskbar all do this. */
async function pressClose() {
	let prevented = false;
	await onClose!({ preventDefault: () => (prevented = true) });
	if (!prevented) await appWindow.destroy();
}

const CATS = [{ key: "c", name: "c", color: "amber", order: 0, created: 1 }];
const note = (id: string, x: Partial<Note> = {}) =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "", ...x }) as Note;

let mode: "ok" | "fail" | "hang";
let settingsHang: boolean;
let disk: { notes: Note[]; categories: unknown[]; revision: number; draft?: string };
/** Ends a hanging save: true writes it, false fails it. */
let answer: ((works: boolean) => void)[];
let tries: number;
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (cmd: string, args: any) => {
		if (cmd === "load_notes") return { data: copy({ schema_version: 2, categories: disk.categories, notes: disk.notes }), revision: disk.revision };
		if (cmd === "take_recovered_files") return [];
		if (cmd === "load_settings_synced") return { settings: { locale: "en", scratchpad_default_migrated: true }, revision: 0 };
		if (cmd === "update_settings") {
			if (settingsHang) await new Promise(() => undefined);
			return 1;
		}
		if (cmd !== "save_notes") return undefined;
		tries++;
		if (mode === "fail") throw "disk full";
		if (mode === "hang" && !(await new Promise<boolean>((r) => answer.push(r)))) throw "disk full";
		if (args.baseRevision !== disk.revision) {
			return { saved: false, revision: disk.revision, data: copy({ schema_version: 2, categories: disk.categories, notes: disk.notes }) };
		}
		disk.notes = copy(args.data.notes);
		disk.categories = copy(args.data.categories);
		disk.draft = args.data.draft;
		return { saved: true, revision: ++disk.revision };
	},
}));

type Close = typeof import("./window-close");
type Notes = typeof import("$lib/stores/notes");
type Pending = typeof import("./pending-saves");
type Settings = typeof import("$lib/stores/settings");
let close: Close;
let notes: Notes;
let pending: Pending;
let settings: Settings;
const block = () => get(close.closeBlockStore);
const saved = (id: string) => disk.notes.find((n) => n.id === id);
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function openWindow() {
	vi.resetModules();
	pending = await import("./pending-saves");
	settings = await import("$lib/stores/settings");
	notes = await import("$lib/stores/notes");
	close = await import("./window-close");
	await settings.initSettings();
	await notes.initNotesSync();
	await notes.loadNotesData();
	await close.guardWindowClose();
	emitted.length = 0;
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	listeners = new Map();
	onClose = null;
	destroyed = 0;
	destroyFails = minimized = settingsHang = false;
	mode = "ok";
	answer = [];
	tries = 0;
	disk = { notes: [note("a"), note("b")], categories: copy(CATS), revision: 1 };
	await openWindow();
}, 60_000);
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("a close whose save works", () => {
	it("writes the edit still inside its debounce, then closes", async () => {
		notes.updateNote("a", { body: "new" });
		await pressClose();
		expect(saved("a")?.body).toBe("new");
		expect(destroyed).toBe(1);
		expect(block()).toBeNull();
	});

	it("writes a draft the editor has not handed over yet", async () => {
		pending.registerPendingSave("note-editor:drafts", () => notes.updateNote("a", { body: "draft" }), pending.ORDER_DRAFTS);
		await pressClose();
		expect(saved("a")?.body).toBe("draft");
		expect(destroyed).toBe(1);
	});

	it("closes when nothing is waiting, also on a broken disk", async () => {
		mode = "fail";
		await pressClose();
		expect(destroyed).toBe(1);
		expect(tries).toBe(0);
	});

	it("is not held by a settings save that hangs", async () => {
		settingsHang = true;
		settings.updateSetting("note_win", { x: 1, y: 1, w: 380, h: 540 } as never);
		notes.updateNote("a", { body: "new" });
		const p = pressClose();
		await run(2000);
		await p;
		expect(saved("a")?.body).toBe("new");
		expect(destroyed).toBe(1);
	});

	it("is not held by starter categories that cannot be written: nobody typed them", async () => {
		disk = { notes: [], categories: [], revision: 1 };
		mode = "fail";
		await openWindow();
		expect(pending.pendingSaveKeys()).toContain("notes");
		await pressClose();
		expect(destroyed).toBe(1);
	});
});

describe("text in the pad's box that was not entered", () => {
	beforeEach(() => notes.setNotesDraft("/remind 19:30 Kzarka"));

	it("is written by the close", async () => {
		await pressClose();
		expect(disk.draft).toBe("/remind 19:30 Kzarka");
		expect(destroyed).toBe(1);
	});

	it("does not hold the window when it cannot be saved", async () => {
		mode = "fail";
		await pressClose();
		expect(destroyed).toBe(1);
		expect(block()).toBeNull();
	});

	it("does not hold the window when its save does not return", async () => {
		mode = "hang";
		const p = pressClose();
		await run(close.CLOSE_SAVE_LIMIT_MS + 10);
		await p;
		expect(destroyed).toBe(1);
	});

	it("a note that cannot be saved still holds it, and the text goes with the save that works", async () => {
		mode = "fail";
		notes.updateNote("a", { body: "new" });
		await pressClose();
		expect(destroyed).toBe(0);
		mode = "ok";
		await close.requestClose();
		expect(disk.draft).toBe("/remind 19:30 Kzarka");
		expect(destroyed).toBe(1);
	});
});

describe("a close whose save fails", () => {
	beforeEach(() => {
		mode = "fail";
		notes.updateNote("a", { body: "new" });
	});

	it("keeps the window, the text and the owed save, and says why", async () => {
		await pressClose();
		expect(destroyed).toBe(0);
		expect(block()).toEqual({ reason: "failed", tries: 1 });
		expect(get(notes.notesStore).find((n) => n.id === "a")?.body).toBe("new");
		expect(pending.pendingSaveKeys()).toContain("notes");
		expect(get(close.closeBusyStore)).toBe(false);
	});

	it("never throws the edit away however often the window is closed", async () => {
		for (let i = 0; i < 6; i++) await pressClose();
		expect(destroyed).toBe(0);
		expect(block()?.tries).toBe(6);
		expect(get(notes.notesStore).find((n) => n.id === "a")?.body).toBe("new");
	});

	it("save and close works once the disk does", async () => {
		await pressClose();
		mode = "ok";
		await close.requestClose();
		expect(saved("a")?.body).toBe("new");
		expect(destroyed).toBe(1);
	});

	it("the next edit that saves clears the message, the window stays, and closing works again", async () => {
		await pressClose();
		mode = "ok";
		notes.updateNote("a", { body: "newer" });
		expect(block()).not.toBeNull();
		await run(400);
		expect(saved("a")?.body).toBe("newer");
		expect(block()).toBeNull();
		expect(destroyed).toBe(0);
		await pressClose();
		expect(destroyed).toBe(1);
	});

	it("a later failure is a new message, not the third try of the old one", async () => {
		await pressClose();
		mode = "ok";
		notes.updateNote("a", { body: "newer" });
		await run(400);
		mode = "fail";
		notes.updateNote("a", { body: "newest" });
		await pressClose();
		expect(block()).toEqual({ reason: "failed", tries: 1 });
	});

	it("close without saving drops the edit: not written, not retried, not reported again", async () => {
		await pressClose();
		emitted.length = 0;
		const before = tries;
		await close.closeWithoutSaving();
		expect(destroyed).toBe(1);
		expect(pending.pendingSaveKeys()).toEqual([]);
		mode = "ok";
		await run(60_000);
		await pending.flushPendingSaves();
		await notes.flushNotes();
		expect(tries).toBe(before);
		expect(emitted).toEqual([]);
		expect(saved("a")?.body).toBe("");
	});

	it("close without saving drops a draft that is not in the store yet", async () => {
		await pressClose();
		const draft = vi.fn();
		const cancel = vi.fn();
		pending.registerPendingSave("note-editor:drafts", draft, pending.ORDER_DRAFTS, cancel);
		await close.closeWithoutSaving();
		await pending.flushPendingSaves();
		expect(draft).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalledOnce();
	});

	it("a deletion that cannot be saved holds the window too, and stays a deletion", async () => {
		notes.deleteNote("a");
		// The delete button and the editor's own rule both ask.
		await Promise.all([pressClose(), pressClose()]);
		expect(block()?.tries).toBe(1);
		expect(destroyed).toBe(0);
		mode = "ok";
		await close.requestClose();
		expect(saved("a")).toBeUndefined();
		expect(saved("b")).toBeDefined();
		expect(destroyed).toBe(1);
	});

	it("the note deleted in another window frees this one: a delete wins over the edit", async () => {
		await pressClose();
		disk.notes = [note("b")];
		disk.revision++;
		listeners.get("notes-changed")!({ payload: { source: "main", revision: disk.revision } });
		await run(10);
		expect(block()).toBeNull();
		await pressClose();
		expect(destroyed).toBe(1);
		expect(saved("a")).toBeUndefined();
	});

	it("Clear All Data dropping the edit clears the message", async () => {
		await pressClose();
		pending.discardPendingSaves();
		expect(block()).toBeNull();
	});

	it("brings a minimized window back so the message is seen", async () => {
		minimized = true;
		await pressClose();
		expect(minimized).toBe(false);
	});

	it("can be closed again when the system refused to close the window", async () => {
		await pressClose();
		destroyFails = true;
		await close.closeWithoutSaving();
		destroyFails = false;
		await pressClose();
		expect(destroyed).toBe(1);
	});

	it("tells the main window once, however often closing is tried", async () => {
		await pressClose();
		await pressClose();
		expect(emitted.filter((e) => e === "save-failure")).toHaveLength(1);
	});
});

describe("a close whose save does not return", () => {
	beforeEach(() => {
		mode = "hang";
		notes.updateNote("a", { body: "new" });
	});
	async function closeAndWait() {
		const p = pressClose();
		await run(close.CLOSE_SAVE_LIMIT_MS + 10);
		await p;
	}

	it("stops waiting after the limit, keeps the window and says so", async () => {
		const p = pressClose();
		await run(close.CLOSE_SAVE_LIMIT_MS - 100);
		expect(block()).toBeNull();
		expect(get(close.closeBusyStore)).toBe(true);
		await run(200);
		await p;
		expect(block()).toEqual({ reason: "slow", tries: 1 });
		expect(destroyed).toBe(0);
	});

	it("can be closed without saving at once, during the wait and after it", async () => {
		void pressClose();
		await run(100);
		await close.closeWithoutSaving();
		expect(destroyed).toBe(1);
	});

	it("trying again does not wait for ever either", async () => {
		await closeAndWait();
		await closeAndWait();
		expect(block()).toEqual({ reason: "slow", tries: 2 });
		await close.closeWithoutSaving();
		expect(destroyed).toBe(1);
	});

	it("a save that comes back late clears the message and does not close the window by itself", async () => {
		await closeAndWait();
		answer.forEach((a) => a(true));
		await run(10);
		expect(saved("a")?.body).toBe("new");
		expect(block()).toBeNull();
		expect(destroyed).toBe(0);
	});

	it("a save that fails late says failed", async () => {
		await closeAndWait();
		answer.forEach((a) => a(false));
		await run(10);
		expect(block()?.reason).toBe("failed");
	});

	it("a save that fails after the edit was dropped reports nothing and is not owed", async () => {
		await closeAndWait();
		emitted.length = 0;
		await close.closeWithoutSaving();
		answer.forEach((a) => a(false));
		await run(1000);
		expect(emitted).toEqual([]);
		expect(pending.pendingSaveKeys()).toEqual([]);
		expect(tries).toBe(1);
	});
});
