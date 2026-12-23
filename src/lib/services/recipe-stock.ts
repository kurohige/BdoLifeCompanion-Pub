/**
 * What the player holds against a recipe: crafts possible, which slots count as
 * stocked, and the alternatives line under an ingredient row.
 *
 * Pure. One rule runs through all of it (docs/ITEM_DATA_DESIGN.md, "Phase B mockup:
 * approved decisions"): a slot is covered when the listed item OR any object-format
 * alternative reaches its own amount. `calculateCanCraft`, the stocked count and the
 * row's short state all use that same rule, so the page cannot say "4 craftable" next
 * to a rust row (the bug this phase fixes). `recipe-stock.test.ts` proves they agree.
 */

import type { AlternativeIngredient, IngredientRef, Recipe } from "$lib/models/recipe";
import { getHeldQuantity, inventoryKey } from "./inventory-keys";

export type Inventory = ReadonlyMap<string, number>;

/** Held quantity, by the canonical inventory key (the lookup the Planner uses too). */
export function heldOf(inventory: Inventory, name: string): number {
	return getHeldQuantity(name, inventory);
}

/** Object-format alternatives only: string entries (legacy) and zero amounts are skipped. */
export function validAlternatives(ingredient: IngredientRef): AlternativeIngredient[] {
	const out: AlternativeIngredient[] = [];
	if (!Array.isArray(ingredient.alternatives)) return out;
	for (const alt of ingredient.alternatives) {
		if (typeof alt === "object" && alt !== null && alt.itemId && alt.amount > 0) out.push(alt);
	}
	return out;
}

/** One choice per inventory key. Display-only group members have no recipe rate. */
export function stockAlternatives(ingredient: IngredientRef): AlternativeIngredient[] {
	const seen = new Set([inventoryKey(ingredient.itemId)]);
	return validAlternatives(ingredient).filter(({ itemId, amount }) => {
		const key = inventoryKey(itemId);
		if (seen.has(key) || !Number.isFinite(amount)) return false;
		seen.add(key);
		return true;
	});
}

/** Each item must supply whole crafts by itself. Leftovers never combine across choices. */
export function craftsFromSlot(ingredient: IngredientRef, inventory: Inventory): number {
	const direct = ingredient.amount > 0 ? Math.floor(heldOf(inventory, ingredient.itemId) / ingredient.amount) : 0;
	if (!ingredient.alternatives?.length) return direct;
	return stockAlternatives(ingredient).reduce(
		(total, item) => total + Math.floor(heldOf(inventory, item.itemId) / item.amount), direct,
	);
}

/** How many times the recipe can be crafted from the inventory (the smallest slot wins). */
export function calculateCanCraft(recipe: Recipe | null | undefined, inventory: Inventory): number {
	if (!recipe) return 0;
	let min = Infinity;
	for (const ingredient of recipe.ingredients) {
		min = Math.min(min, craftsFromSlot(ingredient, inventory));
	}
	return min === Infinity ? 0 : min;
}

/** True when the listed item or one alternative holds enough for one craft. */
export function isSlotCovered(ingredient: IngredientRef, inventory: Inventory): boolean {
	return craftsFromSlot(ingredient, inventory) >= 1;
}

/** Slots that hold enough for one craft, an alternative counting as much as the listed item. */
export function stockedSlotCount(recipe: Recipe | null | undefined, inventory: Inventory): number {
	if (!recipe) return 0;
	let stocked = 0;
	for (const ingredient of recipe.ingredients) {
		if (isSlotCovered(ingredient, inventory)) stocked++;
	}
	return stocked;
}

/**
 * Rust is kept for a shortfall that matters: a recipe with nothing of any ingredient
 * held (listed or alternative) is simply unstocked, so its rows stay neutral.
 */
export function anyIngredientHeld(recipe: Recipe | null | undefined, inventory: Inventory): boolean {
	if (!recipe) return false;
	return recipe.ingredients.some(
		(ing) =>
			heldOf(inventory, ing.itemId) > 0 || validAlternatives(ing).some((alt) => heldOf(inventory, alt.itemId) > 0),
	);
}

/** The row's short state: something is held in the recipe, and this slot is not covered. */
export function isSlotShort(ingredient: IngredientRef, recipe: Recipe, inventory: Inventory): boolean {
	return anyIngredientHeld(recipe, inventory) && !isSlotCovered(ingredient, inventory);
}

// ── The alternatives line ──

export interface AlternativeToken {
	itemId: string;
	held: number;
	need: number;
	/** The alternative's amount differs from the slot's: show "held / need". */
	showNeed: boolean;
	/** Holds enough for the slot on its own. */
	covers: boolean;
}

export interface AlternativesLine {
	/** "any": the slot is an ingredient group (Starch). "or": a real item with a substitute. */
	lead: "any" | "or";
	tokens: AlternativeToken[];
}

/**
 * The line under an ingredient row, or null when the slot has no alternatives.
 * Order: covering ones first (most crafts first), then held ones (most first), then
 * the rest in data order.
 */
export function alternativesLine(
	ingredient: IngredientRef,
	inventory: Inventory,
	isGroup: boolean,
): AlternativesLine | null {
	const alts = validAlternatives(ingredient);
	if (alts.length === 0) return null;
	const tokens: AlternativeToken[] = alts.map((alt) => {
		const held = heldOf(inventory, alt.itemId);
		return {
			itemId: alt.itemId,
			held,
			need: alt.amount,
			showNeed: alt.amount !== ingredient.amount,
			covers: held >= alt.amount,
		};
	});
	const covering = tokens
		.filter((t) => t.covers)
		.sort((a, b) => Math.floor(b.held / b.need) - Math.floor(a.held / a.need));
	const partial = tokens.filter((t) => !t.covers && t.held > 0).sort((a, b) => b.held - a.held);
	const zero = tokens.filter((t) => t.held === 0);
	return { lead: isGroup ? "any" : "or", tokens: [...covering, ...partial, ...zero] };
}
