import { describe, it, expect } from "vitest";
import { toPositiveInt, toWholeNonNegative, clampSavedInt, MAX_WHOLE_QTY } from "./quantity";

describe("toPositiveInt", () => {
	it("leaves whole positive numbers alone", () => {
		expect(toPositiveInt(1)).toBe(1);
		expect(toPositiveInt(42)).toBe(42);
	});
	it("truncates decimals", () => {
		expect(toPositiveInt(2.5)).toBe(2);
		expect(toPositiveInt(2.99)).toBe(2);
		expect(toPositiveInt("3.7")).toBe(3);
	});
	it("turns zero, negatives and junk into 1", () => {
		expect(toPositiveInt(0)).toBe(1);
		expect(toPositiveInt(0.9)).toBe(1);
		expect(toPositiveInt(-5)).toBe(1);
		expect(toPositiveInt(NaN)).toBe(1);
		expect(toPositiveInt(Infinity)).toBe(1);
		expect(toPositiveInt("")).toBe(1);
		expect(toPositiveInt("abc")).toBe(1);
		expect(toPositiveInt(null)).toBe(1);
		expect(toPositiveInt(undefined)).toBe(1);
	});
	it("caps at what the Rust i32 can hold", () => {
		expect(toPositiveInt(1e12)).toBe(MAX_WHOLE_QTY);
	});
});

describe("toWholeNonNegative", () => {
	it("rounds and floors at zero", () => {
		expect(toWholeNonNegative(10.4)).toBe(10);
		expect(toWholeNonNegative(10.6)).toBe(11);
		expect(toWholeNonNegative(-3)).toBe(0);
		expect(toWholeNonNegative(NaN)).toBe(0);
		expect(toWholeNonNegative("7")).toBe(7);
	});
});

describe("clampSavedInt", () => {
	it("caps above the i32 limit and floors decimals", () => {
		expect(clampSavedInt(5_000_000_000)).toBe(2_147_483_647);
		expect(clampSavedInt("9999999999")).toBe(2_147_483_647);
		expect(clampSavedInt(Infinity)).toBe(2_147_483_647);
		expect(clampSavedInt(12.9)).toBe(12);
	});
	it("turns NaN and negatives into 0", () => {
		expect(clampSavedInt(NaN)).toBe(0);
		expect(clampSavedInt(-4)).toBe(0);
		expect(clampSavedInt(undefined)).toBe(0);
	});
});
