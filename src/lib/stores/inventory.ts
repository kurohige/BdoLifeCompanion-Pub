/**
 * Inventory store - manages item quantities with persistence
 */

import { writable, get } from "svelte/store";
import { loadInventory, saveInventory } from "$lib/services/persistence";
import { buildItemKeys, inventoryKey, migrateItemKeys, resolveItemKey, stockKey, type ItemKeys } from "$lib/services/inventory-keys";
import { remapInventory } from "$lib/services/recipe-renames";
import { catalogsStore } from "./recipes";
import { lootCatalogStore } from "./loot-catalog";
import { debouncedPendingSave } from "$lib/services/pending-saves";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { showToast } from "$lib/stores/toast";
import { clampSavedInt } from "$lib/utils/quantity";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";
import { save, open } from "@tauri-apps/plugin-dialog";
import { writeTextFile, readTextFile } from "@tauri-apps/plugin-fs";

const GUARD_KEY = "inventory";

// Inventory: Map<itemId, quantity>
export const inventoryStore = writable<Map<string, number>>(new Map());

// Loading state
export const inventoryLoadingStore = writable<boolean>(true);

/**
 * Initialize inventory - load from disk
 */
export async function initInventory(): Promise<void> {
	inventoryLoadingStore.set(true);
	try {
		const inventory = await loadInventory();
		inventoryStore.set(inventory);
		inventoryLoaded = true;
		allowSaves(GUARD_KEY);
		runKeyMigration();
		runRenameMigration();
	} catch (error) {
		console.error("Failed to initialize inventory:", error);
		inventoryStore.set(new Map());
		inventoryLoaded = false;
		blockSaves(GUARD_KEY);
		showToast(m.toast_load_failed_no_save({ label: m.toast_label_inventory() }), "error", 10000);
	} finally {
		inventoryLoadingStore.set(false);
	}
}

/**
 * Every item the recipes and the loot lists name, for finding an item's one inventory key
 * (services/inventory-keys). Empty until the recipe catalogues are in.
 */
export const itemKeysStore = writable<ItemKeys>(buildItemKeys([]));

/** Rebuilt when a source arrives. The startup sets the recipe catalogues last, so it is built once, complete. */
function refreshItemKeys(): void {
	const catalogs = get(catalogsStore);
	if (catalogs.size === 0) return;
	const items: Array<{ id?: string; name: string }> = [];
	for (const catalog of catalogs.values()) {
		for (const recipe of catalog.recipes) {
			items.push(recipe);
			for (const ing of recipe.ingredients) {
				items.push({ name: ing.itemId });
				for (const alt of ing.alternatives ?? []) items.push({ name: typeof alt === "string" ? alt : alt.itemId });
			}
		}
	}
	items.push(...get(lootCatalogStore));
	itemKeysStore.set(buildItemKeys(items));
	runKeyMigration();
}

// Stock held under an id ("wolf_blood", from a loot log or an older build) moves to the item's name.
// Needs both the inventory and the recipe catalogues, which load in parallel, so it runs when
// either arrives and only acts once both are present. Idempotent: a no-op once nothing is left to move.
let inventoryLoaded = false;

function runKeyMigration(): void {
	if (!inventoryLoaded) return;
	const { inventory, moved } = migrateItemKeys(get(inventoryStore), get(itemKeysStore), clampSavedInt);
	if (moved > 0) {
		inventoryStore.set(inventory);
		debouncedSave();
	}
}

// Stock held under a removed alchemy name or an old ingredient spelling moves to the kept key. Needs no catalogues; runs once
// after a successful load only, so a failed load never moves or saves anything.
function runRenameMigration(): void {
	if (!inventoryLoaded) return;
	const { inventory, moved } = remapInventory(get(inventoryStore), clampSavedInt);
	if (moved > 0) {
		inventoryStore.set(inventory);
		debouncedSave();
	}
}

catalogsStore.subscribe(refreshItemKeys);
lootCatalogStore.subscribe(refreshItemKeys);

/**
 * Save inventory with debounce (500ms)
 */
