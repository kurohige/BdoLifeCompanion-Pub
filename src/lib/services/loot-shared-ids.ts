/**
 * Loot items that share one catalog id.
 *
 * The recipe "[Party] X" has the id of X, and X itself is only listed as its ingredient, under the
 * same id. Reading the screen works with the id alone and stays as it is. What the user picks by hand
 * is recorded under the item's name in lower case (its Inventory key) instead, so it is never the
 * other one. Rows saved before that keep the id: their name tells which item they are.
 */
import type { CapturedRow } from "$lib/models/loot";
import { iconFileName } from "./furniture-icons";
import { inventoryKey } from "./inventory-keys";
import type { CatalogEntry } from "./ocr-matcher";

/** The ids that stand for more than one item. */
export function sharedLootIds(catalog: readonly CatalogEntry[]): Set<string> {
	const seen = new Set<string>();
	const shared = new Set<string>();
	for (const { id } of catalog) (seen.has(id) ? shared : seen).add(id);
	return shared;
}

/** The id of one item: the catalog's own, or the name where the catalog's id could be two items. */
export function ownLootId(shared: ReadonlySet<string>, id: string, name: string): string {
	return shared.has(id) ? inventoryKey(name) : id;
}

/** The picture of a ledger row. None when its id could be two items and its name is neither. */
export function lootRowIcons(
	catalog: readonly CatalogEntry[],
): (row: Pick<CapturedRow, "matchedItemId" | "matchedSource" | "displayName">) => string | undefined {
	const shared = sharedLootIds(catalog);
	const icons = new Map<string, string>();
	for (const e of catalog) {
		// An ingredient has no picture in the catalog; its file follows the shared naming rule.
		const icon = e.iconPath ?? (shared.has(e.id) ? `items/${iconFileName(e.name)}` : undefined);
		if (icon) icons.set(`${e.source}:${ownLootId(shared, e.id, e.name)}`, icon);
	}
	return ({ matchedSource, matchedItemId, displayName }) =>
		matchedSource && matchedItemId
			? icons.get(`${matchedSource}:${ownLootId(shared, matchedItemId, displayName)}`)
			: undefined;
}
