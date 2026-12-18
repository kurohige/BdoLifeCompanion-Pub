/**
 * A text box that saves on commit (Enter or blur) loses what is still being
 * typed when the window closes: Alt+F4 fires no blur. The box registers a draft
 * here while its text is uncommitted; the exit flush (pending-saves) then commits
 * it before the store writes run. Same ORDER_DRAFTS slot as the note editor's drafts.
 */

import { registerPendingSave, clearPendingSave, ORDER_DRAFTS } from "./pending-saves";

let nextId = 0;

export interface UncommittedEdit {
	/** The text changed and is not committed yet. */
	typed(): void;
	/** It was committed (change or blur), or the box is gone. */
	settled(): void;
}

/** `read` returns the box's current text; `commit` is the caller's commit handler. */
export function trackUncommittedEdit(read: () => string, commit: (text: string) => void): UncommittedEdit {
	const key = `quantity-draft-${++nextId}`;
	return {
		typed() {
			registerPendingSave(
				key,
				() => {
					clearPendingSave(key);
					commit(read());
				},
				ORDER_DRAFTS,
				() => clearPendingSave(key),
			);
		},
		settled() {
			clearPendingSave(key);
		},
	};
}
