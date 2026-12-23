import { describe, expect, it } from "vitest";
import { RecipeCatalog } from "./recipe-catalog";

describe("RecipeCatalog.itemFor", () => {
	it.each([false, true])("preserves lookup precedence with mixed-case keys set to %s", (mixedCase) => {
		const spaced = { id: "full space form", name: "Spaced", image: "spaced.png" };
		const underscored = { id: "full_space_form", name: "Underscored" };
		const spaceOnly = { id: "space only", name: "Space only" };
		const underscoreOnly = { id: "underscore_only", name: "Underscore only" };
		const items = new Map([
			[mixedCase ? "FULL SPACE FORM" : "full space form", spaced],
			["full_space_form", underscored],
			["space only", spaceOnly],
			["underscore_only", underscoreOnly],
		]);
		const catalog = new RecipeCatalog("cooking", [], items);

		expect(catalog.itemsById).toBe(items);
		expect(catalog.itemFor("FULL SPACE FORM")).toBe(spaced);
		expect(catalog.itemFor("FULL_SPACE_FORM")).toBe(underscored);
		expect(catalog.itemFor("FULL SPACE_FORM")).toBe(spaced);
		expect(catalog.itemFor("SPACE_ONLY")).toBe(spaceOnly);
		expect(catalog.itemFor("UNDERSCORE ONLY")).toBe(underscoreOnly);
		expect(catalog.itemFor("Unknown__Item ")).toEqual({ id: "Unknown__Item ", name: "Unknown  Item " });
	});

	it("keeps the first inserted item when keys differ only by case", () => {
		const first = { id: "First", name: "First" };
		const second = { id: "Second", name: "Second" };
		const items = new Map([["SILVER ingot", first], ["silver ingot", second]]);
		const catalog = new RecipeCatalog("cooking", [], items);

		expect(catalog.itemFor("silver ingot")).toBe(first);
		expect(catalog.itemFor("SILVER_INGOT")).toBe(first);
		expect(items.get("silver ingot")).toBe(second);
	});
});
