import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inventoryKey } from "./inventory-keys";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const alchemy = read("recipes/alchemy.json") as {
	recipes: { id: string; ingredients: { itemId: string; amount: number; alternatives?: { itemId: string; amount: number }[] }[] }[];
	items: { id: string; name: string }[];
};
const NAME = "Khalk Blood";

describe("Khalk Blood as an alternative", () => {
	const slots = alchemy.recipes.flatMap((r) => r.ingredients.map((i) => ({ r, i })));
	const withKhalk = slots.filter(({ i }) => (i.alternatives ?? []).some((a) => a.itemId === NAME));

	it("is listed in exactly five slots, all of the group Blood 4", () => {
		expect(withKhalk).toHaveLength(5);
		for (const { i } of withKhalk) expect(i.itemId).toBe("Blood 4");
		expect(slots.filter(({ i }) => i.itemId === "Blood 4")).toHaveLength(5);
	});

	it("takes the same amount as the slot (1 to 1) and sits in the object format", () => {
		for (const { i, r } of withKhalk) {
			const alt = i.alternatives!.find((a) => a.itemId === NAME)!;
			expect(alt.amount, r.id).toBe(i.amount);
			expect(typeof alt).toBe("object");
			expect(i.alternatives!.filter((a) => a.itemId === NAME)).toHaveLength(1);
		}
	});

	it("is never a recipe's own ingredient, nor in another blood group", () => {
		expect(slots.filter(({ i }) => i.itemId === NAME)).toHaveLength(0);
		for (const { i } of slots) {
			if (i.itemId !== "Blood 4") expect((i.alternatives ?? []).some((a) => a.itemId === NAME), i.itemId).toBe(false);
		}
	});

	it("is an item with the game id from the local lists, no invented numbers", () => {
		expect(alchemy.items.some((i) => inventoryKey(i.name) === inventoryKey(NAME))).toBe(true);
		const game = read("items/items.json").items["6360"];
		expect(game).toMatchObject({ id: 6360, name: NAME });
		// The weight came with the tooltip crawl (C2): 0.10 LT. (The site served 25.61 on 2026-12-17: every weight x256, corrected by the build.)
		expect(game.weight).toBe(0.1);
		const ids = read("items/item-ids.json");
		expect(ids.ids[inventoryKey(NAME)]).toBe(6360);
		expect(ids.groups["blood 4"].members).toContain(inventoryKey(NAME));
	});
});
