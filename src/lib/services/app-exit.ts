/**
 * App exit — every way of quitting runs the same flush, once, then exits.
 *
 * The window is frameless, so the title bar's ✕ is the normal way out. It used
 * to call `exit(0)` straight away (that dates from the first build, when the
 * main window's close handler did not flush anything yet). `exit` ends the
 * process through `RunEvent::ExitRequested`; it never fires the window's
 * CloseRequested, so the close handler's flushes never ran on ✕: settings,
 * notes, window bounds and every debounced store write inside its timer were
 * lost, and the child windows died without flushing.
 *
 * Now ✕ and the OS close (Alt+F4, taskbar) both land in `shutdownApp()`:
 *   1. the main window's own task (`exitTask` below, set by +page.svelte, or by
 *      +error.svelte when the page is gone): capture the window state, ask the
 *      child windows to flush and wait for them, flush every pending store
 *      write, settings, notes and the loot session, and take the child windows
 *      down without their re-attach side effects;
 *   2. `exit(0)`, which also ends the process if some other window (the loot
 *      picker) is still around — the reason exit was used in the first place
 *      still holds: closing the main window alone must not leave a process.
 * A second call while one is running returns the same promise, and the whole
 * task is capped so a hung write cannot keep the app from quitting.
 *
 * Before any of that, every window says whether its notes are on disk. When one
 * is not (the save failed, or did not return in time) the first press keeps the
 * app open, untouched, and says so; the next press quits whatever happens
 * (owner, 2026-12-16). Only a note does this, no other data. Text the user
 * writes after the warning gets a warning of its own, so it is two presses with
 * nothing written between them that always quit.
 *
 * Windows shutting down or signing out does not come through here: it ends the
 * process without a close request. session-end.ts saves then, with the backup
 * flush below, and never warns.
 */

import { getCurrentWindow } from "@tauri-apps/api/window";
import { exit } from "@tauri-apps/plugin-process";

import { flushPendingSaves } from "./pending-saves";
import { clearQuitWarning, showQuitWarning } from "./save-failure";
import { notesSaveIsStuck, onNextNoteEdit, saveNotes, whenNotesSaved, within } from "./unsaved-notes";
import { releaseNoteEditorForExit, saveNoteEditorBoundsNow, teardownNoteEditorForExit } from "./note-window";
import { releaseScratchpadWindowForExit, teardownScratchpadWindowForExit } from "./scratchpad-window";
import { flushSettings } from "$lib/stores/settings";
import { flushNotes } from "$lib/stores/notes";

export const EXIT_FLUSH_EVENT = "app-exit-flush";
export const EXIT_FLUSHED_EVENT = "app-exit-flushed";

const MAIN_LABEL = "main";
/** Child windows that hold their own stores and must flush before exit. */
const CHILD_LABELS = ["scratchpad", "note-editor"] as const;
const CHILD_FLUSH_TIMEOUT_MS = 1500;
/** The question about the notes and the exit task together. */
const SHUTDOWN_TIMEOUT_MS = 5000;
/**
 * How long a window may try to save its notes before they count as not saved.
 * A save takes a few ms; a little under the wait for a child window, so its
 * answer still arrives.
 */
const QUIT_SAVE_LIMIT_MS = 1200;
/** A press this soon after the warning came up is the second half of a double click. */
const DOUBLE_PRESS_MS = 600;

/** "Are your notes on disk?" (asked before quitting), its answer, and "now they are". */
export const NOTES_CHECK_EVENT = "quit-notes-check";
export const NOTES_CHECKED_EVENT = "quit-notes-checked";
export const NOTES_SAVED_EVENT = "quit-notes-saved";
/** "The user was warned", and a child's "something was written here since". */
export const QUIT_WARNED_EVENT = "quit-warned";
export const NOTES_EDITED_EVENT = "quit-notes-edited";

