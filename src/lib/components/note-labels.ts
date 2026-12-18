import { m } from "$lib/paraglide/messages";

/** Counts in the notes screens, with a singular for one. */

/** "1 note" / "14 notes" */
export function notesText(count: number): string {
	return count === 1 ? m.notes_count_notes_one() : m.notes_count_notes({ count });
}

/** The head above the finished notes a search found. */
export function doneMatchesText(count: number): string {
	return count === 1 ? m.notes_search_done_matches_one() : m.notes_search_done_matches({ count });
}

export function showDoneText(count: number): string {
	return count === 1 ? m.scratchpad_show_done_one() : m.scratchpad_show_done({ count });
}

/** The question before a checklist is removed from a note. */
export function removeItemsText(count: number): string {
	return count === 1 ? m.note_remove_section_confirm_one() : m.note_remove_section_confirm({ count });
}

export function categoryDeleteText(count: number): string {
	return count === 1 ? m.settings_notes_delete_one() : m.settings_notes_delete({ count });
}

export function categoryDeleteWarning(count: number): string {
	return count === 1 ? m.settings_notes_delete_warning_one() : m.settings_notes_delete_warning({ count });
}
