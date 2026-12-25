/**
 * Why a recipe shows in the Crafting search: pure, no store access.
 *
 * ONE rule for both the filter (`filteredRecipesStore`, stores/recipes.ts) and the "uses X" line:
 * a recipe matches on its name, a tag, its effect, the name of a slot's main ingredient, the
 * name of an alternative a slot accepts, or a member of the group it asks for (Beef for Meat).
 * Names (and an item's old names) are compared, never ids. A main ingredient wins over an
 * alternative, and both win over a group member. Only the ingredient cases need a reason line, because the
 * row already shows the name and the effect.
 */

import { nameMatches } from "./recipe-renames";

export interface MatchSubject {
	name: string;
	tags?: readonly string[];
	effect?: string;
	ingredients: readonly { itemId: string; alternatives?: readonly { itemId: string }[]; groupMembers?: readonly string[] }[];
}

/** Whether any main or alternative ingredient has exactly the normalized query as its name. */
export function usesExactIngredient(
	recipe: MatchSubject,
	q: string,
	nameOf: (itemId: string) => string,
): boolean {
	const matches = (id: string) => nameOf(id).toLowerCase() === q;
	return recipe.ingredients.some((ing) =>
		matches(ing.itemId) || ing.alternatives?.some((alt) => matches(alt.itemId)),
	);
}

/**
 * Whether `recipe` matches `q` (already trimmed and lower-cased, non-empty) and, when only an
 * ingredient made it match, that ingredient's display name. `via` is null for a match by name,
 * tag or effect. `group` marks a match through a group member only. Returns null when nothing matches.
 */
export function searchMatch(
	recipe: MatchSubject,
	q: string,
	nameOf: (itemId: string) => string,
): { via: string | null; group?: true } | null {
	if (nameMatches(recipe.name, q)) return { via: null };
	if (recipe.tags?.some((t) => t.toLowerCase().includes(q))) return { via: null };
	if (recipe.effect?.toLowerCase().includes(q)) return { via: null };
	for (const ing of recipe.ingredients) {
		const name = nameOf(ing.itemId);
		if (nameMatches(name, q)) return { via: name };
	}
	for (const ing of recipe.ingredients) {
		if (!ing.alternatives) continue;
		for (const alt of ing.alternatives) {
			const name = nameOf(alt.itemId);
			if (nameMatches(name, q)) return { via: name };
		}
	}
	for (const ing of recipe.ingredients) {
		const name = ing.groupMembers?.find((member) => nameMatches(member, q));
		if (name) return { via: name, group: true };
	}
	return null;
}

/**
 * The display name of the ingredient (main first, then alternative) that made the recipe match,
 * or null when the query is empty, the recipe matched by name, tag or effect, or nothing matches.
 */
export function ingredientMatchReason(
	recipe: MatchSubject,
	query: string,
	nameOf: (itemId: string) => string,
): string | null {
	const q = query.trim().toLowerCase();
	if (!q) return null;
	return searchMatch(recipe, q, nameOf)?.via ?? null;
}
