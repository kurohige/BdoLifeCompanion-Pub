/**
 * The old fruits (owner, 2026-12-16): no recipe takes them any more, but Inventory still holds stock
 * of them, and a row looks its picture and name up in the alchemy items. Each had Fruit of Nature's
 * name and picture there, so every old fruit showed the picture of Fruit of Nature.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

import type { RecipeCatalog } from "$lib/models/recipe-catalog";
import { recipeRepository } from "$lib/services/recipe-repository";
import { itemDisplayName } from "$lib/services/inventory-keys";
import { EXCHANGED_FOR_FRUIT_OF_NATURE, exchangesForFruitOfNature } from "$lib/services/item-hints";

const staticRoot = resolve(__dirname, "../../../static");

/** [item id in alchemy.json, the game's name, picture]. */
const FRUITS: Array<[string, string, string]> = [
	["fruit_of_abundance", "Fruit of Abundance", "items/Fruit_of_Abundance.png"],
	["fruit_of_crimson_flame", "Fruit of Crimson Flame", "items/Fruit_of_Crimson_Flame.png"],
	["fruit_of_destruction", "Fruit of Destruction", "items/Fruit_of_Destruction.png"],
	["fruit_of_enchantment", "Fruit of Enchantment", "items/Fruit_of_Enchantment.png"],
	["fruit_of_magic_power", "Fruit of Magic Power", "items/Fruit_of_Magic_Power.png"],
	["fruit_of_nature", "Fruit of Nature", "items/Fruit_of_Nature.png"],
	["fruit_of_perfection", "Fruit of Perfection", "items/Fruit_of_Perfection.png"],
	["fruit_of_the_sun", "Fruit of the Sun", "items/Fruit_of_the_Sun.png"],
];

let alchemy: RecipeCatalog;

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => JSON.parse(readFileSync(staticRoot + url, "utf8")) }));
	alchemy = (await recipeRepository.loadAll()).get("alchemy")!;
});

describe("old fruits in the alchemy items", () => {
	it.each(FRUITS)("%s has its own name and picture", (id, name, image) => {
		const item = alchemy.itemFor(id);
		expect(item.name).toBe(name);
		expect(item.image).toBe(image);
		expect(existsSync(resolve(staticRoot, image))).toBe(true);
	});

	it("an Inventory row (its key is the lowercased name) finds its own picture and name", () => {
		for (const [, name, image] of FRUITS) {
			const key = name.toLowerCase();
			expect(alchemy.itemFor(key).image, name).toBe(image);
			expect(itemDisplayName(key, { names: new Map() } as never, [alchemy]), name).toBe(name);
		}
	});

	it("no two fruits share a picture, and the recipes still take Fruit of Nature only", () => {
		expect(new Set(FRUITS.map(([, , image]) => image)).size).toBe(FRUITS.length);
		const used = new Set(
			alchemy.recipes.flatMap((r) => r.ingredients.flatMap((i) => [i, ...(i.alternatives ?? [])].map((a) => a.itemId.toLowerCase()))),
		);
		for (const [, name] of FRUITS) expect(used.has(name.toLowerCase()), name).toBe(name === "Fruit of Nature");
	});

	it("the old-fruit exchange hint is unchanged", () => {
		expect([...EXCHANGED_FOR_FRUIT_OF_NATURE].sort()).toEqual(
			["deep sea fruit", "fruit of abundance", "fruit of crimson flame", "fruit of destruction", "fruit of enchantment", "fruit of magic power", "fruit of perfection", "fruit of the sun"],
		);
		expect(exchangesForFruitOfNature("Fruit of Nature")).toBe(false);
	});
});
