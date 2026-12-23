/**
 * The Planner's recipe index: one recipe per name (and per id), with an explicit precedence
 * (docs/CRAFTING_DATA_DESIGN.md, owner answer 5A, 2026-12-14). Pure, no stores.
 *
 *  1. Existing recipes (cooking, alchemy, draughts, furniture, anything that is not processing)
 *     are indexed first, a later catalog replacing an earlier one with the same name, as the
 *     index always did. Two recipes of ONE catalog with the same name are two ways to make the item
 *     (Oil of Regeneration): the first in the file is the one an ingredient resolves to.
 *  2. A processing recipe NEVER replaces an existing one. For a name that an existing recipe
 *     already holds (by name or by id), the processing recipes stay in their catalog and in the
 *     item panel but are not the Planner's recipe for that name.
 *  3. Among processing recipes for one name, the one flagged `primary` (written by the import from
 *     scripts/processing-primary-overrides.json) wins; with no flag, the first in the file wins
 *     (the source's order) among the recipes that do not melt gear. A `meltsGear` recipe is never
 *     the default: a name made only that way gets no name key and is a plain material (an explicit
 *     `primary` pin still wins, the owner chose it).
 *
 * Every recipe is also indexed under its own id, so a tree node or a saved plan can find it again.
 * An id that is also another recipe's name ("makgeolli") stays the name's: use `findRecipeById`.
 */

import type { Recipe, RecipeCategory } from "$lib/models/recipe";

export interface RecipeIndexEntry {
	recipe: Recipe;
	category: RecipeCategory;
}

export interface CatalogLike {
	recipes: Recipe[];
}

export function buildRecipeIndex(catalogs: Iterable<[string, CatalogLike]>): Map<string, RecipeIndexEntry> {
	const index = new Map<string, RecipeIndexEntry>();
	const processing: Array<[string, CatalogLike]> = [];

	for (const [category, catalog] of catalogs) {
		if (category === "processing") {
			processing.push([category, catalog]);
			continue;
		}
		const names = new Set<string>();
		for (const recipe of catalog.recipes) {
			const key = recipe.name.toLowerCase();
			if (names.has(key)) continue;
			names.add(key);
			index.set(key, { recipe, category: category as RecipeCategory });
		}
		for (const recipe of catalog.recipes) {
			const key = recipe.id.toLowerCase();
			if (!names.has(key)) index.set(key, { recipe, category: category as RecipeCategory });
		}
	}

	// The primary processing recipe per name: flagged, else first.
	const primaryByName = new Map<string, RecipeIndexEntry>();
	for (const [category, catalog] of processing) {
		for (const recipe of catalog.recipes) {
			const entry: RecipeIndexEntry = { recipe, category: category as RecipeCategory };
			const key = recipe.name.toLowerCase();
			const current = primaryByName.get(key);
			if (recipe.primary === true) {
				if (!current || current.recipe.primary !== true) primaryByName.set(key, entry);
			} else if (!current && recipe.meltsGear !== true) {
				primaryByName.set(key, entry);
			}
			const idKey = recipe.id.toLowerCase();
			if (!index.has(idKey)) index.set(idKey, entry);
		}
	}
	for (const [key, entry] of primaryByName) {
		if (!index.has(key)) index.set(key, entry);
	}
	return index;
}

/** The recipe with exactly this id (a saved plan's goal, a step), also when the index holds another recipe under that word. */
export function findRecipeById(
	id: string,
	index: ReadonlyMap<string, RecipeIndexEntry>,
	catalogs: Iterable<[string, CatalogLike]>,
): RecipeIndexEntry | undefined {
	const key = id.toLowerCase();
	const entry = index.get(key);
	if (entry === undefined || entry.recipe.id.toLowerCase() === key) return entry;
	for (const [category, catalog] of catalogs) {
		const recipe = catalog.recipes.find((r) => r.id.toLowerCase() === key);
		if (recipe) return { recipe, category: category as RecipeCategory };
	}
	return entry;
}

/**
 * Recipes of one list that share a name: recipe id -> the ingredient that tells it apart from the
 * others, for the line under its row. Fall back to a distinctive quantity when
 * one recipe uses two of a shared ingredient instead of two different items.
 */
export function sameNameDifferences(recipes: readonly Pick<Recipe, "id" | "name" | "ingredients">[]): Map<string, string> {
	const byName = new Map<string, Pick<Recipe, "id" | "name" | "ingredients">[]>();
	for (const r of recipes) {
		const key = r.name.toLowerCase();
		const list = byName.get(key);
		if (list) list.push(r);
		else byName.set(key, [r]);
	}
	const out = new Map<string, string>();
	for (const list of byName.values()) {
		if (list.length < 2) continue;
		for (const r of list) {
			const others = list.filter((o) => o !== r).flatMap((o) => o.ingredients);
			const own = r.ingredients.find((i) => !others.some((o) => o.itemId === i.itemId));
			if (own) {
				out.set(r.id, own.itemId);
				continue;
			}
			const distinct = r.ingredients.find((i) => !others.some((o) => o.itemId === i.itemId && o.amount === i.amount));
			if (distinct) out.set(r.id, `${distinct.amount} × ${distinct.itemId}`);
		}
	}
	return out;
}