/**
 * Backup flush: the same ask-and-answer as the exit flush, but it only writes.
 * It never closes, releases or re-attaches a window. The answer carries the
 * request id (a late answer from an earlier request must not count) and the
 * pending-save keys that failed.
 */
export const BACKUP_FLUSH_EVENT = "backup-flush";
export const BACKUP_FLUSHED_EVENT = "backup-flushed";
/**
 * Longer than the exit's 1.5 s: the user is waiting on a button, not on a
 * closing window, and a child may be inside a notes save. A window that is
 * slower than this is treated as "not saved", so too short a limit only costs
 * a retry, while too long a limit only costs a wait.
 */
export const BACKUP_CHILD_TIMEOUT_MS = 4000;

interface ChildRequest {
	requestId: string;
}
interface ChildAnswer {
	requestId: string;
	label: string;
}
export type BackupFlushRequest = ChildRequest;
export interface BackupFlushAnswer extends ChildAnswer {
	failed: string[];
}
interface NotesCheckAnswer extends ChildAnswer {
	saved: boolean;
}
export interface ChildBackupResult {
	/** Pending-save keys the child windows could not write. */
	failed: string[];
	/** Labels of open child windows that did not answer in time. */
	silent: string[];
}

let requestCounter = 0;

let shutdownTask: (() => Promise<void>) | null = null;
let shuttingDown: Promise<void> | null = null;

/** The main window registers what it must save before the process ends. */
export function setShutdownTask(task: (() => Promise<void>) | null): void {
	shutdownTask = task;
}

/**
 * What the main window saves before the process ends, in order. `own` is what
 * only the page itself can save; the error page has neither.
 * Each step has its own try/catch: one failure costs that step only, the later
 * flushes still run.
 */
export async function exitTask(own: { windowState?: () => Promise<unknown>; loot?: () => Promise<unknown>; map?: () => Promise<void> } = {}): Promise<void> {
	const step = async (what: string, fn: (() => Promise<unknown>) | undefined) => {
		try {
			await fn?.();
		} catch (e) {
			console.error(`Exit step "${what}" failed:`, e);
		}
	};
	await step("window state", own.windowState);
	// Bounds of a pad/editor this window opened, then the listeners go, so the
	// destroys below have no re-attach side effects: scratchpad_detached and
	// note_editing_id survive, and both windows come back as they were on the
	// next launch.
	await step("release pad", releaseScratchpadWindowForExit);
	await step("release editor", releaseNoteEditorForExit);
	// The pad and the editor hold their own stores: they flush first, and their
	// changes reach this window before it writes its own.
	await step("child windows", flushChildWindows);
	await step("pending saves", flushPendingSaves);
	await step("settings", flushSettings);
	await step("notes", flushNotes);
	await step("loot session", own.loot);
	// Take the children down with the main window so the app doesn't linger as
	// an orphaned always-on-top pad.
	await step("teardown map", own.map);
	await step("teardown pad", teardownScratchpadWindowForExit);
	await step("teardown editor", teardownNoteEditorForExit);
}

function withTimeout(p: Promise<void>, ms: number, what: string): Promise<void> {
	return new Promise<void>((resolve) => {
		const t = setTimeout(() => {
			console.warn(`${what} did not finish in ${ms}ms; continuing.`);
			resolve();
		}, ms);
		p.then(
			() => {
				clearTimeout(t);
				resolve();
			},
			(e) => {
				clearTimeout(t);
				console.error(`${what} failed:`, e);
				resolve();
			},
		);
	});
}

/** Windows whose notes are not on disk, as far as the last question told. */
const owing = new Set<string>();
/** When the warning came up; null: the next quit asks first. */
let warnedAt: number | null = null;
/** Windows the user wrote in since that warning. */
const editedSince = new Set<string>();
let stopWaitingForEdit: () => void = () => undefined;
let deciding: Promise<void> | null = null;
let listeningToChildren: Promise<unknown> | null = null;
/** Child windows that did not answer the question: still starting, so there is nothing to wait for again. */
let silentChildren: string[] = [];

