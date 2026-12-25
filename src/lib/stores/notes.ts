/**
 * Notes (Codex Library) store.
 *
 * Owns:
 *   - notesStore: all notes
 *   - noteCategoriesStore: all categories
 *   - UI-only stores for panel open/active filter/capture-bound category/search
 *
 * Persistence: single `notes.json` via `load_notes` / `save_notes` Rust commands.
 * Writes are debounced 300ms (matches the bartering-routes pattern). Mutations
 * touch the store first (optimistic UI) then schedule a save. Several windows
 * share the file: see "persistence" below for how their changes are merged.
 *
 * Design: docs/archive/features/NOTES_SIDETAB_DESIGN.md
 */

import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import type {
	Note,
	NoteCategory,
	NoteCategoryKey,
	NoteRepeat,
	NotesData,
	StickyColor,
	ReminderNote,
} from "$lib/models/notes";
import {
	NOTES_SCHEMA_VERSION,
	MAX_CATEGORIES,
	MAX_TITLE_LEN,
	MAX_CATEGORY_NAME_LEN,
	MAX_TODO_ITEMS,
} from "$lib/models/notes";
import { STICKY_COLOR_KEYS, nextStickyColor } from "$lib/utils/sticky-colors";
import { newId } from "$lib/utils/note-parser";
import { occurrencesAround, repeatOf, repeatStep } from "$lib/utils/note-repeat";
import { mergeDraft, mergeNotes, rehomeNotes, sameNotes, type NotesSnapshot } from "$lib/services/notes-merge";
import { registerPendingSave, clearPendingSave } from "$lib/services/pending-saves";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { showToast } from "$lib/stores/toast";
import { showSaveFailure, pendingSaveLabel, listenForSaveFailures, tellWhenSlow } from "$lib/services/save-failure";
import { m } from "$lib/paraglide/messages";

const GUARD_KEY = "notes";

// ─────────── persisted stores ───────────

export const notesStore = writable<Note[]>([]);
export const noteCategoriesStore = writable<NoteCategory[]>([]);
/**
 * What is typed in the "Write a note..." box and not entered yet. One text for
 * the docked and the detached pad, kept in notes.json. Set it with `setNotesDraft`.
 */
export const notesDraftStore = writable<string>("");
export const notesLoadingStore = writable<boolean>(true);
/** Epoch ms of the last successful notes save — drives "Saved Ns ago". */
export const notesLastSavedStore = writable<number | null>(null);

// ─────────── ui-only stores (not persisted) ───────────

/**
 * Which category the Scratchpad composer creates notes under. Always defined —
 * seeded to the first category on load.
 */
export const notesCaptureCategoryStore = writable<NoteCategoryKey>("");

// ─────────── persistence ───────────
//
// Each window (main, detached scratchpad, note editor) holds a whole copy of
// notes.json. `base` is the notes this window last read or wrote, `revision`
// the file version they came from. A change not saved yet is the difference
// between the stores and `base`, not "a timer is running".
//
// Rust refuses a save based on an older revision and returns the newer notes.
// The window merges its changes into them (services/notes-merge.ts) and saves
// again; a reload after another window's save merges the same way. So neither
// a save nor a reload can undo a change made elsewhere.
// Design: docs/superpowers/specs/2026-12-15-notes-merge-design.md

const PENDING_KEY = "notes";
const SAVE_DEBOUNCE_MS = 300;
/** Each refusal needs another window's save in between, so one or two is normal. */
const MAX_REFUSALS = 5;

interface LoadNotesResult {
	data: NotesData;
	revision: number;
}
interface SaveNotesResult {
	saved: boolean;
	revision: number;
	/** Only when refused: what the file holds now. */
	data?: NotesData;
}

/** Everything notes.json holds. `sameNotes` and `mergeNotes` leave the draft out. */
interface NotesFile extends NotesSnapshot {
	draft: string;
}

let saveTimeout: ReturnType<typeof setTimeout> | null = null;
/** Null until the first load. */
let base: NotesFile | null = null;
let revision = -1;
/** Starter categories were made here and are not in the file yet. */
let seedsUnsaved = false;
/** The user was told the last save failed; set again after a save worked. */
let failureShown = false;

