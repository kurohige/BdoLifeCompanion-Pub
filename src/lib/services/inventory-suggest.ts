/**
 * Items the Inventory add box can suggest: every ingredient a recipe takes, main, alternative or group member,
 * then the finished products of cooking, alchemy, draughts and furniture (not Processing).
 *
 * An ingredient's id is its lower-cased item id; a product's id is `inventoryKey(recipe.name)`,
 * the key a logged craft stores the product under. Both are the keys Crafting and the Planner
 * read stock under, so stock added from a suggestion is counted where it is used.
 */
import { inventoryKey } from "./inventory-keys";
import { nameMatches } from "./recipe-renames";

export interface InventorySuggestion {
	id: string;
	name: string;
	kind: "ingredient" | "product";
}

/** Catalog categories whose recipe outputs are offered as products. */
const PRODUCT_CATEGORIES = new Set(["cooking", "alchemy", "draughts", "furniture"]);

/** One spelling for dedup: lower case, underscores read as spaces. */
const dedupKey = (s: string) => s.toLowerCase().replace(/_/g, " ");

export interface SuggestCatalog {
	category?: string;
	recipes: readonly { name?: string; ingredients: readonly { itemId: string; alternatives?: readonly { itemId: string }[]; groupMembers?: readonly string[] }[] }[];
	itemFor(id: string): { name: string };
}

export function collectInventoryItems(catalogs: Iterable<SuggestCatalog>): InventorySuggestion[] {
	const items = new Map<string, string>();
	const all = Array.from(catalogs);
	for (const catalog of all) {
		// A main ingredient keeps the old behaviour (the last catalog's name wins); an alternative
		// only fills a gap, so it never renames an ingredient already listed.
		const add = (itemId: string, main: boolean) => {
			const key = inventoryKey(itemId);
			if (main || !items.has(key)) items.set(key, catalog.itemFor(itemId).name);
		};
		for (const recipe of catalog.recipes) {
			for (const ing of recipe.ingredients) {
				add(ing.itemId, true);
				for (const alt of ing.alternatives ?? []) add(alt.itemId, false);
				for (const member of ing.groupMembers ?? []) add(member, false);
			}
		}
	}
	const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
	const ingredients = Array.from(items, ([id, name]) => ({ id, name, kind: "ingredient" as const })).sort(byName);

	// A product already listed as an ingredient stays an ingredient (listed once).
	const seen = new Set(ingredients.map((i) => dedupKey(i.name)));
	for (const i of ingredients) seen.add(dedupKey(i.id));
	const products = new Map<string, { id: string; name: string; kind: "product" }>();
	for (const catalog of all) {
		if (!catalog.category || !PRODUCT_CATEGORIES.has(catalog.category)) continue;
		for (const recipe of catalog.recipes) {
			if (!recipe.name) continue;
			const k = dedupKey(recipe.name);
			if (seen.has(k) || products.has(k)) continue;
			products.set(k, { id: inventoryKey(recipe.name), name: recipe.name, kind: "product" });
		}
	}
	return [...ingredients, ...Array.from(products.values()).sort(byName)];
}

/**
 * The Inventory search: rows whose key or shown name contains the text (trimmed, any case).
 * The order of `rows` is kept; blank text keeps every row.
 */
export function filterInventoryRows<T extends { itemId: string }>(
	rows: readonly T[],
	text: string,
	nameOf: (itemId: string) => string,
): T[] {
	const search = text.trim().toLowerCase();
	if (!search) return [...rows];
	return rows.filter((r) => r.itemId.includes(search) || nameMatches(nameOf(r.itemId), search));
}

/**
 * The suggestions for typed text, before the list is cut: names containing the text, ingredients
 * before products, except that an item whose whole name equals the text (trimmed, any case) is
 * first. `items` must already be ingredients-then-products (as `collectInventoryItems` returns).
 */
export function suggestForText(items: readonly InventorySuggestion[], text: string, limit = 8): InventorySuggestion[] {
	const search = text.trim().toLowerCase();
	if (!search) return [];
	const exact = search;
	const matches = items.filter((i) => nameMatches(i.name, search));
	const first = matches.filter((i) => i.name.toLowerCase() === exact);
	const rest = matches.filter((i) => i.name.toLowerCase() !== exact);
	return [...first, ...rest].slice(0, limit);
}