/**
 * The user asked to quit. Flush everything, exactly once, then end the process;
 * or, the first time a note cannot be saved, warn and stay.
 */
export function shutdownApp(): Promise<void> {
	if (shuttingDown) return shuttingDown;
	// Pressed again while the windows are still being asked: the same press.
	deciding ??= quitOrWarn().finally(() => (deciding = null));
	return deciding;
}

async function quitOrWarn(): Promise<void> {
	const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
	if (warnedAt !== null && Date.now() - warnedAt < DOUBLE_PRESS_MS) return;
	await forgetClosedWindows();
	// Warned, and nothing written since: no question, so nothing can stop it.
	const again = warnedAt !== null;
	if ((!again || editedSince.size > 0) && (await notesAreUnsaved())) {
		if (!again || [...editedSince].some((label) => owing.has(label))) return warn();
	}
	shuttingDown = runShutdown(deadline - Date.now());
	await shuttingDown;
}

/** Write this window's notes; true when they are on disk. Not knowing counts as not saved: it costs one more press, not a note. */
async function notesAreOnDisk(): Promise<boolean> {
	return (await saveNotes(notesSaveIsStuck() ? 0 : QUIT_SAVE_LIMIT_MS).catch(() => "failed")) === "saved";
}

/**
 * Ask this window and every child at the same time. Writes the notes, and
 * nothing else: nothing is released or closed, so the app can go on as it was.
 */
async function notesAreUnsaved(): Promise<boolean> {
	owing.clear();
	const children = (async () => {
		const { listen } = await import("@tauri-apps/api/event");
		listeningToChildren ??= Promise.all([
			listen<{ label: string }>(NOTES_SAVED_EVENT, (e) => notesSaved(e.payload?.label)),
			listen<{ label: string }>(NOTES_EDITED_EVENT, (e) => void editedSince.add(e.payload?.label)),
		]);
		await listeningToChildren;
		silentChildren = await askChildWindows<NotesCheckAnswer>(
			NOTES_CHECK_EVENT,
			NOTES_CHECKED_EVENT,
			CHILD_FLUSH_TIMEOUT_MS,
			(a) => {
				if (!a.saved) owing.add(a.label);
			},
		);
	})().catch((e) => {
		listeningToChildren = null;
		console.error("Could not ask the other windows about their notes:", e);
	});
	const mine = notesAreOnDisk();
	// The limit is only for a question that itself gets stuck.
	await within(children, CHILD_FLUSH_TIMEOUT_MS + 300);
	if (!(await mine)) {
		owing.add(MAIN_LABEL);
		whenNotesSaved(() => notesSaved(MAIN_LABEL));
	}
	return owing.size > 0;
}

async function warn(): Promise<void> {
	silentChildren = [];
	warnedAt = Date.now();
	editedSince.clear();
	stopWaitingForEdit();
	stopWaitingForEdit = onNextNoteEdit(() => editedSince.add(MAIN_LABEL));
	void import("@tauri-apps/api/event").then(({ emit }) => emit(QUIT_WARNED_EVENT)).catch(() => undefined);
	showQuitWarning();
	// Closed from the taskbar while minimized: the message must be seen.
	try {
		const win = getCurrentWindow();
		if (await win.isMinimized()) await win.unminimize();
	} catch (e) {
		console.warn("Could not bring the window back:", e);
	}
}

/**
 * The notes of one window are on disk, or their change is gone. After the last
 * one the warning is over, so a note that fails later gets its own. Time does
 * not end it: the user was told, and the next press must quit.
 */
function notesSaved(label: string): void {
	if (!owing.delete(label) || owing.size > 0 || warnedAt === null) return;
	warnedAt = null;
	clearQuitWarning();
}

