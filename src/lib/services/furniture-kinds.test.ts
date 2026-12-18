import { describe, it, expect } from "vitest";
import { classifyFurnitureKind, iconStemKeyword, parseFurnitureKindsFile } from "./furniture-kinds";

describe("iconStemKeyword", () => {
	it("takes the last segment before the number", () => {
		expect(iconStemKeyword("/items/new_icon/03_etc/06_housing/inhouse_d_dff_table_01.webp")).toBe("table");
	});
	it("returns null for numeric icons and missing paths", () => {
		expect(iconStemKeyword("/items/new_icon/03_etc/00761658.webp")).toBeNull();
		expect(iconStemKeyword(undefined)).toBeNull();
		expect(iconStemKeyword("")).toBeNull();
	});
});

describe("classifyFurnitureKind", () => {
	it("sorts by whole name words", () => {
		expect(classifyFurnitureKind("Velian Handcrafted Dining Table", null)).toBe("table");
		expect(classifyFurnitureKind("Coral Kettle", null)).toBe("tableware_kitchen");
		expect(classifyFurnitureKind("Emerald Teapot", null)).toBe("tableware_kitchen");
		expect(classifyFurnitureKind("Flowerpot With Tulips", null)).toBe("plants");
	});
	it("never matches a word inside another word", () => {
		expect(classifyFurnitureKind("Vegetable Basket", null)).not.toBe("table");
	});
	it("ignores a leading bracket tag", () => {
		expect(classifyFurnitureKind("[Manor] Coral Couch", null)).toBe("sofa_bench");
	});
	it("lets the icon beat the name", () => {
		expect(classifyFurnitureKind("Olvian Table Lamp", "lamp")).toBe("lighting");
	});
	it("returns null when nothing decides", () => {
		expect(classifyFurnitureKind("Bird Cage", null)).toBeNull();
	});
});

describe("parseFurnitureKindsFile", () => {
	it("reads a valid file", () => {
		expect(parseFurnitureKindsFile({ version: 1, kinds: { a: "table" } }).get("a")).toBe("table");
	});
	it("throws on an unknown kind or a missing kinds object", () => {
		expect(() => parseFurnitureKindsFile({ kinds: { a: "chairs" } })).toThrow();
		expect(() => parseFurnitureKindsFile({ version: 1 })).toThrow();
	});
});
