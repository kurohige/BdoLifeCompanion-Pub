import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { generateId } from "$lib/utils/id";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";
import { debouncedPendingSave } from "$lib/services/pending-saves";
import { createOwedWrite } from "$lib/services/owed-write";
import { clampSavedInt } from "$lib/utils/quantity";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import type {
	BarterItemsData,
	BarterItemDef,
	ParleyMasteryData,
	BarterInventory,
	BarterSession,
	BarterTier,
	ShipUpgradesData,
	ShipStatsData,
	ShipMaterialRecipesData,
	ShipProgress,
	CarrackVariant,
	Sailor,
	SailorRoster,
	SailorStatus,
} from "$lib/models/bartering";

// Load-guard keys: a file that failed to load is never overwritten by the fallback.
export const BARTER_INVENTORY_GUARD = "barter-inventory";
const BARTER_LOG_GUARD = "barter-log";
const SHIP_PROGRESS_GUARD = "ship-progress";
const SAILOR_ROSTER_GUARD = "sailor-roster";

// ============== Debounce Utility ==============

// Label identifies what was being saved so a failure toast gives the user useful context
// (e.g. "Failed to save barter inventory") instead of a silent console error.
// A pending write is registered with services/pending-saves, so quitting
// inside the debounce still writes it.
/** The internal save id as the user reads it (resolved at failure time, so it follows the app language). */
function saveLabel(id: string): string {
	switch (id) {
		case "barter inventory": return m.recovered_label_barter_inventory();
		case "ship progress": return m.recovered_label_ship_progress();
		case "sailor roster": return m.recovered_label_sailor_roster();
		default: return id;
	}
}

function createDebouncedSave(
	label: string,
	saveFn: () => Promise<void>,
	delay = 500,
): () => void {
	return debouncedPendingSave(`bartering:${label}`, saveFn, delay, (e) => {
		console.error(`Failed to save ${label}:`, e);
		showSaveFailure(m.toast_save_failed({ label: saveLabel(label) }), `bartering:${label}`);
	});
}

// ============== Static Data ==============

export const barterItemsStore = writable<BarterItemsData | null>(null);
export const barterItemsLoadingStore = writable<boolean>(true);
export const parleyMasteryStore = writable<ParleyMasteryData | null>(null);

/** Cached items-by-tier lookup (computed once after load, since item data is static) */
let itemsByTierCache: Record<number, BarterItemDef[]> | null = null;

export async function loadBarterData(): Promise<void> {
	barterItemsLoadingStore.set(true);
	try {
		const [itemsRes, masteryRes] = await Promise.all([
			fetch("/data/bartering/barter-items.json"),
			fetch("/data/bartering/parley-mastery.json"),
		]);
		if (!itemsRes.ok) throw new Error(`HTTP ${itemsRes.status} loading barter items`);
		if (!masteryRes.ok) throw new Error(`HTTP ${masteryRes.status} loading parley mastery`);
		const itemsData: BarterItemsData = await itemsRes.json();
		const masteryData: ParleyMasteryData = await masteryRes.json();
		barterItemsStore.set(itemsData);
		parleyMasteryStore.set(masteryData);

		// Pre-compute tier groups since this data never changes
		itemsByTierCache = {};
		for (const item of itemsData.items) {
			(itemsByTierCache[item.tier] ??= []).push(item);
		}
	} catch (error) {
		console.error("Failed to load barter data:", error);
	} finally {
		barterItemsLoadingStore.set(false);
	}
}

export function getItemsByTier(tier: BarterTier): BarterItemDef[] {
	return itemsByTierCache?.[tier] ?? [];
}

// ============== Barter Inventory ==============

const DEFAULT_INVENTORY: BarterInventory = {
	items: {},
	crowCoins: 0,
	lastUpdated: "",
};

export const barterInventoryStore = writable<BarterInventory>(DEFAULT_INVENTORY);
export const barterInventoryLoadingStore = writable<boolean>(true);

export async function loadBarterInventory(): Promise<void> {
	barterInventoryLoadingStore.set(true);
	try {
		const data = await loadFile<BarterInventory>("bartering:barter inventory", "load_barter_inventory");
		barterInventoryStore.set(data);
		allowSaves(BARTER_INVENTORY_GUARD);
	} catch (error) {
		console.error("Failed to load barter inventory:", error);
		barterInventoryStore.set(DEFAULT_INVENTORY);
		blockSaves(BARTER_INVENTORY_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_barter_inventory() }), "error", 10000);
	} finally {
		barterInventoryLoadingStore.set(false);
	}
}

