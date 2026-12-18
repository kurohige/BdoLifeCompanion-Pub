/**
 * Test helper: several app windows over one notes file.
 *
 * Each window is a separate copy of the real `stores/notes.ts` (module registry
 * reset), like each webview in the app. Rust, the event bus and the disk are
 * faked with delays, on vitest fake timers. `notes-changed` is not buffered:
 * only windows already listening hear it.
 */

import { vi } from "vitest";
import { get } from "svelte/store";
import type { Note, NoteCategory, NotesData } from "$lib/models/notes";

export type NotesStoreModule = typeof import("./notes");
export type PendingSavesModule = typeof import("$lib/services/pending-saves");

export interface TestWindow {
	label: string;
	store: NotesStoreModule;
	pending: PendingSavesModule;
	notes(): Note[];
	note(id: string): Note | undefined;
	categories(): NoteCategory[];
	toasts: string[];
}

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const cat = (key: string, x: Partial<NoteCategory> = {}): NoteCategory => ({
	key, name: key, color: "amber", order: 0, created: 1, ...x,
});
export const note = (id: string, x: Record<string, unknown> = {}): Note =>
	({ id, type: "text", category_key: "c", pinned: false, title: id, tag: null, created: 1, updated: 1, body: "", ...x }) as Note;

export class NotesWorld {
	/** The file; null = no file. */
	disk: NotesData | null = null;
	revision = 0;
	/** Window label per accepted save, and how many were refused. */
	saves: string[] = [];
	refusals = 0;
	failLoads = 0;
	failSaves = 0;
	/** Refuse every save, whatever its revision (a broken backend). */
	refuseAll = false;
	recovered: { label: string; backup: string }[] = [];
	delay = { save: () => 10, event: () => 5, load: () => 5 };
	private listeners: { label: string; event: string; fn: (e: { payload: unknown }) => void }[] = [];

	constructor(notes: Note[] | null, categories: NoteCategory[] = [cat("c"), cat("k")]) {
		if (notes) this.disk = { schema_version: 2, categories: copy(categories), notes: copy(notes) };
	}

	saved(id: string): Note | undefined {
		return this.disk?.notes.find((n) => n.id === id);
	}

	private data(): NotesData {
		return copy(this.disk ?? { schema_version: 2, categories: [], notes: [] });
	}

	private emit(source: string): void {
		const payload = { source, revision: this.revision };
		for (const l of this.listeners) {
			if (l.event === "notes-changed") setTimeout(() => l.fn({ payload }), this.delay.event());
		}
	}

	/** Rust's `clear_all_data` with notes included. */
	clear(): void {
		this.disk = null;
		this.revision++;
	}

	private async invoke(label: string, cmd: string, args: any): Promise<unknown> {
		if (cmd === "take_recovered_files") return this.recovered.splice(0);
		if (cmd === "load_notes") {
			if (this.failLoads > 0) {
				this.failLoads--;
				throw "Failed to read notes";
			}
			const answer = { data: this.data(), revision: this.revision };
			await sleep(this.delay.load());
			return answer;
		}
		if (cmd === "save_notes") {
			await sleep(this.delay.save());
			if (this.failSaves > 0) {
				this.failSaves--;
				throw "Failed to write notes";
			}
			if (this.refuseAll || args.baseRevision !== this.revision) {
				this.refusals++;
				return { saved: false, revision: this.revision, data: this.data() };
			}
			this.disk = copy(args.data);
			this.revision++;
			this.saves.push(label);
			this.emit(label);
			return { saved: true, revision: this.revision };
		}
		throw new Error(`unexpected command ${cmd}`);
	}

	/** Open a window: subscribe, then load (what the app's routes do). */
	async open(label: string): Promise<TestWindow> {
		vi.resetModules();
		const toasts: string[] = [];
		vi.doMock("$lib/stores/toast", () => ({ showToast: (t: string) => toasts.push(t) }));
		vi.doMock("$lib/paraglide/messages", () => ({
			m: { toast_notes_recovered: () => "recovered", toast_notes_load_failed: () => "load failed" },
		}));
		vi.doMock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: unknown) => this.invoke(label, cmd, args) }));
		vi.doMock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label }) }));
		vi.doMock("@tauri-apps/api/event", () => ({
			emit: async () => undefined,
			listen: async (event: string, fn: (e: { payload: unknown }) => void) => {
				this.listeners.push({ label, event, fn });
				return () => undefined;
			},
		}));
		const pending = await import("$lib/services/pending-saves");
		const store = await import("./notes");
		await store.initNotesSync();
		const loading = store.loadNotesData();
		await vi.advanceTimersByTimeAsync(50);
		await loading;
		return {
			label,
			store,
			pending,
			toasts,
			notes: () => get(store.notesStore),
			note: (id) => get(store.notesStore).find((n) => n.id === id),
			categories: () => get(store.noteCategoriesStore),
		};
	}
}

export const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