/** What this window shows. The stores are only ever replaced, never mutated. */
function currentNotes(): NotesFile {
	return { categories: get(noteCategoriesStore), notes: get(notesStore), draft: get(notesDraftStore) };
}

function hasUnsavedNotes(): boolean {
	return base !== null && (seedsUnsaved || get(notesDraftStore) !== base.draft || !sameNotes(currentNotes(), base));
}

// Reads and writes run one at a time, in the order asked for: an answer is
// always merged against the `base` it was asked with.
let lastTask: Promise<void> = Promise.resolve();

function inTurn(task: () => Promise<void>): Promise<void> {
	const run = lastTask.then(task);
	lastTask = run.catch(() => undefined);
	return run;
}

function cancelSaveTimer(): void {
	if (saveTimeout) {
		clearTimeout(saveTimeout);
		saveTimeout = null;
	}
}

function scheduleSave(): void {
	cancelSaveTimer();
	saveTimeout = setTimeout(() => {
		saveTimeout = null;
		// saveUntilClean already logged and told the user.
		inTurn(saveUntilClean).catch(() => undefined);
	}, SAVE_DEBOUNCE_MS);
	registerUnsaved();
}

/**
 * Goes up with every change the USER makes in this window, saved or not. A
 * retry, a reload, a merge and a reminder that fires are not changes by the
 * user: a warning about unsaved text must not come back for them (app-exit.ts).
 */
export const noteEditsStore = writable(0);

/** The user changed something here. The note editor calls it for text still in its fields. */
export function countNoteEdit(): void {
	noteEditsStore.update((n) => n + 1);
}

/** Every change by the user to a note or category ends here. */
function saveEdit(): void {
	countNoteEdit();
	scheduleSave();
}

/**
 * The text in the "Write a note..." box changed; "" when it was entered or
 * emptied. Saved like a note, but not counted as one: when it cannot be saved
 * it does not hold a window or the app open, so it must not warn either.
 */
export function setNotesDraft(text: string): void {
	if (text === get(notesDraftStore)) return;
	notesDraftStore.set(text);
	scheduleSave();
}

/**
 * Tell the exit path and the backup (flushPendingSaves) that this window owes a
 * write. Stays registered until the change is on disk (saveUntilClean clears
 * it), not just until the timer runs, so they also wait for a save on its way
 * and retry a failed one.
 */
function registerUnsaved(): void {
	registerPendingSave(PENDING_KEY, flushNotesNow, undefined, discardUnsavedNotes);
}

/**
 * "Clear All Data" with notes: forget the changes not saved yet. Cancelling
 * the timer is not enough, the next save would send them.
 */
function discardUnsavedNotes(): void {
	cancelSaveTimer();
	failureShown = false;
	if (base === null) return;
	noteCategoriesStore.set(base.categories);
	notesStore.set(base.notes);
	notesDraftStore.set(base.draft);
}

/**
 * Does this window hold a note change the user made that is not in the file?
 * Starter categories waiting to be written do not count: nobody typed them. Nor
 * does text that was not entered (setNotesDraft).
 */
export function hasUnsavedNoteEdits(): boolean {
	return base !== null && !sameNotes(currentNotes(), base);
}

/**
 * "Close without saving" (services/window-close.ts): forget the changes not
 * saved yet and the write owed for them, also when that write is running right
 * now and so is not in the registry. Nothing writes or reports them later.
 */
export function dropUnsavedNoteEdits(): void {
	discardUnsavedNotes();
	clearPendingSave(PENDING_KEY);
}

/**
 * Save until this window has nothing the file lacks. Throws when a save fails
 * or is refused too often; the change then stays waiting and goes with the
 * next edit, reload or flush. Runs inside `inTurn`.
 */
async function saveUntilClean(): Promise<void> {
	try {
		await saveLoop();
	} catch (e) {
		// Dropped while the write ran: nothing is owed, so nothing failed.
		if (!hasUnsavedNotes()) return;
		reportSaveFailure(e);
		throw e;
	}
	failureShown = false;
}