async function writeBarterInventory(): Promise<void> {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(BARTER_INVENTORY_GUARD)) return;
	const data = get(barterInventoryStore);
	await invoke("save_barter_inventory", { data });
}

const debouncedSaveInventory = createDebouncedSave("barter inventory", writeBarterInventory);
/** Without the debounce, for a finished route. Same key: one file, one queue of writes. */
export const saveBarterInventoryNow = createOwedWrite("bartering:barter inventory", writeBarterInventory);

export function updateBarterItemQuantity(itemId: string, quantity: number): void {
	quantity = clampSavedInt(quantity); // Rust stores i32
	barterInventoryStore.update((inv) => {
		const items = { ...inv.items };
		if (quantity <= 0) {
			delete items[itemId];
		} else {
			items[itemId] = quantity;
		}
		return { ...inv, items, lastUpdated: new Date().toISOString() };
	});
	debouncedSaveInventory();
}

export function setCrowCoins(amount: number): void {
	barterInventoryStore.update((inv) => ({
		...inv,
		crowCoins: clampSavedInt(amount),
		lastUpdated: new Date().toISOString(),
	}));
	debouncedSaveInventory();
}

// ============== Barter Session Log ==============

export const barterLogStore = writable<BarterSession[]>([]);
export const barterLogLoadingStore = writable<boolean>(true);

export async function loadBarterLog(): Promise<void> {
	barterLogLoadingStore.set(true);
	try {
		const sessions = await loadFile<BarterSession[]>("bartering:barter log", "load_barter_log");
		barterLogStore.set(sessions);
		allowSaves(BARTER_LOG_GUARD);
	} catch (error) {
		console.error("Failed to load barter log:", error);
		barterLogStore.set([]);
		blockSaves(BARTER_LOG_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_barter_log() }), "error", 10000);
	} finally {
		barterLogLoadingStore.set(false);
	}
}

// No debounce — session logging is explicit user action, save immediately
export const BARTER_LOG_PENDING_KEY = "bartering:barter log";

const saveBarterLog = createOwedWrite(BARTER_LOG_PENDING_KEY, async () => {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(BARTER_LOG_GUARD)) return;
	await invoke("save_barter_log", { sessions: get(barterLogStore) });
});

export function logBarterSession(session: Omit<BarterSession, "id" | "timestamp">): void {
	const fullSession: BarterSession = {
		...session,
		id: generateId(),
		timestamp: new Date().toISOString(),
	};
	barterLogStore.update((log) => [fullSession, ...log]);
	saveBarterLog();
}

export function deleteBarterSession(id: string): void {
	barterLogStore.update((log) => log.filter((s) => s.id !== id));
	saveBarterLog();
}

// ============== Ship Progress ==============

export const shipUpgradesStore = writable<ShipUpgradesData | null>(null);
export const shipStatsStore = writable<ShipStatsData | null>(null);
export const shipMaterialRecipesStore = writable<ShipMaterialRecipesData | null>(null);
export const shipProgressStore = writable<ShipProgress[]>([]);
/**
 * Raw crafting-ingredient counts, keyed by recipe ingredient id.
 * Shared across every path on purpose — one pile of Lyngbakr's Bone serves
 * whichever Carrack you are building.
 */
export const shipIngredientsStore = writable<Record<string, number>>({});
export const shipProgressLoadingStore = writable<boolean>(true);

export async function loadShipData(): Promise<void> {
	try {
		const [upgradesRes, statsRes] = await Promise.all([
			fetch("/data/bartering/ship-upgrades.json"),
			fetch("/data/bartering/ship-stats.json"),
		]);
		shipUpgradesStore.set(await upgradesRes.json());
		shipStatsStore.set(await statsRes.json());
	} catch (error) {
		console.error("Failed to load ship data:", error);
	}

	// Recipes are an enhancement on top of the paths — loaded separately so a
	// failure here degrades the recipe expanders instead of blanking the whole pane.
	try {
		const res = await fetch("/data/bartering/ship-material-recipes.json");
		shipMaterialRecipesStore.set(await res.json());
	} catch (error) {
		console.error("Failed to load ship material recipes:", error);
	}
}

export async function loadShipProgress(): Promise<void> {
	shipProgressLoadingStore.set(true);
	try {
		const data = await loadFile<{ paths: ShipProgress[]; ingredients?: Record<string, number> }>(
			"bartering:ship progress",
			"load_ship_progress",
		);
		shipProgressStore.set(data.paths ?? []);
		shipIngredientsStore.set(data.ingredients ?? {});
		allowSaves(SHIP_PROGRESS_GUARD);
	} catch (error) {
		console.error("Failed to load ship progress:", error);
		shipProgressStore.set([]);
		shipIngredientsStore.set({});
		blockSaves(SHIP_PROGRESS_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_ship_progress() }), "error", 10000);
	} finally {
		shipProgressLoadingStore.set(false);
	}
}

