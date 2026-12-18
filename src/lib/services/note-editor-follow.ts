/**
 * Note editor: what to do when the held note id and the notes store disagree.
 *
 * The editor window holds one note id (`note_editing_id`, from settings) and
 * reads notes from its own store copy. The two arrive separately: the opener
 * flushes settings and notes in two writes, and the editor's notes reload is
 * async, so for a moment the held id can point at a note the editor has not
 * loaded yet (a note just created in the list). That is not "the note was
 * deleted". Pure so the rule is testable without a window.
 *
 *   stay   the held note is the one shown (or nothing has been shown yet and
 *          the store is still loading): do nothing
 *   swap   the held note is present and differs from the one shown: adopt it
 *   wait   the held id changed to a note not in the store yet: keep the old
 *          note shown, drafts already flushed into it, until the reload lands
 *   close  the note being shown disappeared while its id is still the held one
 *          (deleted elsewhere), or the held id was cleared
 */

export type FollowAction = "stay" | "swap" | "wait" | "close";

export interface FollowInput {
	/** The id the editor is told to hold (settings or the cold-start fallback). */
	heldId: string | null;
	/** Is a note with that id in this window's store? */
	heldPresent: boolean;
	/** Id of the note the editor last adopted; null before the first one. */
	shownId: string | null;
}

/** How long to wait for a held id that never shows up before closing. */
export const FOLLOW_WAIT_MS = 4000;

export function decideFollow({ heldId, heldPresent, shownId }: FollowInput): FollowAction {
	if (heldId !== null && heldPresent) return shownId === heldId ? "stay" : "swap";
	// The held note is not in the store from here on.
	if (shownId === null) return "stay"; // cold start: notes not loaded yet
	if (heldId === null || heldId === shownId) return "close";
	return "wait";
}
