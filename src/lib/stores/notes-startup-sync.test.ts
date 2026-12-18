import { describe, it, expect, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

// Fakes: an event bus that does NOT buffer (like Tauri), a "disk", a toast log.
type Handler = (e: { payload: any }) => void;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Array<(e: { payload: any }) => void>>(),
	label: "main",
	disk: {
		schema_version: 1,
		categories: [{ key: "c", name: "C", color: "amber", order: 0, created: 1 }],
		notes: [] as any[],
	},
	revision: 0,
	recovered: [] as { label: string; backup: string }[],
	gate: null as null | Promise<void>,
	toasts: [] as string[],
}));

/** Another window's accepted save: new file, new revision, then the event. */
function saveFromMain(notes: any[]) {
	h.disk.notes = notes;
	h.revision++;
	emitBus("notes-changed", { source: "main", revision: h.revision });
}

function emitBus(event: string, payload: unknown) {
	for (const fn of h.handlers.get(event) ?? []) fn({ payload });
}

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async (cmd: string) => {
		if (cmd === "load_notes") {
			const snapshot = { data: JSON.parse(JSON.stringify(h.disk)), revision: h.revision };
			if (h.gate) await h.gate;
			return snapshot;
		}
		if (cmd === "take_recovered_files") {
			const r = h.recovered;
			h.recovered = [];
			return r;
		}
		return undefined;
	}),
}));
vi.mock("@tauri-apps/api/event", () => ({
	emit: async (event: string, payload: unknown) => emitBus(event, payload),
	listen: async (event: string, fn: Handler) => {
		h.handlers.set(event, [...(h.handlers.get(event) ?? []), fn]);
		return () => undefined;
	},
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: h.label }) }));
vi.mock("$lib/paraglide/messages", () => ({
	m: {
		toast_notes_recovered: ({ file }: { file: string }) => `recovered ${file}`,
		toast_notes_load_failed: () => "failed",
	},
}));
vi.mock("$lib/stores/toast", () => ({ showToast: (t: string) => h.toasts.push(t) }));

import { loadNotesData, initNotesSync, notesStore } from "./notes";

const note = (id: string) => ({ id, type: "text", title: id });
const ids = () => get(notesStore).map((n: any) => n.id);

beforeEach(() => {
	h.handlers.clear();
	h.label = "main";
	h.disk.notes = [];
	h.recovered = [];
	h.gate = null;
	h.toasts = [];
});

describe("startup: notes-changed during a child window's first read", () => {
	it("is lost when the child subscribes AFTER loading (the old order)", async () => {
		h.label = "scratchpad";
		await loadNotesData();
		// main saves between the child's read and its subscription
		saveFromMain([note("a")]);
		await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget notes-recovered emit finish
		await initNotesSync();
		expect(ids()).toEqual([]); // stale: nobody told it
	});

	it("is picked up when the child subscribes BEFORE loading", async () => {
		h.label = "scratchpad";
		await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget notes-recovered emit finish
		await initNotesSync();
		let release!: () => void;
		h.gate = new Promise<void>((r) => (release = r));
		const first = loadNotesData(); // snapshot of the old disk, still in flight
		saveFromMain([note("a")]); // arrives mid-read
		h.gate = null;
		release();
		await first;
		expect(ids()).toEqual(["a"]);
	});

	it("collapses several mid-read events and ends on the newest file", async () => {
		h.label = "note-editor";
		await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget notes-recovered emit finish
		await initNotesSync();
		let release!: () => void;
		h.gate = new Promise<void>((r) => (release = r));
		const first = loadNotesData();
		saveFromMain([note("a")]);
		saveFromMain([note("a"), note("b")]);
		h.gate = null;
		release();
		await first;
		expect(ids()).toEqual(["a", "b"]);
	});
});

describe("startup: notes-recovered", () => {
	it("main loads first, drains the notice and toasts itself; a child that loads later has nothing to announce", async () => {
		// Main spawns the scratchpad and the note editor only after its own
		// loadNotesData resolved (+page.svelte, after the Promise.all of loaders),
		// so the damaged file is always drained by main.
		h.recovered = [{ label: "notes", backup: "C:\\data\\notes.json.corrupt-1" }];
		await loadNotesData();
		await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget notes-recovered emit finish
		await initNotesSync();
		expect(h.toasts).toEqual(["recovered notes.json.corrupt-1"]);

		h.label = "scratchpad";
		await loadNotesData(); // recovery already drained: no event
		expect(h.toasts).toEqual(["recovered notes.json.corrupt-1"]);
	});

	it("an event from a child reaches main once main is listening", async () => {
		await initNotesSync(); // main
		h.recovered = [{ label: "notes", backup: "C:\\data\\notes.json.corrupt-2" }];
		h.label = "scratchpad";
		await loadNotesData();
		// the child's own toast, plus main's toast for the (async) event
		await vi.waitFor(() => expect(h.toasts).toHaveLength(2));
		expect(new Set(h.toasts)).toEqual(new Set(["recovered notes.json.corrupt-2"]));
	});
});
