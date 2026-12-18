import { describe, expect, it } from "vitest";
import { isCrystalName } from "./crystal-filter";

describe("isCrystalName", () => {
	it("matches the crystal families", () => {
		for (const n of [
			"Magic Crystal of Infinity - Siege",
			"Black Magic Crystal - Harphia",
			"HAN Dawn Crystal - Accuracy",
			"Crystal of Void Destruction",
			"Pure Iron Crystal",
			"Red Battlefield Crystal: Addis",
			"Translucent Crystal",
			"Crystal Extraction Tool",
			"Ancient Spirit's Crystal - Valor",
		]) {
			expect(isCrystalName(n), n).toBe(true);
		}
	});

	it("is case-insensitive and needs the whole word", () => {
		expect(isCrystalName("mud crystal")).toBe(true);
		expect(isCrystalName("Crystalline Dust")).toBe(false);
	});

	it("leaves out events, fragments, containers and gear", () => {
		expect(isCrystalName("[Event] Snow Crystal of Eternal Winter")).toBe(false);
		expect(isCrystalName("Sharp Black Crystal Shard")).toBe(false);
		expect(isCrystalName("Wind Crystal Gloves")).toBe(false);
		expect(isCrystalName("Crystal Box")).toBe(false);
		expect(isCrystalName("Magic Crystal Coupon")).toBe(false);
	});

	it("is false for names with no crystal and for empty text", () => {
		expect(isCrystalName("Elixir of Amity")).toBe(false);
		expect(isCrystalName("")).toBe(false);
	});
});
