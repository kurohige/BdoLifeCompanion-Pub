import type { Note } from "$lib/models/notes";

export function matchesScratchpadText(text: string | null | undefined, query: string): boolean {
	return !!text && text.toLowerCase().includes(query);
}

export function matchesScratchpadNote(note: Note, query: string, categoryMatches: ReadonlySet<string>): boolean {
	return (
		matchesScratchpadText(note.title, query) ||
		matchesScratchpadText(note.body, query) ||
		matchesScratchpadText(note.tag, query) ||
		categoryMatches.has(note.category_key) ||
		(note.items?.some((item) => matchesScratchpadText(item.t, query)) ?? false)
	);
}

export function countScratchpadCategories(...groups: ReadonlyArray<readonly Note[]>): Map<string, number> {
	const counts = new Map<string, number>();
	for (const notes of groups) {
		for (const note of notes) {
			counts.set(note.category_key, (counts.get(note.category_key) ?? 0) + 1);
		}
	}
	return counts;
}

export function visibleScratchpadCategory(
	selected: string | null,
	categories: readonly { key: string }[],
): string | null {
	return categories.some(({ key }) => key === selected) ? selected : null;
}

export function firstScratchpadResult(
	sections: readonly { notes: readonly Note[] }[],
	doneNotes: readonly Note[],
): Note | undefined {
	return sections[0]?.notes[0] ?? doneNotes[0];
}

interface Segment {
	t: string;
	hit: boolean;
}

function splitsSurrogatePair(text: string, index: number): boolean {
	const high = text.charCodeAt(index - 1);
	const low = text.charCodeAt(index);
	return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

export function scratchpadSegments(text: string, query: string, snippet = false): Segment[] {
	const lower = query ? text.toLowerCase() : "";
	let match = query ? lower.indexOf(query) : -1;
	if (match < 0) return [{ t: text, hit: false }];

	// Lowercase can expand a character (İ becomes i + a combining dot).
	// Map those UTF-16 offsets back only when lowercasing changed the length.
	const original: { from: number; to: number }[] = [];
	if (lower.length !== text.length) {
		let from = 0;
		for (const character of text) {
			const to = from + character.length;
			const length = character.toLowerCase().length;
			for (let i = 0; i < length; i++) {
				original.push({ from, to });
			}
			from = to;
		}
	}
	const first = original[match]?.from ?? match;
	const firstEnd = original[match + query.length - 1]?.to ?? match + query.length;
	let from = snippet ? Math.max(0, first - 24) : 0;
	let to = snippet ? Math.min(text.length, firstEnd + 24) : text.length;
	if (splitsSurrogatePair(text, from)) from--;
	if (splitsSurrogatePair(text, to)) to++;
	const segments: Segment[] = [];
	let cursor = from;
	if (from > 0) segments.push({ t: "…", hit: false });
	while (match >= 0) {
		const start = original[match]?.from ?? match;
		const end = original[match + query.length - 1]?.to ?? match + query.length;
		if (end > to) break;
		if (start > cursor) segments.push({ t: text.slice(cursor, start), hit: false });
		if (end > cursor) segments.push({ t: text.slice(Math.max(start, cursor), end), hit: true });
		cursor = end;
		match = lower.indexOf(query, match + query.length);
	}
	if (cursor < to) segments.push({ t: text.slice(cursor, to), hit: false });
	if (to < text.length) segments.push({ t: "…", hit: false });
	return segments;
}