/** Tell the user once per run of failures; the edit stays waiting and registered. */
function reportSaveFailure(e: unknown): void {
	console.error("Failed to save notes:", e);
	if (failureShown) return;
	failureShown = true;
	showSaveFailure(m.toast_save_failed({ label: pendingSaveLabel(PENDING_KEY) }), PENDING_KEY);
}

async function saveLoop(): Promise<void> {
	let refusals = 0;
	while (hasUnsavedNotes()) {
		if (savesBlocked(GUARD_KEY)) {
			// The first load failed, so the stores hold a fallback that must not
			// overwrite the file. Try the read again: it merges the edits made
			// since into the real notes and lifts the block.
			await readNotes();
			if (savesBlocked(GUARD_KEY)) throw new Error("the notes file still cannot be read");
			continue;
		}
		const sent = currentNotes();
		const data: NotesData = { schema_version: NOTES_SCHEMA_VERSION, ...sent, draft: sent.draft || undefined };
		const result = await tellWhenSlow(PENDING_KEY, () =>
			invoke<SaveNotesResult>("save_notes", { data, baseRevision: revision }),
		);
		if (result.saved) {
			base = sent;
			revision = result.revision;
			seedsUnsaved = false;
			notesLastSavedStore.set(Date.now());
			continue; // an edit made while the save ran still has to go
		}
		// Another window saved first. Nothing was written.
		adopt(readSnapshot(result.data), result.revision);
		if (++refusals >= MAX_REFUSALS) throw new Error(`notes save refused ${refusals} times`);
	}
	clearPendingSave(PENDING_KEY);
}

async function flushNotesNow(): Promise<void> {
	cancelSaveTimer();
	await inTurn(saveUntilClean);
}

function readSnapshot(data: NotesData | undefined): NotesFile {
	return {
		categories: Array.isArray(data?.categories) ? data.categories : [],
		notes: Array.isArray(data?.notes) ? data.notes : [],
		draft: data?.draft ?? "",
	};
}

/**
 * Take the file's notes into the stores, with this window's unsaved changes on
 * top. Synchronous on purpose: it reads the stores as they are now, so an edit
 * made while the read was running is part of the merge.
 */
function adopt(theirs: NotesFile, theirRevision: number): void {
	const mine = currentNotes();
	let merged: NotesSnapshot = base ? mergeNotes(base, mine, theirs) : theirs;
	notesDraftStore.set(base ? mergeDraft(base.draft, mine.draft, theirs.draft) : theirs.draft);
	base = theirs;
	revision = theirRevision;
	seedsUnsaved = false;
	if (merged.categories.length === 0) {
		// A fresh install or a cleared file. The seeds count as `base`, so if
		// another window seeds first its set replaces this one, not joins it.
		const seeds = seedDefaultCategories();
		const gone = mine.categories.map((c) => c.key);
		merged = { categories: seeds, notes: rehomeNotes(merged.notes, seeds, gone) };
		base = { ...theirs, categories: seeds };
		seedsUnsaved = true;
	}
	noteCategoriesStore.set(merged.categories);
	notesStore.set(merged.notes);
	if (!merged.categories.some((c) => c.key === get(notesCaptureCategoryStore))) {
		notesCaptureCategoryStore.set(merged.categories[0].key);
	}
}

// ─────────── cross-window sync (main app ↔ scratchpad ↔ note editor) ───────────
// Rust emits `notes-changed` with the new revision after every accepted save;
// the other windows read the file and merge.

async function emitNotesRecovered(file: string): Promise<void> {
	const { emit } = await import("@tauri-apps/api/event");
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	await emit("notes-recovered", { source: getCurrentWindow().label, file });
}

/**
 * Subscribe this window to notes saves made by the other window. Tauri does
 * not buffer events for a listener that is not registered yet, so the scratchpad
 * and note editor call this BEFORE their first `loadNotesData`: a save that
 * lands during the startup read re-triggers a read instead of being lost.
 * (The main window loads first and spawns those windows afterwards.)
 */
