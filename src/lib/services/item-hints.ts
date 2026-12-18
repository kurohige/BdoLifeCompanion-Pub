/**
 * A line under an item that says what it is good for, when its name alone misleads. Pure: it returns
 * whether the hint applies, the component resolves the message key.
 *
 * Old fruits: no recipe takes them since the game merged the fruits into Fruit of Nature, so stock of
 * them is not counted as Fruit of Nature (owner, 2026-12-16). The list is every item whose stored game
 * text says so; item-hints.test.ts compares the two. The old traces have no stored text, so no hint.
 */
import { inventoryKey } from "./inventory-keys";

/** Inventory keys of the items the Black Spirit exchanges for Fruit of Nature. */
export const EXCHANGED_FOR_FRUIT_OF_NATURE: ReadonlySet<string> = new Set([
	"fruit of crimson flame",
	"fruit of abundance",
	"fruit of the sun",
	"fruit of enchantment",
	"fruit of magic power",
	"fruit of perfection",
	"fruit of destruction",
	"deep sea fruit",
]);

export function exchangesForFruitOfNature(name: string): boolean {
	return EXCHANGED_FOR_FRUIT_OF_NATURE.has(inventoryKey(name));
}
