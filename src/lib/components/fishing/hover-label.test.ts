import { describe, expect, it } from "vitest";
import { LABEL_H, placeHoverLabel } from "./hover-label";

describe("placeHoverLabel", () => {
	it("goes below and right of the cursor in the middle left", () => {
		expect(placeHoverLabel(100, 100, 600, 400)).toEqual({ top: 116, bottom: null, left: 112, right: null });
	});
	it("flips to the left of the cursor in the right half", () => {
		const p = placeHoverLabel(500, 100, 600, 400);
		expect(p.left).toBeNull();
		expect(p.right).toBe(108);
	});
	it("flips above the cursor near the bottom edge", () => {
		const p = placeHoverLabel(100, 390, 600, 400);
		expect(p.top).toBeNull();
		expect(p.bottom).toBe(22);
	});
	it("never leaves the top edge when the shell is short", () => {
		const p = placeHoverLabel(100, 100, 600, 100);
		expect(p.top).toBeNull();
		expect(p.bottom).toBeLessThanOrEqual(100 - LABEL_H - 4);
		expect(p.bottom).toBeGreaterThanOrEqual(4);
	});
	it("clamps at the left and right edges", () => {
		expect(placeHoverLabel(-50, -50, 600, 400).left).toBe(4);
		expect(placeHoverLabel(-50, -50, 600, 400).top).toBe(4);
		expect(placeHoverLabel(700, 100, 600, 400).right).toBe(4);
	});
	it("flips above for a two-line label that would be clipped below", () => {
		// 378 wide shell, 300 high, cursor at y=250: one line fits below, two lines (41 px) do not.
		expect(placeHoverLabel(100, 250, 378, 300, 150, 26).top).toBe(266);
		const p = placeHoverLabel(100, 250, 378, 300, 150, 41);
		expect(p.top).toBeNull();
		expect(p.bottom).toBe(62);
	});
	it("keeps a tall label inside the shell", () => {
		const p = placeHoverLabel(100, 90, 378, 100, 150, 80);
		expect(p.top).toBeNull();
		expect(p.bottom).toBe(16);
		expect(100 - (p.bottom as number) - 80).toBeGreaterThanOrEqual(4);
	});
	it("keeps a wide label inside the right edge", () => {
		const p = placeHoverLabel(150, 50, 378, 300, 300, 26);
		expect(p.left).toBe(74);
		const q = placeHoverLabel(300, 50, 378, 300, 300, 26);
		expect(q.right).toBe(74);
	});
});