export async function initNotesSync(): Promise<void> {
	const { listen } = await import("@tauri-apps/api/event");
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	const myLabel = getCurrentWindow().label;
	if (myLabel === "main") await listenForSaveFailures();
	// A scratchpad or note editor that loaded a damaged file first took the
	// notice; show it where toasts are drawn (the main window).
	await listen<{ source: string; file: string }>("notes-recovered", (e) => {
		if (e.payload?.source !== myLabel && myLabel === "main") {
			showToast(m.toast_notes_recovered({ file: e.payload.file }), "error", 12000);
		}
	});
	await listen<{ source: string; revision: number }>("notes-changed", (e) => {
		if (!e.payload || e.payload.source === myLabel) return;
		const theirRevision = e.payload.revision;
		// Checked when its turn comes: a refused save may have brought this
		// window up to date already.
		inTurn(async () => {
			if (theirRevision > revision) await readNotes();
		}).catch((err) => console.error("Failed to reload notes after sync:", err));
	});
}

/**
 * Write what this window has not saved yet, now, and wait for a save already
 * on its way. Called from the close and exit paths and before the note editor
 * opens. Writes nothing when there is nothing to save.
 */
export async function flushNotes(): Promise<void> {
	try {
		await flushNotesNow();
	} catch (e) {
		console.error("Failed to flush notes:", e);
	}
}

/**
 * Seed the default category set on a fresh install. English defaults — user
 * renames inline. Once seeded, names are stored literally (don't re-translate
 * on locale change).
 */
function seedDefaultCategories(): NoteCategory[] {
	const now = Date.now();
	const seeds: { name: string; color: StickyColor }[] = [
		{ name: "Bosses", color: "amber" },
		{ name: "Bartering", color: "violet" },
		{ name: "Crafting", color: "cyan" },
		{ name: "Reminders", color: "rose" },
		{ name: "Dailies", color: "lime" },
		{ name: "General", color: "slate" },
	];
	return seeds.map((s, i) => ({
		key: newId(),
		name: s.name,
		color: s.color,
		order: i,
		created: now + i,
	}));
}

/**
 * Read notes.json into the stores. Resolves once every read asked for
 * meanwhile is done too (a `notes-changed` that lands during the startup
 * read), so the stores are on the newest file when the caller goes on.
 */
export async function loadNotesData(): Promise<void> {
	inTurn(readNotes).catch((e) => console.error("Failed to save starter categories:", e));
	let waited: Promise<void>;
	do {
		waited = lastTask;
		await waited;
	} while (waited !== lastTask);
}

/** One read, merged into the stores. Runs inside `inTurn`. */
async function readNotes(): Promise<void> {
	notesLoadingStore.set(true);
	try {
		const result = await loadFile<LoadNotesResult>("notes", "load_notes");
		// Rust moves an unparseable file aside and hands back an empty set. Ask
		// whether that happened: the empty set must not be saved as if it were
		// the user's notes, and the user must be told where the old file went.
		const recovered = await invoke<{ label: string; backup: string }[]>(
			"take_recovered_files",
			{ label: "notes" },
		).catch(() => []);
		adopt(readSnapshot(result.data), result.revision);
		allowSaves(GUARD_KEY);
		if (recovered.length > 0) {
			// The unreadable file is safe under its new name; no seed save, so
			// nothing writes until the user edits.
			seedsUnsaved = false;
			const backup = recovered[recovered.length - 1].backup;
			const file = backup.split(/[\\/]/).pop() ?? backup;
			showToast(m.toast_notes_recovered({ file }), "error", 12000);
			// Only the window that loads first drains the notice, and only the
			// main window draws toasts: tell the others.
			emitNotesRecovered(file).catch(() => undefined);
		}
	} catch (e) {
		console.error("Failed to load notes:", e);
		// A later reload failed: keep the notes on screen. The next save is
		// refused if the file has moved on, and merges then.
		if (base !== null) return;
		const seeds = seedDefaultCategories();
		base = { categories: seeds, notes: [], draft: "" };
		noteCategoriesStore.set(seeds);
		notesStore.set([]);
		notesCaptureCategoryStore.set(seeds[0]?.key ?? "");
		// The file is still on disk, unread. Do not let the fallback overwrite it.
		blockSaves(GUARD_KEY);
		showToast(m.toast_notes_load_failed(), "error", 12000);
	} finally {
		notesLoadingStore.set(false);
	}
	if (seedsUnsaved) {
		// Starter categories go to the file at once, so the next launch finds it
		// populated. Outside the try: a failed save is not a failed load.
		registerUnsaved();
		await saveUntilClean();
	} else if (hasUnsavedNotes() && !saveTimeout) {
		// A change whose own save failed earlier goes with this reload.
		scheduleSave();
	}
}