/** A child window that went without saying so (a crash) owes nothing any more. */
async function forgetClosedWindows(): Promise<void> {
	if (warnedAt === null) return;
	await within(
		(async () => {
			const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
			for (const label of [...owing]) {
				if (label !== MAIN_LABEL && !(await WebviewWindow.getByLabel(label))) notesSaved(label);
			}
		})().catch(() => undefined),
		300,
	);
}

async function runShutdown(limitMs: number): Promise<void> {
	if (shutdownTask) await withTimeout(shutdownTask(), limitMs, "Exit flush");
	try {
		await exit(0);
	} catch (e) {
		console.error("exit(0) failed; destroying the main window instead:", e);
		// destroy, not close: close would re-enter the close handler, which
		// is waiting on this very promise.
		try {
			await getCurrentWindow().destroy();
		} catch (e2) {
			// Both ways out failed and the app is still up: forget the memoised
			// shutdown so the next close can try again.
			console.error("destroy() failed too; a later close will retry:", e2);
			shuttingDown = null;
		}
	}
}

/**
 * Main window: ask every open child window to flush, and wait until each has
 * answered or the timeout passes (a child still booting cannot answer).
 */
export async function flushChildWindows(): Promise<void> {
	const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
	const { listen, emit } = await import("@tauri-apps/api/event");
	const waiting = new Set<string>();
	for (const label of CHILD_LABELS) {
		if (silentChildren.includes(label)) continue;
		if (await WebviewWindow.getByLabel(label).catch(() => null)) waiting.add(label);
	}
	if (waiting.size === 0) return;

	let resolveAll: () => void = () => undefined;
	const allAnswered = new Promise<void>((r) => (resolveAll = r));
	// Listen before asking, or a fast child answers into the void.
	const unlisten = await listen<{ label: string }>(EXIT_FLUSHED_EVENT, (e) => {
		waiting.delete(e.payload?.label);
		if (waiting.size === 0) resolveAll();
	});
	try {
		await emit(EXIT_FLUSH_EVENT);
		await withTimeout(allAnswered, CHILD_FLUSH_TIMEOUT_MS, `Child window flush (${[...waiting].join(", ")})`);
	} finally {
		unlisten();
	}
}

/**
 * Everything a child window (detached pad, note editor) must write before it
 * goes: bounds of a window it opened, every pending store write (drafts
 * first), its changed settings keys and its notes.
 */
export async function flushThisWindowForExit(): Promise<void> {
	await releaseNoteEditorForExit();
	await releaseScratchpadWindowForExit();
	await flushPendingSaves();
	await flushSettings();
	await flushNotes();
}

/** Child window: answer the main window's exit flush request. */
export async function listenForExitFlush(): Promise<void> {
	const { listen, emit } = await import("@tauri-apps/api/event");
	const { getCurrentWebview } = await import("@tauri-apps/api/webview");
	const label = getCurrentWebview().label;
	// Same windows, same moment: also answer the backup's flush-only request and
	// the question about the notes.
	await listenForBackupFlush();
	await listenForNotesCheck();
	await listen(EXIT_FLUSH_EVENT, async () => {
		try {
			await flushThisWindowForExit();
		} catch (e) {
			console.error("Exit flush failed in", label, e);
		} finally {
			await emit(EXIT_FLUSHED_EVENT, { label }).catch(() => undefined);
		}
	});
}

/**
 * Main window: ask every open child window something and wait for each answer.
 * Only answers carrying this request's id count. Returns the windows that exist
 * but stayed silent. Nothing is closed or released.
 */
