/**
 * Planner goal search: pure ranking on top of the one shared rule (`searchMatch`).
 *
 * The dropdown is cut at `limit`, so the order decides what the user sees. Name matches come
 * first (exact, starts with, then contains), then former names, tag or effect
 * matches, then matches through an ingredient or an alternative, then through a member of an
 * ingredient group. Inside a tier the incoming
 * order is kept (the store sorts by name).
 */
import { searchMatch, type MatchSubject } from "./match-reason";

/** The goal dropdown: whether it is open and which row Enter would pick. */
export interface GoalListState {
	open: boolean;
	index: number;
}

/** Any change of the text: the rows are new ones, so the list opens on the first (best) row. */
export function goalListTyped(): GoalListState {
	return { open: true, index: 0 };
}

/**
 * A key in the goal search box, `count` rows shown. Returns null for a key the list does not use
 * (the box keeps it). `pick` is the row Enter chose.
 */
export function goalListKey(
	state: GoalListState,
	key: string,
	count: number,
	event?: Partial<Pick<KeyboardEvent, "isComposing" | "keyCode" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">>,
): { state: GoalListState; pick?: number } | null {
	// Some browsers report 229 on the key that commits a composition.
	if (event && (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) {
		return null;
	}
	if (count === 0) return null;
	if (!state.open) return key === "ArrowDown" || key === "ArrowUp" ? { state: { ...state, open: true } } : null;
	const at = (index: number) => ({ state: { open: true, index: Math.max(0, Math.min(index, count - 1)) } });
	switch (key) {
		case "ArrowDown":
			return at(state.index + 1);
		case "ArrowUp":
			return at(state.index - 1);
		case "Home":
			return at(0);
		case "End":
			return at(count - 1);
		case "Enter":
			return { state, pick: state.index };
		case "Escape":
			return { state: { ...state, open: false } };
		default:
			return null;
	}
}

export interface GoalEntry<R extends MatchSubject = MatchSubject, C extends string = string> {
	recipe: R;
	category: C;
}

export interface GoalHit<R extends MatchSubject = MatchSubject, C extends string = string> extends GoalEntry<R, C> {
	/** Ingredient name when only an ingredient made the recipe match, else null. */
	via: string | null;
}

export function rankGoalRecipes<R extends MatchSubject, C extends string>(
	entries: readonly GoalEntry<R, C>[],
	query: string,
	nameOf: (category: C, itemId: string) => string,
	limit = 15,
): GoalHit<R, C>[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const maxHits = Number.isNaN(limit) ? Infinity : Math.max(1, Math.ceil(limit));
	// Exact, prefix and substring matches always outrank aliases, tags, effects and ingredients.
	const nameBuckets: GoalHit<R, C>[][] = [[], [], []];
	const remaining: GoalEntry<R, C>[] = [];
	for (const entry of entries) {
		const name = entry.recipe.name.toLowerCase();
		const tier = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : -1;
		if (tier === -1) remaining.push(entry);
		else if (nameBuckets[tier].length < maxHits) {
			nameBuckets[tier].push({ ...entry, via: null });
		}
	}
	const out = nameBuckets.flat().slice(0, maxHits);
	if (out.length >= maxHits) return out;

	const ingredientHits: GoalHit<R, C>[] = [];
	const groupHits: GoalHit<R, C>[] = [];
	for (const entry of remaining) {
		const hit = searchMatch(entry.recipe, q, (id) => nameOf(entry.category, id));
		if (!hit) continue;
		if (hit.via === null) {
			out.push({ ...entry, via: null });
			if (out.length >= maxHits) return out;
		} else {
			const hits = hit.group ? groupHits : ingredientHits;
			if (out.length + hits.length < maxHits) hits.push({ ...entry, via: hit.via });
		}
	}
	return out.concat(ingredientHits, groupHits).slice(0, maxHits);
}