/**
 * "Clear All Data" deleted notes.json: forget what was not saved yet, then
 * reload so the (now missing) file seeds fresh categories. Saving those tells
 * the other windows, which drop their notes when they merge.
 */
export async function resetNotesAfterClear(): Promise<void> {
	discardUnsavedNotes();
	clearPendingSave(PENDING_KEY);
	await loadNotesData();
}

// ─────────── category mutations ───────────

export function addCategory(rawName: string): NoteCategory | null {
	const cats = get(noteCategoriesStore);
	if (cats.length >= MAX_CATEGORIES) return null;
	const name = (rawName.trim() || "New category").slice(0, MAX_CATEGORY_NAME_LEN);
	const usedColors = cats.map((c) => c.color);
	const color = nextStickyColor(usedColors);
	const cat: NoteCategory = {
		key: newId(),
		name,
		color,
		order: cats.length,
		created: Date.now(),
	};
	noteCategoriesStore.set([...cats, cat]);
	saveEdit();
	return cat;
}

export function renameCategory(key: NoteCategoryKey, rawName: string): void {
	const name = rawName.trim().slice(0, MAX_CATEGORY_NAME_LEN);
	if (!name) return;
	noteCategoriesStore.update((cats) =>
		cats.map((c) => (c.key === key ? { ...c, name } : c)),
	);
	saveEdit();
}

export function recolorCategory(key: NoteCategoryKey, color: StickyColor): void {
	if (!STICKY_COLOR_KEYS.includes(color)) return;
	noteCategoriesStore.update((cats) =>
		cats.map((c) => (c.key === key ? { ...c, color } : c)),
	);
	saveEdit();
}

/**
 * Delete a category and all its notes. The UI must prevent deleting the last
 * category (we silently no-op here). If the deleted category was active or
 * bound to capture, fall back to the first remaining category.
 */
export function deleteCategory(key: NoteCategoryKey): void {
	const cats = get(noteCategoriesStore);
	if (cats.length <= 1) return;
	const remaining = cats.filter((c) => c.key !== key);
	noteCategoriesStore.set(remaining);
	notesStore.update((ns) => ns.filter((n) => n.category_key !== key));
	if (get(notesCaptureCategoryStore) === key) {
		notesCaptureCategoryStore.set(remaining[0]?.key ?? "");
	}
	saveEdit();
}

// ─────────── note mutations ───────────

export function addNote(note: Note): void {
	notesStore.update((ns) => [note, ...ns]);
	saveEdit();
}

function patchNote(id: string, patch: Partial<Note>): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== id) return n;
			// Spread patch onto n, force updated, keep type from n (patch can't change type).
			return { ...n, ...patch, type: n.type, updated: Date.now() } as Note;
		}),
	);
}

export function updateNote(id: string, patch: Partial<Note>): void {
	patchNote(id, patch);
	saveEdit();
}

/**
 * The note editor hands over what was typed a moment ago. The typing itself was
 * counted (countNoteEdit), so this is not one more change by the user.
 */
export function writeNoteDraft(id: string, patch: Partial<Note>): void {
	patchNote(id, patch);
	scheduleSave();
}

export function deleteNote(id: string): void {
	notesStore.update((ns) => ns.filter((n) => n.id !== id));
	saveEdit();
}

