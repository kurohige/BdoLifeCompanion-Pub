import { describe, it, expect } from "vitest";
import { fmtClock } from "./time";

describe("fmtClock", () => {
	const d = new Date(2026, 11, 17, 21, 8, 5);
	it("follows the 24h setting", () => {
		expect(fmtClock(d, true)).toBe("21:08");
		expect(fmtClock(d, false)).toBe("09:08 PM");
	});
	it("adds seconds only when asked", () => {
		expect(fmtClock(d, true, true)).toBe("21:08:05");
	});
});
