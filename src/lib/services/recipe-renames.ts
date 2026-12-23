/**
 * Recipe rows that were removed because another row is the same recipe (alchemy 2026-12-15, cooking
 * 2026-12-16): saved plans, the craft queue, favorites and log entries that still point at the old id
 * are moved to the kept recipe when they load. Pure; the stores call these on load.
 *
 * Also items whose name in the data was corrected to the game's name (2026-12-16). The inventory is
 * keyed by name, so the stock moves; recipe ids stay, so plans, the queue and favorites keep working
 * and only take the new name. The searches still find an item by its old name (`nameMatches`).
 */

import { clampSavedInt } from "$lib/utils/quantity";

/** Removed recipe id -> kept recipe id and name. */
export const RENAMED_RECIPES: Record<string, { id: string; name: string }> = {
	// The WON, BON and JIN Glorious Crystals of Courage and Olucas' Crystal for Ignore
	// Knockback Resistance were retired without successors (owner, 2026-12-22). Saved references
	// to them keep their ids and names.
	elixir_of_deep_sea: { id: "perfume_of_deep_sea", name: "Perfume of Deep Sea" },
	khalk_s_elixir: { id: "perfume_of_khalk", name: "Perfume of Khalk" },
	spirit_perfume_elixir: { id: "perfume_of_spirits", name: "Perfume of Spirits" },
	imperfect_alchemy_stone: {
		id: "imperfect_alchemy_stone_of_destruction",
		name: "Imperfect Alchemy Stone of Destruction",
	},
	// Their old names are in RENAMED_ITEMS below.
	rb_mushroom_sandwich: { id: "rainbow_button_mushroom_sandwich", name: "Rainbow Button Mushroom Sandwich" },
	roasted_ginkgo: { id: "roasted_silver_apricot", name: "Roasted Silver Apricot" },
	// The game has no Coral Couch; the sheet's name is read as the Coral Sofa of the Coral set (owner, 2026-12-17, inferred).
	coral_couch: { id: "coral_sofa", name: "Coral Sofa" },
};

const OLD_NAMES: Array<[string, string]> = [
	["elixir of deep sea", "elixir_of_deep_sea"],
	["khalk's elixir", "khalk_s_elixir"],
	["spirit perfume elixir", "spirit_perfume_elixir"],
	["imperfect alchemy stone", "imperfect_alchemy_stone"],
];

/**
 * Corrected ingredient spellings: [old spelling, the item's name]. The old one was the recipe data's
 * item id (or, for Fruit of Nature, the name shown), so stock may be saved under it. Old spellings
 * stay here for good: an old backup or CSV file can still bring one in.
 */
export const RENAMED_ITEMS: ReadonlyArray<readonly [string, string]> = [
	["Hp Potion Small", "HP Potion (Small)"],
	["Hp Potion Medium", "HP Potion (Medium)"],
	["Mp Potion Small", "MP Potion (Small)"],
	["Mp Potion Medium", "MP Potion (Medium)"],
	["Red Spotted Amanita", "Red-spotted Amanita"],
	["Black Stone Armor", "Black Stone (Armor)"],
	["Black Stone Weapon", "Black Stone (Weapon)"],
	["Full Bodied Exotic Wine", "Full-bodied Makgeolli"], // via "Full-Bodied Exotic Wine"; the game renamed it
	["High Quality Carrot", "High-Quality Carrot"],
	["Magic Crystal Vision", "Magic Crystal - Vision"],
	["Top Quality Cooking Honey", "Top-Quality Cooking Honey"],
	["Fugitive Khalks Horn", "Fugitive Khalk's Horn"],
	["Fruits of Nature", "Fruit of Nature"],
	["Blue Whale Oil", "Great Ocean Oil"], // the game renamed it 2026-09-03; same game id 9727
	// One name per item (owner, 2026-12-16): the data had both names for one game id.
	["Addis", "Black Essence: Addis"],
	["Harphia", "Black Essence: Harphia"],
	["Cobelinus", "Black Essence: Cobelinus"],
	["Viper", "Black Essence: Viper"],
	["Hystria", "Black Essence: Hystria"],
	["Carmae", "Black Essence: Carmae"],
	["Belladonna Elephant Hide", "Elephant Hide"],
	["Racoon Blood", "Raccoon Blood"],
	["Cheetah Blood", "Cheetah Dragon Blood"],
	["Kuku Blood", "Kuku Bird Blood"],
	["Oil of Regeneration 2", "Oil of Regeneration"], // a second recipe for the same oil
	["Reptile Meat", "Lizard Meat"],
	["Exotic Makgeolli", "Makgeolli"],
	["Rb Mushroom Sandwich", "Rainbow Button Mushroom Sandwich"],
	["Rb Mushroom Cheese Melt", "Rainbow Button Mushroom Cheese Melt"],
	["Latent Aura", "Latent Boss Aura"],
	["Fresh Peach Flower Petal", "[Event] Fresh Cherry Blossom Petal"],
	["Vibrant Peach Flower Branch", "[Event] Vibrant Cherry Blossom Branch"],
	["Ginkgo", "Silver Apricot"],
	["Roasted Ginkgo", "Roasted Silver Apricot"],
	// Missing apostrophes.
	["Hunters Salad", "Hunter's Salad"],
	["Khalks Fermented Wine", "Khalk's Fermented Wine"],
	// The game's names (owner, 2026-12-16); ids from the bdocodex item list. The Map, Ring Piece and
	// Compass Parts names are shared by several game ids (4 / 5 / 3); each of our rows keeps its id.
	["Full-Bodied Exotic Wine", "Full-bodied Makgeolli"],
	["Arenda's Special Base", "Arenda's Special Synthesis Base"],
	["Map of Unknown Piece", "Archaeologist's Map Piece"],
	["Upgraded Compass Parts", "Lafi Bedmountain's Upgraded Compass Parts"],
	["Rich Merchant's Ring Piece", "Al Yurad's Ring Piece"],
	["Forgotten Limbo Seal", "Forgotten Limbo Box"],
	["Coral Couch", "Coral Sofa"], // inferred from the Coral furniture set (owner, 2026-12-17); game ids 1204 and 28164
];