export function togglePinNote(id: string): void {
	notesStore.update((ns) =>
		ns.map((n) => (n.id === id ? ({ ...n, pinned: !n.pinned, updated: Date.now() } as Note) : n)),
	);
	saveEdit();
}

// ─────────── checklist item mutations ───────────
//
// Schema v2: these guard on the FIELD, not on `type`. They used to open with
// `n.type !== "todo"`, which meant the moment a text note carried `items` all
// four no-oped silently — the checkbox did nothing, with no error anywhere.

/** True when this note actually carries a checklist. */
function hasItems(n: Note): boolean {
	return Array.isArray(n.items);
}

export function toggleTodoItem(noteId: string, itemIndex: number): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId || !hasItems(n)) return n;
			const items = n.items!.map((it, i) => (i === itemIndex ? { ...it, d: !it.d } : it));
			return { ...n, items, updated: Date.now() } as Note;
		}),
	);
	saveEdit();
}

/** Edit the text of a single checklist item in-place. */
export function setTodoItemText(noteId: string, itemIndex: number, text: string): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId || !hasItems(n)) return n;
			const items = n.items!.map((it, i) => (i === itemIndex ? { ...it, t: text } : it));
			return { ...n, items, updated: Date.now() } as Note;
		}),
	);
	saveEdit();
}

/**
 * Append an item. Trimmed; no-op on empty input or at the cap. Unlike its
 * siblings this one may CREATE the array — a note gains a checklist here.
 */
export function addTodoItem(noteId: string, text: string): void {
	const trimmed = text.trim();
	if (!trimmed) return;
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId) return n;
			const items = Array.isArray(n.items) ? n.items : [];
			if (items.length >= MAX_TODO_ITEMS) return n;
			return {
				...n,
				items: [...items, { t: trimmed, d: false }],
				updated: Date.now(),
			} as Note;
		}),
	);
	saveEdit();
}

/** Remove a single item by index. */
export function removeTodoItem(noteId: string, itemIndex: number): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId || !hasItems(n)) return n;
			const items = n.items!.filter((_, i) => i !== itemIndex);
			return { ...n, items, updated: Date.now() } as Note;
		}),
	);
	saveEdit();
}

/**
 * Insert a blank item after `afterIndex` (-1 prepends). Enter inside the
 * checklist needs this: `addTodoItem` appends and rejects empty text, so it
 * cannot open a new row in the middle of a run.
 */
export function insertTodoItem(noteId: string, afterIndex: number): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId) return n;
			const items = Array.isArray(n.items) ? n.items : [];
			if (items.length >= MAX_TODO_ITEMS) return n;
			const at = Math.min(Math.max(afterIndex + 1, 0), items.length);
			const next = [...items.slice(0, at), { t: "", d: false }, ...items.slice(at)];
			return { ...n, items: next, updated: Date.now() } as Note;
		}),
	);
	saveEdit();
}

/** Move one item within the checklist (drag-to-reorder by the ⠿ handle). */
export function moveTodoItem(noteId: string, from: number, to: number): void {
	notesStore.update((ns) =>
		ns.map((n) => {
			if (n.id !== noteId || !hasItems(n)) return n;
			const items = [...n.items!];
			if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return n;
			const [moved] = items.splice(from, 1);
			items.splice(to, 0, moved);
			return { ...n, items, updated: Date.now() } as Note;
		}),
	);
	saveEdit();
}

/**
 * Replace a note's title. Trims + clamps to MAX_TITLE_LEN.
 *
 * Deliberately refuses an empty title: quick capture depends on never writing
 * one. The editor, where the title IS clearable, calls `updateNote` directly
 * and clamps itself — do not "fix" this to allow empty.
 */
export function setNoteTitle(id: string, title: string): void {
	const trimmed = title.trim().slice(0, MAX_TITLE_LEN);
	if (!trimmed) return;
	updateNote(id, { title: trimmed } as Partial<Note>);
}

