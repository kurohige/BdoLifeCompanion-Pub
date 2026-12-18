import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RENAMED_ITEMS, remapInventory, renamedInventoryKey } from "./recipe-renames";
import { inventoryKey } from "./inventory-keys";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../static/data");
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
const clamp = (n: number) => n;
const [OLD, NEW] = RENAMED_ITEMS.find(([o]) => o === "Blue Whale Oil")!;

describe("a game item renamed with the same id", () => {
	it("moves stock held under the old name or its id, and keeps the other items", () => {
		const inv = new Map([[inventoryKey(OLD), 7], ["blue_whale_oil", 2], ["copper", 9]]);
		const { inventory, moved } = remapInventory(inv, clamp);
		expect(moved).toBe(2);
		expect(inventory.get(inventoryKey(NEW))).toBe(9);
		expect(inventory.has(inventoryKey(OLD))).toBe(false);
		expect(inventory.has("blue_whale_oil")).toBe(false);
		expect(inventory.get("copper")).toBe(9);
	});

	it("adds the amounts when the new name already has stock", () => {
		const inv = new Map([[inventoryKey(OLD), 40], [inventoryKey(NEW), 2]]);
		expect(remapInventory(inv, clamp).inventory.get(inventoryKey(NEW))).toBe(42);
	});

	it("does nothing, and returns the same map, when no old key is held", () => {
		const inv = new Map([[inventoryKey(NEW), 3]]);
		expect(remapInventory(inv, clamp).inventory).toBe(inv);
		expect(renamedInventoryKey(NEW)).toBeUndefined();
	});

	it("the data carries the new name for the same id, and the old name nowhere", () => {
		const items = read("items/items.json").items;
		expect(items["9727"].name).toBe(NEW);
		expect(read("items/item-ids.json").ids[NEW.toLowerCase()]).toBe(9727);
		expect(read("items/item-ids.json").ids[OLD.toLowerCase()]).toBeUndefined();
		for (const f of ["gathering/gathering-items.json", "grinding/grindspots.json", "recipes/alchemy.json", "recipes/processing.json", "sample/hunting_log.json"]) {
			expect(fs.readFileSync(path.join(dir, f), "utf8"), f).not.toContain(OLD);
		}
		// The internal id stays: saved logs key on it.
		expect(read("gathering/gathering-items.json").items["blue_whale_oil"].name).toBe(NEW);
	});
});
