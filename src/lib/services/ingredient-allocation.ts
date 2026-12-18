/**
 * Which items a logged craft takes out of stock.
 *
 * Owner decision (2026-12-13): the listed ingredient goes first, then its
 * object-format alternatives, in recipe order, until the need is met. A slot the
 * whole stock cannot meet takes what is there and floors at 0 (nothing goes
 * negative). Ingredient groups ("Meat", "Fish") have no member lists yet, so a
 * group slot takes only its listed item.
 *
 * An alternative has its own per-craft amount (36 Fisher's Elixir or 12 Skilled
 * Fisher's Elixir), so what an alternative covers is converted by the ratio of the
 * amounts: one Skilled Elixir stands in for 36 / 12 = 3 listed ones. Whole items
 * only leave the inventory, so a converted quantity rounds up.
 *
 * Pure: reads the stock, returns what to take, never writes.
 */

import type { IngredientRef, Recipe } from "$lib/models/recipe";
import { inventoryKey } from "./inventory-keys";
import { heldOf, validAlternatives, type Inventory } from "./recipe-stock";

/** Float noise below this counts as "met". */
const EPSILON = 1e-9;

export interface SlotAllocation {
	/** Inventory key -> quantity to take. Only items with something to take. */
	uses: Map<string, number>;
	/** Need left after the whole stock, in units of the listed item. 0 when met. */
	shortfall: number;
}

/**
 * Allocate `needed` units of the listed ingredient (`primary`, `amount` per craft)
 * across the listed item and then `alternatives` in order.
 */
export function allocateIngredientUse(
	needed: number,
	primary: { itemId: string; amount: number },
	alternatives: ReadonlyArray<{ itemId: string; amount: number }>,
	stock: Inventory,
): SlotAllocation {
	const uses = new Map<string, number>();
	let remaining = needed > 0 && Number.isFinite(needed) ? needed : 0;
	const primaryKey = inventoryKey(primary.itemId);

	const take = (itemId: string, qty: number) => {
		if (qty <= 0) return;
		const key = inventoryKey(itemId);
		uses.set(key, (uses.get(key) ?? 0) + qty);
	};

	take(primary.itemId, Math.min(heldOf(stock, primary.itemId), remaining));
	remaining -= uses.get(primaryKey) ?? 0;

	for (const alt of alternatives) {
		if (remaining <= EPSILON) break;
		const key = inventoryKey(alt.itemId);
		// The listed item again, or an alternative already used by this slot.
		if (key === primaryKey || uses.has(key)) continue;
		if (!(alt.amount > 0)) continue;
		const perPrimary = primary.amount > 0 ? alt.amount / primary.amount : 1;
		const altNeeded = Math.ceil(remaining * perPrimary - EPSILON);
		const altTaken = Math.min(heldOf(stock, alt.itemId), altNeeded);
		if (altTaken <= 0) continue;
		take(alt.itemId, altTaken);
		remaining -= altTaken / perPrimary;
	}

	return { uses, shortfall: remaining > EPSILON ? remaining : 0 };
}

export interface RecipeConsumption {
	/** Inventory key -> total quantity to take across all slots. */
	uses: Map<string, number>;
	/** Slots the stock cannot meet: the listed item, what is held of it, what was needed. */
	short: Array<{ itemId: string; held: number; need: number }>;
}

/**
 * What logging `crafted` crafts of `recipe` takes. Slots are allocated one after
 * the other against a working copy of the stock, so an item two slots name is
 * never counted twice.
 */
export function planRecipeConsumption(
	recipe: Recipe,
	crafted: number,
	inventory: Inventory,
): RecipeConsumption {
	const working = new Map(inventory);
	const uses = new Map<string, number>();
	const short: RecipeConsumption["short"] = [];

	for (const ing of recipe.ingredients as IngredientRef[]) {
		const need = ing.amount * crafted;
		const slot = allocateIngredientUse(need, ing, validAlternatives(ing), working);
		for (const [key, qty] of slot.uses) {
			uses.set(key, (uses.get(key) ?? 0) + qty);
			working.set(key, Math.max(0, (working.get(key) ?? 0) - qty));
		}
		if (slot.shortfall > 0) short.push({ itemId: ing.itemId, held: heldOf(inventory, ing.itemId), need });
	}
	return { uses, short };
}
