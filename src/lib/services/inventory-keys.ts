/**
 * Canonical inventory key, and the one lookup that turns any other form of an item into it.
 *
 * The inventory is a Map<key, quantity>. The one canonical key is the item's display name
 * lowercased ("aloe cookie", "ah'krad crystal"): the key recipes read their ingredients by.
 * Loot logs, older builds and typed text bring other forms: a list or recipe id ("wolf_blood",
 * "golden_herb_102") or the name without its punctuation. `resolveItemKey` maps those to the name,
 * and never guesses: an id that could be two items stays as it is. Every way stock is added goes
 * through it, so an item has one row, and every reader uses the canonical key only.
 */
import { itemSlug } from "$lib/models/loot";
import { renamedInventoryKey } from "./recipe-renames";

export function inventoryKey(itemIdOrName: string): string {
	return itemIdOrName.toLowerCase();
}

/** Held quantity under the canonical key: the one stock lookup for Crafting, the Planner and the item panel. */
export function getHeldQuantity(itemIdOrName: string, inventory: ReadonlyMap<string, number>): number {
	return inventory.get(inventoryKey(itemIdOrName)) ?? 0;
}

/**
 * The key an item the data does not know is already held under: the key itself, else its
 * space/underscore variant. For known items use `stockKey`, which needs no guess.
 */
export function findInventoryKey(
	itemIdOrName: string,
	inventory: ReadonlyMap<string, number>,
): string | undefined {
	const key = inventoryKey(itemIdOrName);
	if (inventory.has(key)) return key;
	const spaced = key.replace(/_/g, " ");
	if (inventory.has(spaced)) return spaced;
	const underscored = key.replace(/ /g, "_");
	if (inventory.has(underscored)) return underscored;
	return undefined;
}

// ── The lookup ──

export interface ItemKeys {
	/** Canonical key -> the name as the data spells it. */
	names: ReadonlyMap<string, string>;
	/** An id of a recipe or an item list -> the canonical keys it stands for. */
	ids: ReadonlyMap<string, ReadonlySet<string>>;
	/** The slug of a name ("khalks_horn") -> the canonical keys written that way. */
	slugs: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Built from every item the data names: with its id when it has one (recipes, loot lists), without for ingredients. */
export function buildItemKeys(items: Iterable<{ id?: string; name: string }>): ItemKeys {
	const names = new Map<string, string>();
	const ids = new Map<string, Set<string>>();
	const slugs = new Map<string, Set<string>>();
	const add = (map: Map<string, Set<string>>, from: string, key: string) => {
		const keys = map.get(from);
		if (keys) keys.add(key);
		else if (from) map.set(from, new Set([key]));
	};
	for (const { id, name } of items) {
		const key = inventoryKey(name);
		if (!names.has(key)) {
			names.set(key, name);
			add(slugs, itemSlug(name), key);
		}
		if (id !== undefined) add(ids, inventoryKey(id), key);
	}
	return { names, ids, slugs };
}

/**
 * The canonical key for an id, a name or a name without its punctuation. An id that could be two
 * items comes back unchanged; undefined means the data does not know the item at all.
 *
 * `shownName` is the name shown beside an id (a loot row). It settles an id that two items share,
 * but only when the id can mean that item: a row can be renamed by hand.
 */
export function resolveItemKey(idOrName: string, keys: ItemKeys, shownName?: string): string | undefined {
	const key = inventoryKey(idOrName);
	const renamed = renamedInventoryKey(key);
	if (renamed !== undefined) return renamed;
	const candidates = new Set(keys.slugs.get(itemSlug(key)));
	// A few list ids are plain words ("map" is Archaeologist's Map). Without a loot row behind it,
	// such a word may be typed text that means something else, so it is not read as an id.
	if (key.includes("_") || shownName !== undefined) for (const k of keys.ids.get(key) ?? []) candidates.add(k);
	if (shownName !== undefined && candidates.has(inventoryKey(shownName))) return inventoryKey(shownName);
	if (keys.names.has(key)) return key;
	if (candidates.size === 0) return undefined;
	return candidates.size === 1 ? [...candidates][0] : key;
}

/** The key to add stock under. An unknown item joins the row it is already held under, if any. */
export function stockKey(
	idOrName: string,
	keys: ItemKeys,
	inventory: ReadonlyMap<string, number>,
	shownName?: string,
): string {
	return resolveItemKey(idOrName, keys, shownName) ?? findInventoryKey(idOrName, inventory) ?? inventoryKey(idOrName);
}

/**
 * The name shown for an inventory row: the recipe catalogues' spelling, else the one of the loot
 * lists, else (unknown item, or an id that could be two) the key in title case.
 */
export function itemDisplayName(
	key: string,
	keys: ItemKeys,
	catalogs: Iterable<{ itemFor(id: string): { name: string } }>,
): string {
	for (const catalog of catalogs) {
		const { name } = catalog.itemFor(key);
		if (name !== key && inventoryKey(name) === key) return name;
	}
	return keys.names.get(key) ?? key.replace(/_/g, " ").replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

/**
 * Move quantities held under another form of an item onto its canonical key, adding to what is
 * there. Idempotent. Unknown keys and ids that could be two items are never touched.
 * Returns the same Map instance when nothing changed.
 */
export function migrateItemKeys(
	inventory: Map<string, number>,
	keys: ItemKeys,
	clamp: (n: number) => number,
): { inventory: Map<string, number>; moved: number } {
	let next: Map<string, number> | null = null;
	let moved = 0;
	for (const [key, qty] of inventory) {
		const target = resolveItemKey(key, keys);
		if (target === undefined || target === key) continue;
		next ??= new Map(inventory);
		next.delete(key);
		next.set(target, clamp((next.get(target) ?? 0) + qty));
		moved++;
	}
	return { inventory: next ?? inventory, moved };
}