// Registered with services/pending-saves while waiting, so quitting inside the
// debounce still writes the inventory.
const debouncedSave = debouncedPendingSave(
	"inventory",
	async () => {
		// The file could not be read this session: never overwrite it with the fallback.
		if (savesBlocked(GUARD_KEY)) return;
		await saveInventory(get(inventoryStore));
	},
	500,
	(error) => {
		console.error("Failed to save inventory:", error);
		showSaveFailure(m.toast_save_failed({ label: m.toast_label_inventory() }), "inventory");
	},
);

/**
 * Get quantity for an item
 */
export function getInventoryQuantity(itemId: string): number {
	const inventory = get(inventoryStore);
	return inventory.get(keyOf(itemId, inventory)) ?? 0;
}

/** The one key an item's stock is under, by id or name: every writer and reader below uses it. */
function keyOf(itemId: string, inventory: ReadonlyMap<string, number>): string {
	return stockKey(itemId, get(itemKeysStore), inventory);
}

/**
 * Set the total held of an item, by id or name. The amount replaces everything held of it: a second
 * row of the same item under another form (its recipe id) goes, or the next start would add it back.
 */
export function setInventoryQuantity(itemId: string, quantity: number): void {
	quantity = clampSavedInt(quantity);
	inventoryStore.update((inv) => {
		const newInv = new Map(inv);
		const key = keyOf(itemId, inv);
		const keys = get(itemKeysStore);
		for (const row of inv.keys()) if (row !== key && resolveItemKey(row, keys) === key) newInv.delete(row);
		if (quantity <= 0) {
			newInv.delete(key);
		} else {
			newInv.set(key, quantity);
		}
		return newInv;
	});
	debouncedSave();
}

/**
 * Add to inventory, by id or name, under the item's one key. `shownName` is the name shown with the
 * id (a loot row): it settles an id that two items share.
 */
export function addToInventory(itemId: string, amount: number, shownName?: string): void {
	inventoryStore.update((inv) => {
		const newInv = new Map(inv);
		const key = stockKey(itemId, get(itemKeysStore), inv, shownName);
		const currentQty = newInv.get(key) ?? 0;
		newInv.set(key, clampSavedInt(currentQty + amount));
		return newInv;
	});
	debouncedSave();
}

/**
 * The Inventory add box: adds to what is already held, so the same item never gets a second row.
 * Returns false, changing nothing, when there is nothing to add.
 */
export function addHeldStock(itemIdOrName: string, amount: number): boolean {
	const name = itemIdOrName.trim();
	const whole = clampSavedInt(amount);
	if (!name || whole <= 0) return false;
	addToInventory(name, whole);
	return true;
}

/**
 * Consume from inventory
 */
export function consumeFromInventory(itemId: string, amount: number): void {
	inventoryStore.update((inv) => {
		const newInv = new Map(inv);
		const key = keyOf(itemId, inv);
		const currentQty = newInv.get(key) ?? 0;
		const newQty = Math.max(0, currentQty - amount);
		if (newQty === 0) {
			newInv.delete(key);
		} else {
			newInv.set(key, newQty);
		}
		return newInv;
	});
	debouncedSave();
}

/**
 * Consume several items in one update and one save (a logged craft that takes
 * from the listed ingredient and its alternatives). Each entry clamps at zero.
 */
export function consumeManyFromInventory(uses: ReadonlyMap<string, number>): void {
	if (uses.size === 0) return;
	inventoryStore.update((inv) => {
		const newInv = new Map(inv);
		for (const [itemId, amount] of uses) {
			const key = keyOf(itemId, newInv);
			const newQty = Math.max(0, (newInv.get(key) ?? 0) - amount);
			if (newQty === 0) newInv.delete(key);
			else newInv.set(key, newQty);
		}
		return newInv;
	});
	debouncedSave();
}

/**
 * Apply one change to the stock in a single update and a single save
 * (a logged craft, or taking it back). `fn` gets a copy and returns the new map.
 */
export function updateInventory(fn: (inv: Map<string, number>) => Map<string, number>): void {
	inventoryStore.update((inv) => fn(new Map(inv)));
	debouncedSave();
}

/**
 * Clear all inventory
 */
export function clearInventory(): void {
	inventoryStore.set(new Map());
	debouncedSave();
}

/**
 * Get all inventory items as array (for display)
 */
