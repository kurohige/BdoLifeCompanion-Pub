import { describe, it, expect } from "vitest";
import { categoryIconPath } from "./category-icon";

describe("categoryIconPath", () => {
	it("gives each category its own painted icon", () => {
		expect(categoryIconPath("cooking")).toBe("/icons/cooking.png");
		expect(categoryIconPath("alchemy")).toBe("/icons/alchemy.png");
		expect(categoryIconPath("furniture")).toBe("/icons/furniture.png");
		expect(categoryIconPath("draughts")).toBe("/icons/draught.png");
		expect(categoryIconPath("processing")).toBe("/icons/processing.png");
	});
});