async function askChildWindows<A extends ChildAnswer>(
	askEvent: string,
	answerEvent: string,
	timeoutMs: number,
	onAnswer: (answer: A) => void,
): Promise<string[]> {
	const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
	const { listen, emit } = await import("@tauri-apps/api/event");
	const waiting = new Set<string>();
	for (const label of CHILD_LABELS) {
		if (await WebviewWindow.getByLabel(label).catch(() => null)) waiting.add(label);
	}
	if (waiting.size === 0) return [];

	const requestId = `${Date.now()}-${++requestCounter}`;
	let resolveAll: () => void = () => undefined;
	const allAnswered = new Promise<void>((r) => (resolveAll = r));
	// Listen before asking, or a fast child answers into the void.
	const unlisten = await listen<A>(answerEvent, (e) => {
		const a = e.payload;
		if (!a || a.requestId !== requestId || !waiting.has(a.label)) return;
		waiting.delete(a.label);
		onAnswer(a);
		if (waiting.size === 0) resolveAll();
	});
	let timer: ReturnType<typeof setTimeout> | null = null;
	try {
		await emit(askEvent, { requestId } satisfies ChildRequest);
		const timedOut = new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)));
		await Promise.race([allAnswered, timedOut]);
	} finally {
		if (timer) clearTimeout(timer);
		unlisten();
	}
	return [...waiting];
}

/**
 * Main window, backup: ask every open child window to write what it holds. A
 * window that stays silent is reported in `silent` (never read as success).
 */
export async function flushChildWindowsForBackup(timeoutMs: number = BACKUP_CHILD_TIMEOUT_MS): Promise<ChildBackupResult> {
	const failed = new Set<string>();
	const silent = await askChildWindows<BackupFlushAnswer>(BACKUP_FLUSH_EVENT, BACKUP_FLUSHED_EVENT, timeoutMs, (a) => {
		for (const k of a.failed ?? []) failed.add(k);
	});
	return { failed: [...failed], silent };
}

/**
 * Child window: answer "are your notes on disk?", say so when they are later,
 * and say once per warning that the user wrote something.
 */
async function listenForNotesCheck(): Promise<void> {
	const { listen, emit } = await import("@tauri-apps/api/event");
	const { getCurrentWebview } = await import("@tauri-apps/api/webview");
	const label = getCurrentWebview().label;
	await listen<ChildRequest>(NOTES_CHECK_EVENT, async (e) => {
		const requestId = e.payload?.requestId;
		if (!requestId) return;
		const saved = await notesAreOnDisk();
		await emit(NOTES_CHECKED_EVENT, { requestId, label, saved } satisfies NotesCheckAnswer).catch(() => undefined);
		if (!saved) whenNotesSaved(() => void emit(NOTES_SAVED_EVENT, { label }).catch(() => undefined));
	});
	// From the start too: the warning may be older than this window.
	let stop: () => void = () => undefined;
	const reportNextEdit = () => {
		stop();
		stop = onNextNoteEdit(() => void emit(NOTES_EDITED_EVENT, { label }).catch(() => undefined));
	};
	reportNextEdit();
	await listen(QUIT_WARNED_EVENT, reportNextEdit);
}

/** Child window: write everything pending (drafts first), close nothing. Returns the keys that failed. */
export async function flushThisWindowForBackup(): Promise<string[]> {
	// Position of an editor this window opened: it goes into the settings.
	await saveNoteEditorBoundsNow();
	return flushPendingSaves();
}

/** Child window: answer the main window's backup flush request. */
export async function listenForBackupFlush(): Promise<void> {
	const { listen, emit } = await import("@tauri-apps/api/event");
	const { getCurrentWebview } = await import("@tauri-apps/api/webview");
	const label = getCurrentWebview().label;
	await listen<BackupFlushRequest>(BACKUP_FLUSH_EVENT, async (e) => {
		const requestId = e.payload?.requestId;
		if (!requestId) return;
		let failed: string[];
		try {
			failed = await flushThisWindowForBackup();
		} catch (err) {
			console.error("Backup flush failed in", label, err);
			failed = ["unknown"];
		}
		await emit(BACKUP_FLUSHED_EVENT, { requestId, label, failed } satisfies BackupFlushAnswer).catch(() => undefined);
	});
}