const debouncedSaveShipProgress = createDebouncedSave("ship progress", async () => {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(SHIP_PROGRESS_GUARD)) return;
	const paths = get(shipProgressStore);
	const ingredients = get(shipIngredientsStore);
	// Both fields must be sent every time: the Rust struct re-serializes what it
	// was given, so omitting one would wipe it on disk.
	await invoke("save_ship_progress", { data: { paths, ingredients } });
});

/** Immutable find-or-create + mutate helper for ship progress */
function mutateShipProgress(variant: CarrackVariant, mutator: (progress: ShipProgress) => void): void {
	shipProgressStore.update((all) => {
		const idx = all.findIndex((p) => p.variant === variant);
		const progress: ShipProgress = idx >= 0
			? { ...all[idx], materials: { ...all[idx].materials }, completedStages: { ...all[idx].completedStages } }
			: { variant, materials: {}, completedStages: {} };
		mutator(progress);
		if (idx >= 0) {
			const updated = [...all];
			updated[idx] = progress;
			return updated;
		}
		return [...all, progress];
	});
	debouncedSaveShipProgress();
}

export function updateShipMaterial(variant: CarrackVariant, materialId: string, quantity: number): void {
	quantity = clampSavedInt(quantity); // Rust stores i32
	mutateShipProgress(variant, (p) => {
		if (quantity <= 0) {
			delete p.materials[materialId];
		} else {
			p.materials[materialId] = quantity;
		}
	});
}

/** Record how many of a raw crafting ingredient the player holds (all paths share it). */
export function updateShipIngredient(ingredientId: string, quantity: number): void {
	quantity = clampSavedInt(quantity); // Rust stores i32
	shipIngredientsStore.update((all) => {
		const next = { ...all };
		if (quantity <= 0) delete next[ingredientId];
		else next[ingredientId] = quantity;
		return next;
	});
	debouncedSaveShipProgress();
}

export function toggleShipStage(variant: CarrackVariant, stageId: string): void {
	mutateShipProgress(variant, (p) => {
		p.completedStages[stageId] = !p.completedStages[stageId];
	});
}

// ============== Sailor Roster ==============

export const sailorRosterStore = writable<Sailor[]>([]);
export const sailorRosterLoadingStore = writable<boolean>(true);

export async function loadSailorRoster(): Promise<void> {
	sailorRosterLoadingStore.set(true);
	try {
		const data = await loadFile<SailorRoster>("bartering:sailor roster", "load_sailor_roster");
		sailorRosterStore.set(data.sailors ?? []);
		allowSaves(SAILOR_ROSTER_GUARD);
	} catch (error) {
		console.error("Failed to load sailor roster:", error);
		sailorRosterStore.set([]);
		blockSaves(SAILOR_ROSTER_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_sailor_roster() }), "error", 10000);
	} finally {
		sailorRosterLoadingStore.set(false);
	}
}

const debouncedSaveSailors = createDebouncedSave("sailor roster", async () => {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(SAILOR_ROSTER_GUARD)) return;
	const sailors = get(sailorRosterStore);
	await invoke("save_sailor_roster", { data: { sailors } });
});

/** Sailor level is saved as i32 and ranges 1..10: whole, in range, NaN becomes 1. */
function clampSailorLevel(level: number): number {
	return Number.isFinite(level) ? Math.max(1, Math.min(10, Math.trunc(level))) : 1;
}
function finiteOrZero(n: number): number {
	return Number.isFinite(n) ? n : 0;
}

export function addSailor(name: string, level: number, speed: number, status: SailorStatus): void {
	sailorRosterStore.update((list) => [...list, {
		id: generateId(),
		name,
		level: clampSailorLevel(level),
		speed: finiteOrZero(speed),
		status,
	}]);
	debouncedSaveSailors();
}

export function updateSailor(id: string, updates: Partial<Omit<Sailor, "id">>): void {
	sailorRosterStore.update((list) =>
		list.map((s) => {
			if (s.id !== id) return s;
			const next = { ...s, ...updates };
			if (updates.level !== undefined) next.level = clampSailorLevel(updates.level);
			if (updates.speed !== undefined) next.speed = finiteOrZero(updates.speed);
			return next;
		})
	);
	debouncedSaveSailors();
}

export function removeSailor(id: string): void {
	sailorRosterStore.update((list) => list.filter((s) => s.id !== id));
	debouncedSaveSailors();
}
