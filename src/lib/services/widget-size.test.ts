import { describe, it, expect } from "vitest";
import {
	MINI_CSS,
	MEDIUM_CSS,
	FULL_MIN_CSS,
	normalizeTextScale,
	windowSizeFor,
	isFullSize,
} from "./widget-size";

describe("normalizeTextScale", () => {
	it("falls back to 1 for unusable values", () => {
		expect(normalizeTextScale(undefined)).toBe(1);
		expect(normalizeTextScale(NaN)).toBe(1);
		expect(normalizeTextScale(0)).toBe(1);
		expect(normalizeTextScale(0.5)).toBe(1);
		expect(normalizeTextScale(9)).toBe(1);
	});
	it("keeps real factors", () => {
		expect(normalizeTextScale(1.27)).toBe(1.27);
	});
});

describe("windowSizeFor", () => {
	it("is unchanged at 100 %", () => {
		expect(windowSizeFor(MINI_CSS, 1)).toEqual({ width: 400, height: 56 });
		expect(windowSizeFor(FULL_MIN_CSS, 1)).toEqual(FULL_MIN_CSS);
	});
	it("grows the window so the content keeps its CSS size at 127 %", () => {
		const w = windowSizeFor(MINI_CSS, 1.27);
		expect(w).toEqual({ width: 508, height: 71 });
		expect(w.width / 1.27).toBeCloseTo(400, 0);
		expect(windowSizeFor(MEDIUM_CSS, 1.27)).toEqual({ width: 584, height: 191 });
	});
});

describe("isFullSize", () => {
	it("matches the old behaviour at 100 %", () => {
		expect(isFullSize(480, 500, 1, 1)).toBe(true);
		expect(isFullSize(460, 150, 1, 1)).toBe(false);
	});
	it("accounts for DPI and text scale", () => {
		expect(isFullSize(960, 1000, 2, 1)).toBe(true);
		// 584x191 is the medium widget at 127 %: not full.
		expect(isFullSize(584, 191, 1, 1.27)).toBe(false);
		// the scaled full minimum is full.
		expect(isFullSize(610, 635, 1, 1.27)).toBe(true);
	});
});
