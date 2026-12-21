import { describe, expect, it } from "vitest";
import { FIT_TILT_FLAT_PX, FIT_TILT_KEEP_PX, fitTilt } from "./real-map-3d-fit";

const TILT = (40 * Math.PI) / 180;

describe("fitTilt", () => {
	it("keeps the tilt for a compact group", () => {
		expect(fitTilt(TILT, 0)).toBe(TILT);
		expect(fitTilt(TILT, 1800)).toBe(TILT);
		expect(fitTilt(TILT, FIT_TILT_KEEP_PX)).toBe(TILT);
	});

	it("looks straight down for a fit across most of the world", () => {
		expect(fitTilt(TILT, FIT_TILT_FLAT_PX)).toBe(0);
		expect(fitTilt(TILT, 11000)).toBe(0);
	});

	it("flattens smoothly and never tilts up", () => {
		let prev = TILT;
		for (let px = FIT_TILT_KEEP_PX; px <= FIT_TILT_FLAT_PX; px += 64) {
			const p = fitTilt(TILT, px);
			expect(p).toBeLessThanOrEqual(prev + 1e-12);
			expect(prev - p).toBeLessThan(0.02);
			prev = p;
		}
		// Half way in log2 (4096 px) takes off half of the tilt.
		expect(fitTilt(TILT, 4096)).toBeCloseTo(TILT / 2, 10);
		// The share applies to the tilt in use: a flatter view stays flatter.
		expect(fitTilt(0.2, 4096)).toBeCloseTo(0.1, 10);
		expect(fitTilt(0, 4096)).toBe(0);
	});

	it("treats a missing size as compact", () => {
		expect(fitTilt(TILT, Number.NaN)).toBe(TILT);
	});
});
