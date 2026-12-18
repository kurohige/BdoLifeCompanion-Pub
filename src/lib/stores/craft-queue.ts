/**
 * Craft queue — the Queued card on the Crafting screen (spec 5a, Phase 4).
 *
 * Batches are (recipe, quantity) rows. Per-batch ETA comes from a
 * user-tunable seconds-per-craft figure (persisted with the queue) because
 * the recipe catalog carries no craft-time data. Persistence mirrors the
 * planner: one JSON file via load/save commands, saves debounced 300ms.
 */

import { writable, get } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { generateId } from "$lib/utils/id";
import { debouncedPendingSave } from "$lib/services/pending-saves";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";
import { remapQueue } from "$lib/services/recipe-renames";
import { clampSavedInt } from "$lib/utils/quantity";
import type { RecipeCategory } from "$lib/models/recipe";

export interface CraftQueueBatch {
	id: string;
	recipeId: string;
	recipeName: string;
	category: RecipeCategory;
	quantity: number;
}

export const craftQueueStore = writable<CraftQueueBatch[]>([]);
export const craftQueueSecPerCraftStore = writable<number>(10);

// Registered with services/pending-saves while waiting, so quitting inside
// the 300ms debounce still writes the queue.
const GUARD_KEY = "craft-queue";

const debouncedSave = debouncedPendingSave(
	"craft-queue",
	async () => {
		// The file could not be read this session: never overwrite it with the fallback.
		if (savesBlocked(GUARD_KEY)) return;
		await invoke<void>("save_craft_queue", {
			batches: get(craftQueueStore),
			secPerCraft: get(craftQueueSecPerCraftStore),
		});
	},
	300,
	(error) => {
		console.error("Failed to save craft queue:", error);
		showSaveFailure(m.toast_save_failed({ label: m.toast_label_craft_queue() }), "craft-queue");
	},
);

export async function loadCraftQueue(): Promise<void> {
	try {
		const data = await loadFile<{ batches: CraftQueueBatch[]; secPerCraft: number }>("craft-queue", "load_craft_queue");
		craftQueueStore.set(remapQueue(data.batches ?? []));
		craftQueueSecPerCraftStore.set(data.secPerCraft > 0 ? data.secPerCraft : 10);
		allowSaves(GUARD_KEY);
	} catch (error) {
		console.error("Failed to load craft queue:", error);
		blockSaves(GUARD_KEY);
		showToast(m.toast_load_failed_no_save({ label: m.toast_label_craft_queue() }), "error", 10000);
	}
}

/** Add a recipe to the queue; an existing batch for the same recipe grows instead. */
export function addToQueue(recipeId: string, recipeName: string, category: RecipeCategory, quantity: number): void {
	craftQueueStore.update((batches) => {
		const existing = batches.find((b) => b.recipeId === recipeId);
		if (existing) {
			return batches.map((b) => (b.recipeId === recipeId ? { ...b, quantity: clampSavedInt(b.quantity + quantity) } : b));
		}
		return [...batches, { id: generateId(), recipeId, recipeName, category, quantity: clampSavedInt(quantity) }];
	});
	debouncedSave();
}

export function removeFromQueue(batchId: string): void {
	craftQueueStore.update((batches) => batches.filter((b) => b.id !== batchId));
	debouncedSave();
}

/**
 * Change a batch's amount. An amount of 0 or less changes nothing: this is called on every key press
 * of the amount box, where 100 -> "00" while retyping must not remove the row. Rows leave with the
 * remove button (`removeFromQueue`).
 */
export function setQueueQuantity(batchId: string, quantity: number): void {
	const whole = clampSavedInt(quantity);
	if (whole <= 0) return;
	craftQueueStore.update((batches) =>
		batches.map((b) => (b.id === batchId ? { ...b, quantity: whole } : b)),
	);
	debouncedSave();
}

export function setSecPerCraft(value: number): void {
	craftQueueSecPerCraftStore.set(Math.max(1, Math.min(600, value)));
	debouncedSave();
}

export function clearQueue(): void {
	craftQueueStore.set([]);
	debouncedSave();
}