// ─────────── section add/remove (schema v2) ───────────
//
// A note GAINS a section; it never converts from one type to another (updateNote
// keeps `type` for exactly that reason). Section existence is the presence of
// the field: `items === undefined` means no checklist, `when === undefined`
// means no reminder. An empty array or a null `when` means the section is there
// with nothing in it yet.

/** Give a note a checklist with one empty item (rule 4.5). */
export function addChecklistSection(noteId: string): void {
	updateNote(noteId, { items: [{ t: "", d: false }] } as Partial<Note>);
}

/** Take the whole checklist away, items and all. */
export function removeChecklistSection(noteId: string): void {
	updateNote(noteId, { items: undefined } as Partial<Note>);
}

/** Give a note a reminder section with no time set yet (rule 4.10). */
export function addReminderSection(noteId: string): void {
	updateNote(noteId, { when: null, fired: false } as Partial<Note>);
}

/** Take the reminder away — the latch and the repeat go with it. */
export function removeReminderSection(noteId: string): void {
	updateNote(noteId, { when: undefined, fired: undefined, repeat: undefined } as Partial<Note>);
}

/**
 * Set (or clear) a reminder's time. Always resets `fired`: the tick loop latches
 * it permanently and nothing else clears it, so without this a re-timed reminder
 * would never fire again.
 */
export function setNoteWhen(noteId: string, when: number | null): void {
	updateNote(noteId, { when, fired: false } as Partial<Note>);
}

/**
 * Make a reminder come back every day or week, or once only (null). A time
 * already past moves to its next occurrence at once: turning repeat on must not
 * ring for it.
 */
export function setNoteRepeat(noteId: string, repeat: NoteRepeat | null): void {
	const when = get(notesStore).find((n) => n.id === noteId)?.when;
	const patch: Partial<Note> = { repeat: repeat ?? undefined };
	if (repeat && when != null && when <= Date.now()) {
		patch.when = occurrencesAround(when, repeat, Date.now()).next;
		patch.fired = false;
	}
	updateNote(noteId, patch);
}

// ─────────── reminder firing (tick loop) ───────────

let reminderInterval: ReturnType<typeof setInterval> | null = null;
type ReminderFireCallback = (note: ReminderNote, observedMs: number, startup: boolean) => void;
let reminderFireCallback: ReminderFireCallback | null = null;

/**
 * Register the callback that fires when a reminder's `when` time arrives.
 * Caller (page-level) wires this to toast + sound. We expose a callback rather
 * than importing toast/audio here to keep the store layer free of UI deps.
 */
export function setReminderFireCallback(cb: ReminderFireCallback | null): void {
	reminderFireCallback = cb;
}

export function startReminderTick(): void {
	if (reminderInterval) return;
	const tick = (startup: boolean) => {
		const now = Date.now();
		const changed = new Map<string, Partial<Note>>();
		const all = get(notesStore);
		// Schema v2: fire on the FIELD, not on `type`. Guarding on
		// `type === "reminder"` meant a reminder added to a text note never
		// fired — silently, with nothing in the console.
		for (const n of all) {
			if (n.when == null) continue;
			if (n.when > now) continue;
			const repeat = repeatOf(n);
			if (repeat) {
				const step = repeatStep(n.when, n.fired === true, repeat, now);
				if (!step) continue;
				changed.set(n.id, { when: step.when, fired: step.kind === "ring" });
				if (step.kind === "ring") reminderFireCallback?.({ ...n, when: step.when } as ReminderNote, now, startup);
				continue;
			}
			if (n.fired) continue;
			changed.set(n.id, { fired: true });
			reminderFireCallback?.(n as ReminderNote, now, startup);
		}
		if (changed.size > 0) {
			notesStore.update((ns) =>
				ns.map((n) => (changed.has(n.id) ? ({ ...n, ...changed.get(n.id) } as Note) : n)),
			);
			scheduleSave();
		}
	};
	// Run once immediately so reminders past-due at app start fire on the next
	// frame, not 30s in.
	tick(true);
	reminderInterval = setInterval(() => tick(false), 30_000);
}

export function stopReminderTick(): void {
	if (reminderInterval) {
		clearInterval(reminderInterval);
		reminderInterval = null;
	}
}