export function getInventoryItems(): Array<{ itemId: string; quantity: number }> {
	const inventory = get(inventoryStore);
	const items: Array<{ itemId: string; quantity: number }> = [];
	for (const [itemId, quantity] of inventory) {
		items.push({ itemId, quantity });
	}
	return items.sort((a, b) => a.itemId.localeCompare(b.itemId));
}

/**
 * Export inventory to CSV file
 */
export async function exportInventoryToCSV(): Promise<boolean> {
	try {
		const filePath = await save({
			defaultPath: "inventory.csv",
			filters: [{ name: "CSV Files", extensions: ["csv"] }],
		});

		if (!filePath) return false;

		const inventory = get(inventoryStore);
		const lines = ["Item,Quantity"];

		for (const [itemId, quantity] of inventory) {
			// Escape commas and quotes in item names
			const escapedId = itemId.includes(",") || itemId.includes('"')
				? `"${itemId.replace(/"/g, '""')}"`
				: itemId;
			lines.push(`${escapedId},${quantity}`);
		}

		await writeTextFile(filePath, lines.join("\n"));
		return true;
	} catch (error) {
		console.error("Failed to export inventory:", error);
		return false;
	}
}

/**
 * Import inventory from CSV file
 */
export async function importInventoryFromCSV(merge = false): Promise<{
	applied: boolean;
	unreadableRows: number[];
	caseClashRows: number[];
} | null> {
	try {
		const filePath = await open({
			filters: [{ name: "CSV Files", extensions: ["csv"] }],
			multiple: false,
		});

		if (!filePath || Array.isArray(filePath)) return null;

		const content = await readTextFile(filePath);
		const lines = content.split(/\r?\n/);
		const firstRow = lines.findIndex(line => line.trim());
		const hasHeader = /^(?:"item(?:id)?"|item(?:id)?)\s*,\s*(?:"quantity"|quantity)$/i.test(lines[firstRow]?.trim() ?? "");
		const unreadableRows: number[] = [];
		const spellings = new Map<string, { names: Set<string>; rows: number[] }>();

		const rows: { itemId: string; quantity: number }[] = [];

		for (let i = hasHeader ? firstRow + 1 : 0; i < lines.length; i++) {
			const line = lines[i].trim();
			if (!line) continue;

			// Inventory exports contain one item and one integer quantity per line.
			const match = /^(?:"((?:[^"]|"")*)"|([^",]*)),\s*(?:"([+-]?\d+)"|([+-]?\d+))\s*$/.exec(line);
			const itemId = (match?.[1]?.replace(/""/g, '"') ?? match?.[2] ?? "").trim();
			if (!itemId || !match) {
				unreadableRows.push(i + 1);
				continue;
			}
			const quantity = Number(match[3] ?? match[4]);
			if (quantity <= 0) continue;

			const spelling = itemId.toLowerCase();
			const group = spellings.get(spelling);
			if (group) {
				group.names.add(itemId);
				group.rows.push(i + 1);
			} else {
				spellings.set(spelling, { names: new Set([itemId]), rows: [i + 1] });
			}

			rows.push({ itemId, quantity });
		}

		const mergedKeys = new Set<string>();
		const newInventory = merge ? new Map(get(inventoryStore)) : new Map<string, number>();
		for (const { itemId, quantity } of rows) {
			const normalized = inventoryKey(itemId);
			const key = stockKey(itemId, get(itemKeysStore), newInventory);
			// An old-name or id row and the item's own row add together even when replacing.
			if (key !== normalized || spellings.get(itemId.toLowerCase())!.names.size > 1) mergedKeys.add(key);
			if (merge || mergedKeys.has(key)) {
				newInventory.set(key, clampSavedInt((newInventory.get(key) ?? 0) + quantity));
			} else {
				newInventory.set(key, clampSavedInt(quantity));
			}
		}

		const applied = spellings.size > 0 || unreadableRows.length === 0;
		if (applied) {
			inventoryStore.set(newInventory);
			debouncedSave();
		}
		const caseClashRows = [...spellings.values()]
			.filter(group => group.names.size > 1)
			.flatMap(group => group.rows)
			.sort((a, b) => a - b);
		return { applied, unreadableRows, caseClashRows };
	} catch (error) {
		console.error("Failed to import inventory:", error);
		return null;
	}
}
