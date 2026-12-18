import { describe, it, expect } from "vitest";
import { formatQuantity, formatSignedQuantity, keepTypedText, sanitizeQuantityText, parseQuantityText } from "./quantity-format";
import { MAX_WHOLE_QTY } from "./quantity";

describe("formatQuantity", () => {
	it("groups with a comma in English", () => {
		expect(formatQuantity(12000, "en")).toBe("12,000");
		expect(formatQuantity(1000, "en")).toBe("1,000");
		expect(formatQuantity(1234567, "en")).toBe("1,234,567");
	});
	it("groups with a dot in Spanish, even four digits", () => {
		expect(formatQuantity(12000, "es")).toBe("12.000");
		expect(formatQuantity(1000, "es")).toBe("1.000");
	});
	it("leaves short numbers alone", () => {
		expect(formatQuantity(0, "en")).toBe("0");
		expect(formatQuantity(999, "es")).toBe("999");
	});
	it("returns empty for empty or nullish", () => {
		expect(formatQuantity("", "en")).toBe("");
		expect(formatQuantity(null, "es")).toBe("");
		expect(formatQuantity(undefined, "en")).toBe("");
	});
	it("formats the maximum", () => {
		expect(formatQuantity(MAX_WHOLE_QTY, "en")).toBe("2,147,483,647");
		expect(formatQuantity(MAX_WHOLE_QTY, "es")).toBe("2.147.483.647");
	});
});

describe("sanitizeQuantityText / parseQuantityText", () => {
	it("accepts pasted separators of either locale", () => {
		expect(sanitizeQuantityText("12,000")).toBe("12000");
		expect(sanitizeQuantityText("12.000")).toBe("12000");
		expect(parseQuantityText("12,000")).toBe(12000);
		expect(parseQuantityText("12.000")).toBe(12000);
	});
	it("handles empty and zero", () => {
		expect(parseQuantityText("")).toBeNull();
		expect(parseQuantityText("abc")).toBeNull();
		expect(parseQuantityText("0")).toBe(0);
		expect(sanitizeQuantityText("007")).toBe("7");
		expect(sanitizeQuantityText("000")).toBe("0");
	});
	it("caps at the saved-int limit", () => {
		expect(parseQuantityText("99999999999")).toBe(MAX_WHOLE_QTY);
		expect(parseQuantityText("2147483647")).toBe(MAX_WHOLE_QTY);
		expect(parseQuantityText("2147483648")).toBe(MAX_WHOLE_QTY);
	});
});

describe("formatSignedQuantity", () => {
	it("groups the digits and keeps the sign", () => {
		expect(formatSignedQuantity(-83995, "en")).toBe("-83,995");
		expect(formatSignedQuantity(-83995, "es")).toBe("-83.995");
		expect(formatSignedQuantity(84000, "en")).toBe("84,000");
		expect(formatSignedQuantity(-5, "en")).toBe("-5");
		expect(formatSignedQuantity(0, "en")).toBe("0");
	});
});

describe("keepTypedText", () => {
	it("keeps leading zeros on screen and reports clean digits", () => {
		expect(keepTypedText("00")).toEqual({ shown: "00", clean: "0" });
		expect(keepTypedText("005")).toEqual({ shown: "005", clean: "5" });
		expect(keepTypedText("500")).toEqual({ shown: "500", clean: "500" });
	});
	it("drops separators and non-digits like sanitizeQuantityText", () => {
		expect(keepTypedText("12,000")).toEqual({ shown: "12,000", clean: "12000" });
		expect(keepTypedText("12.000")).toEqual({ shown: "12.000", clean: "12000" });
		expect(keepTypedText("12ab")).toEqual({ shown: "12", clean: "12" });
	});
	it("shows the empty box as empty", () => {
		expect(keepTypedText("")).toEqual({ shown: "", clean: "" });
		expect(keepTypedText("abc")).toEqual({ shown: "", clean: "" });
	});
	it("shows the capped value when the cap applies", () => {
		const r = keepTypedText("99999999999");
		expect(r.shown).toBe(r.clean);
		expect(r.clean).toBe(String(MAX_WHOLE_QTY));
		const z = keepTypedText("00" + MAX_WHOLE_QTY + "9");
		expect(z.shown).toBe(z.clean);
	});
});

describe("decimal and thousands separators (owner decision 2026-12-17)", () => {
	it.each([
		["12.000", "12000"], ["12,000", "12000"], ["1,234,567", "1234567"], ["1.234.567", "1234567"], [" 12 000 ", "12000"],
		["2.5", "2"], ["2,9", "2"], ["12.50", "12"], ["1,234.5", "1234"], ["1.234,56", "1234"], ["12.0003", "12"],
		["0.500", "0"], ["0,5", "0"], ["0.5", "0"], ["2.500", "2500"], ["2.", "2"], ["2.50", "2"], ["1.5.5", "1"],
		["00", "0"], ["007", "7"], ["", ""], [".", ""], ["abc", ""],
	])("%j -> %j", (text, digits) => {
		expect(sanitizeQuantityText(text)).toBe(digits);
	});
	it("a decimal never counts as a cap breach, and the cap still holds", () => {
		expect(sanitizeQuantityText("99999999999.5")).toBe(String(MAX_WHOLE_QTY));
	});
	it("typing 2 . 5 keystroke by keystroke keeps the dot and reports 2, 2, 2", () => {
		const steps = ["2", "2.", "2.5", "2.50"].map((t) => keepTypedText(t));
		expect(steps).toEqual([
			{ shown: "2", clean: "2" },
			{ shown: "2.", clean: "2" },
			{ shown: "2.5", clean: "2" },
			{ shown: "2.50", clean: "2" },
		]);
		expect(keepTypedText("2.500")).toEqual({ shown: "2.500", clean: "2500" });
	});
	it("keeps leading zeros and the separator on screen", () => {
		expect(keepTypedText("0.5")).toEqual({ shown: "0.5", clean: "0" });
		expect(keepTypedText("00")).toEqual({ shown: "00", clean: "0" });
	});
	it("formats a stored decimal by its whole part, not digit by digit", () => {
		expect(formatQuantity(2.5, "en")).toBe("2");
		expect(formatQuantity("2.5", "es")).toBe("2");
		expect(formatQuantity(1234.9, "en")).toBe("1,234");
		expect(formatQuantity(1e21, "en")).toBe("2,147,483,647");
		expect(formatQuantity(NaN, "en")).toBe("");
	});
});
