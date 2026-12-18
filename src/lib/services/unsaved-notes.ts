/**
 * Are the notes of THIS window on disk? Shared by the two places where the
 * answer decides whether something may close: one of the notes windows
 * (window-close.ts) and the whole app (app-exit.ts).
 */

import { flushPendingSaves, pendingSaveKeys } from "./pending-saves";
import { hasUnsavedNoteEdits, noteEditsStore, notesLastSavedStore, notesStore } from "$lib/stores/notes";

/** Typing while the save runs asks for another one; more rounds than this is not typing. */
const MAX_ROUNDS = 5;

const DRAFTS_KEY = "note-editor:drafts";
export const isNoteKey = (key: string) => key === "notes" || key === DRAFTS_KEY;

/** `failed`: the write gave an error. `slow`: it has not returned yet. */
export type NotesSaveResult = "saved" | "failed" | "slow";

/** The result of `p`, or "late" after `ms`. `p` goes on. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | "late"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), Math.max(0, ms))));
	try {
		return await Promise.race([p, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** Something the user wrote here is not on disk: a change in the store, or a draft not in it yet. */
export function owesNotes(): boolean {
	return hasUnsavedNoteEdits() || pendingSaveKeys().includes(DRAFTS_KEY);
}

/** Saves that were given up on and have not come back. */
let stuck = 0;

/** A save here has been running for too long already: waiting for it again tells nothing new. */
export function notesSaveIsStuck(): boolean {
	return stuck > 0;
}

/**
 * Write the drafts and the notes. "saved" means the user has nothing to lose
 * here: a save that fails with no change waiting does not count. `onLateFailure`
 * runs when a "slow" save comes back after all, with an error.
 */
export async function saveNotes(limitMs: number, onLateFailure?: () => void): Promise<NotesSaveResult> {
	const deadline = Date.now() + limitMs;
	for (let round = 0; round < MAX_ROUNDS; round++) {
		const flush = flushPendingSaves({ wanted: isNoteKey });
		const failed = await within(flush, deadline - Date.now());
		if (!owesNotes()) return "saved";
		if (failed === "late") {
			stuck++;
			void flush
				.finally(() => stuck--)
				.then((keys) => {
					if (keys.length > 0) onLateFailure?.();
				});
			return "slow";
		}
		if (failed.length > 0) return "failed";
	}
	return "failed";
}

/** Call `done` once, at the next change the user makes in this window. Returns the way to stop waiting. */
export function onNextNoteEdit(done: () => void): () => void {
	let now = true; // a store calls back at once with what it has
	const stop = noteEditsStore.subscribe(() => {
		if (now) return;
		stop();
		done();
	});
	now = false;
	return stop;
}

/**
 * Call `done` once, as soon as no change of this window is waiting any more: a
 * later save worked, or the change itself went (the note was deleted elsewhere,
 * "Clear All Data", "Close without saving"). At once when that is so already.
 */
export function whenNotesSaved(done: () => void): void {
	let over = false;
	const unsubscribes: (() => void)[] = [];
	const check = () => {
		if (over || hasUnsavedNoteEdits()) return;
		over = true;
		unsubscribes.forEach((u) => u());
		done();
	};
	for (const store of [notesStore, notesLastSavedStore]) {
		const unsubscribe = store.subscribe(check);
		if (over) unsubscribe();
		else unsubscribes.push(unsubscribe);
	}
}
