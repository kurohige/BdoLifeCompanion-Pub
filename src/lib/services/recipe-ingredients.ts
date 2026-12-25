/**
 * One slot per material. A recipe that lists the same material twice (the data has a few:
 * "Sturdy Whale Tendon Elixir", "Sturdy Whale Tendon Potion") needs the SUM of the slots, so the
 * recipe repository merges them at load. Everything downstream (craftable count, stocked and
 * short rows, the planner's shopping list and consume-on-log, keyed `{#each}` lists) then
 * sees one slot per itemId and needs no special case.
 *
 * Pure. When a merged slot carried object-format alternatives they are dropped: their amounts
 * were per-slot and no longer compare to the summed amount. No shipped recipe does both.
 */

import type { IngredientRef, Recipe } from "$lib/models/recipe";
import { inventoryKey } from "./inventory-keys";
import { titleCase } from "./item-usage";

/** The ingredients with repeated itemIds merged (first position kept, amounts summed). */
export function mergeDuplicateIngredients(ingredients: IngredientRef[]): IngredientRef[] {
	const seen = new Map<string, number>();
	const out: IngredientRef[] = [];
	for (const ing of ingredients) {
		const at = seen.get(ing.itemId);
		if (at === undefined) {
			seen.set(ing.itemId, out.length);
			out.push(ing);
			continue;
		}
		const first = out[at];
		const { alternatives: _dropped, ...rest } = first;
		out[at] = { ...rest, amount: first.amount + ing.amount };
	}
	return out;
}

/** Item ids a recipe lists more than once (for the integrity test and the importers). */
export function repeatedIngredientIds(recipe: { ingredients: { itemId: string }[] }): string[] {
	const counts = new Map<string, number>();
	for (const ing of recipe.ingredients) counts.set(ing.itemId, (counts.get(ing.itemId) ?? 0) + 1);
	return [...counts].filter(([, n]) => n > 1).map(([id]) => id);
}

/** Recipes with duplicate slots merged; recipes without any are returned untouched. */
export function mergeDuplicateSlots(recipes: Recipe[]): Recipe[] {
	return recipes.map((r) =>
		repeatedIngredientIds(r).length === 0 ? r : { ...r, ingredients: mergeDuplicateIngredients(r.ingredients) },
	);
}

/**
 * Puts the members of each ingredient group (item-ids.json `groups`) on the slots that ask for it,
 * so a search for "Beef" finds a recipe that takes any Meat. Names are spelled as the recipes do.
 */
export function addGroupMembers(
	catalogs: Iterable<{ recipes: Recipe[] }>,
	groups: Record<string, { members: string[] }>,
): void {
	const recipes = [...catalogs].flatMap((c) => c.recipes);
	const spelled = new Map<string, string>();
	const spell = (name: string) => {
		const key = inventoryKey(name);
		if (!spelled.has(key)) spelled.set(key, name);
	};
	for (const recipe of recipes) {
		spell(recipe.name);
		for (const ing of recipe.ingredients) {
			spell(ing.itemId);
			for (const alt of ing.alternatives ?? []) if (alt?.itemId) spell(alt.itemId);
		}
	}
	const members = new Map(
		Object.entries(groups).map(([key, group]) => [
			inventoryKey(key),
			group.members.map((m) => spelled.get(inventoryKey(m)) ?? titleCase(m)),
		]),
	);
	for (const recipe of recipes) {
		for (const ing of recipe.ingredients) {
			const names = members.get(inventoryKey(ing.itemId));
			if (names) ing.groupMembers = names;
		}
	}
}
