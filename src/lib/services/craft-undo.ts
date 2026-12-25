/**
 * Logging a craft, and taking it back.
 *
 * `logCraft` is the whole "Save & Consume" step (log row, ingredients out, product in,
 * running-session counters) and returns an `UndoHandle` holding what really changed.
 * `undoLoggedCraft` reverses exactly that as DELTAS on the current stock, never as a
 * snapshot, because the stock may have been edited or another craft logged since.
 * Nothing here depends on a component being mounted.
 */

import { get } from "svelte/store";
import type { Recipe } from "$lib/models/recipe";
import { isAdditionalOutputs, type CraftExtras, type RecipeClock } from "$lib/models/session-sharing";
import { planRecipeConsumption } from "$lib/services/ingredient-allocation";
import { inventoryKey } from "$lib/services/inventory-keys";
import { clampSavedInt } from "$lib/utils/quantity";
import { inventoryStore, updateInventory } from "$lib/stores/inventory";
import { addCraftingSession, craftingLogStore, deleteCraftingSession } from "$lib/stores/crafting-log";
import {
	craftingSessionStore, linkStoppedRecipeCraft, markCraftingSessionMixed, recordCraftInSession,
	reverseCraftInSession, stopCraftingSession, stoppedRecipeCraftingSessionStore,
} from "$lib/stores/crafting-session";

export interface UndoHandle {
	/** The log row this craft wrote. */
	logId: string;
	/** Item name shown to the user for the product. */
	productName: string;
	/** Inventory key the product went into. */
	productKey: string;
	/** What was really added to the product's stock (a cap can make it less than yielded). */
	productAdded: number;
	/** What was really taken, per inventory key (a short slot took only what was there). */
	taken: ReadonlyMap<string, number>;
	crafted: number;
	yielded: number;
	/** The live session that counted this craft, or null when none was running. */
	liveSessionId: string | null;
}

export interface LogCraftInput extends CraftExtras {
	recipe: Recipe;
	category: string;
	mastery: number;
	crafted: number;
	yielded: number;
	canCraft: number;
	/** Estimated market silver for the whole craft, or undefined when the product has no price. */
	silver?: number;
}

export interface LogCraftOptions {
	conflict?: "finish-first" | "log-separately";
	stoppedTimerId?: string;
}

type CraftIdentity = Pick<LogCraftInput, "recipe" | "category">;

function isTimedRecipe(clock: RecipeClock, craft: CraftIdentity): boolean {
	return clock.category === craft.category && clock.recipeId === craft.recipe.id;
}

/** A different recipe must get an explicit decision before its stock or log changes. */
export function getCraftLogConflict(craft: CraftIdentity): RecipeClock | null {
	const clock = get(craftingSessionStore)?.recipeClock;
	return clock && !isTimedRecipe(clock, craft) ? clock : null;
}

/** Log a craft exactly as the logger always did, and return what an undo needs. */
export function logCraft(input: LogCraftInput, options: LogCraftOptions = {}): UndoHandle {
	const { recipe, crafted, yielded, additionalOutputs } = input;
	if (additionalOutputs !== undefined && !isAdditionalOutputs(additionalOutputs)) {
		throw new TypeError("Invalid crafting outputs");
	}
	const stopped = options.stoppedTimerId === undefined ? null : get(stoppedRecipeCraftingSessionStore);
	if (options.stoppedTimerId !== undefined
		&& (!stopped || stopped.clock.timerId !== options.stoppedTimerId || !isTimedRecipe(stopped.clock, input))) {
		throw new TypeError("Craft does not match the stopped timer");
	}
	const conflict = getCraftLogConflict(input);
	if (conflict && options.conflict !== "finish-first" && options.conflict !== "log-separately") {
		throw new TypeError("Choose how to handle the active recipe timer first");
	}
	const plan = planRecipeConsumption(recipe, crafted, get(inventoryStore));
	if (conflict && options.conflict === "finish-first") stopCraftingSession();
	const live = get(craftingSessionStore);
	const activeClock = live?.recipeClock;
	const matchingClock = activeClock && isTimedRecipe(activeClock, input) ? activeClock : null;
	const timerId = stopped?.clock.timerId ?? matchingClock?.timerId;
	const logId = addCraftingSession(
		recipe.id,
		recipe.name,
		input.category,
		input.mastery,
		crafted,
		yielded,
		input.canCraft,
		input.silver,
		{ additionalOutputs, timing: timerId ? { timerId } : undefined },
	);

	const productKey = inventoryKey(recipe.name);
	const taken = new Map<string, number>();
	let productAdded = 0;
	// One update, one save. Real amounts are measured against the stock, not assumed.
	updateInventory((inv) => {
		for (const [id, amount] of plan.uses) {
			const key = inventoryKey(id);
			const had = inv.get(key) ?? 0;
			const left = Math.max(0, had - amount);
			if (left === 0) inv.delete(key);
			else inv.set(key, left);
			if (had - left > 0) taken.set(key, (taken.get(key) ?? 0) + (had - left));
		}
		const had = inv.get(productKey) ?? 0;
		const now = clampSavedInt(had + yielded);
		inv.set(productKey, now);
		productAdded = now - had;
		return inv;
	});

	const member = { logId, yielded: clampSavedInt(yielded) };
	if (stopped) linkStoppedRecipeCraft(stopped.clock.timerId, member);
	if (conflict && options.conflict === "log-separately") markCraftingSessionMixed(conflict.timerId);
	recordCraftInSession(crafted, yielded, matchingClock ? member : undefined);

	return {
		logId,
		productName: recipe.name,
		productKey,
		productAdded,
		taken,
		crafted,
		yielded,
		liveSessionId: live ? live.id : null,
	};
}

export interface UndoResult {
	/**
	 * "nothing": the log row is gone. "product-used": some of the product is already
	 * spent, so returning the ingredients would create stock. Both change nothing.
	 */
	status: "undone" | "nothing" | "product-used";
}

export function undoLoggedCraft(h: UndoHandle): UndoResult {
	// The row is the proof that this craft is still standing. Without it (deleted,
	// log cleared, all data cleared) returning ingredients would invent stock.
	if (!get(craftingLogStore).some((s) => s.id === h.logId)) {
		return { status: "nothing" };
	}
	// All or nothing: if any of the product is gone, the ingredients are not given back.
	if ((get(inventoryStore).get(h.productKey) ?? 0) < h.productAdded) {
		return { status: "product-used" };
	}

	updateInventory((inv) => {
		// 1. The product first.
		setQty(inv, h.productKey, (inv.get(h.productKey) ?? 0) - h.productAdded);
		// 2. Then the ingredients (the product may be one of them).
		for (const [key, qty] of h.taken) setQty(inv, key, clampSavedInt((inv.get(key) ?? 0) + qty));
		return inv;
	});

	deleteCraftingSession(h.logId);
	if (h.liveSessionId) reverseCraftInSession(h.liveSessionId, h.crafted, h.yielded);
	return { status: "undone" };
}

function setQty(inv: Map<string, number>, key: string, qty: number): void {
	if (qty <= 0) inv.delete(key);
	else inv.set(key, qty);
}