/** Old name, lowercased -> the name the data uses. */
const NEW_NAME = new Map<string, string>([
	...OLD_NAMES.map(([name, id]) => [name, RENAMED_RECIPES[id].name] as const),
	...RENAMED_ITEMS.map(([old, name]) => [old.toLowerCase(), name] as const),
]);

/** The name the data uses, lowercased -> its old names, lowercased. */
const FORMER_NAMES = new Map<string, string[]>();
for (const [old, name] of NEW_NAME) {
	const key = name.toLowerCase();
	FORMER_NAMES.set(key, [...(FORMER_NAMES.get(key) ?? []), old]);
}

/** The name test of every search: `query` (trimmed, lowercased) is in the name or in an old name of the item. */
export function nameMatches(name: string, query: string): boolean {
	const key = name.toLowerCase();
	return key.includes(query) || (FORMER_NAMES.get(key)?.some((old) => old.includes(query)) ?? false);
}

/** The kept id for a recipe id (unchanged when it was not removed). */
export function renamedRecipeId(id: string): string {
	return RENAMED_RECIPES[id]?.id ?? id;
}

/** The name the data uses for a recipe name (unchanged when it was not removed or renamed). */
export function renamedRecipeName(name: string): string {
	return NEW_NAME.get(name.toLowerCase()) ?? name;
}

/** Favorites: ids moved to the kept recipe, duplicates dropped. */
export function remapFavorites(ids: string[]): string[] {
	return [...new Set(ids.map(renamedRecipeId))];
}

interface PlanLike {
	goalRecipeId: string;
	goalRecipeName: string;
	completedSteps: string[];
}

/** Saved plans: goal and completed-step ids moved to the kept recipe, the goal's name to the current one. */
export function remapPlans<T extends PlanLike>(plans: T[]): T[] {
	return plans.map((p) => ({
		...p,
		goalRecipeId: renamedRecipeId(p.goalRecipeId),
		goalRecipeName: renamedRecipeName(p.goalRecipeName),
		completedSteps: [...new Set(p.completedSteps.map(renamedRecipeId))],
	}));
}

interface BatchLike {
	recipeId: string;
	recipeName: string;
	quantity: number;
}

/** Craft queue: batches moved to the kept recipe; two batches that now share a recipe are added together. */
export function remapQueue<T extends BatchLike>(batches: T[]): T[] {
	const byRecipe = new Map<string, T>();
	for (const b of batches) {
		const recipeId = renamedRecipeId(b.recipeId);
		const same = byRecipe.get(recipeId);
		// Two valid saved quantities can exceed the Rust i32 limit together.
		if (same) same.quantity = clampSavedInt(same.quantity + b.quantity);
		else byRecipe.set(recipeId, { ...b, recipeId, recipeName: renamedRecipeName(b.recipeName) });
	}
	return [...byRecipe.values()];
}

/** Inventory-key form for matching: case, curly apostrophes, dropped apostrophes and underscores all fold together. */
function looseKey(key: string): string {
	return key.toLowerCase().replace(/[\u2019\u2018`']/g, "").replace(/_/g, " ").trim();
}

// Loose old name, id or spelling -> kept inventory key (the lowercased kept name).
const INVENTORY_REMAP = new Map<string, string>();
for (const [name, id] of OLD_NAMES) {
	const target = RENAMED_RECIPES[id].name.toLowerCase();
	INVENTORY_REMAP.set(looseKey(name), target);
	INVENTORY_REMAP.set(looseKey(id), target);
}
for (const [old, name] of RENAMED_ITEMS) INVENTORY_REMAP.set(looseKey(old), name.toLowerCase());

/** The kept inventory key for a key held under a removed name, id or old spelling (undefined when it is not one). */
export function renamedInventoryKey(key: string): string | undefined {
	return INVENTORY_REMAP.get(looseKey(key));
}

/**
 * Inventory stock: quantities under a removed name, id or old spelling are added to the kept key and
 * the old key is removed. Returns the same Map when nothing moved, so callers save only on change.
 */
export function remapInventory(
	inventory: Map<string, number>,
	clamp: (n: number) => number,
): { inventory: Map<string, number>; moved: number } {
	let next: Map<string, number> | null = null;
	let moved = 0;
	for (const [key, qty] of inventory) {
		const target = renamedInventoryKey(key);
		if (target === undefined || target === key) continue;
		next ??= new Map(inventory);
		next.delete(key);
		next.set(target, clamp((next.get(target) ?? 0) + qty));
		moved++;
	}
	return { inventory: next ?? inventory, moved };
}
