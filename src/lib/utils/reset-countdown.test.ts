import { describe, it, expect } from "vitest";
import { formatResetCountdown } from "./reset";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("formatResetCountdown", () => {
	it("shows days and hours at a day or more", () => {
		expect(formatResetCountdown(3 * DAY + 14 * HOUR + 5 * MIN)).toBe("3d 14h");
		expect(formatResetCountdown(DAY)).toBe("1d 0h");
	});
	it("shows hours and minutes under a day", () => {
		expect(formatResetCountdown(14 * HOUR + 13 * MIN)).toBe("14h 13m");
		expect(formatResetCountdown(HOUR)).toBe("1h 0m");
	});
	it("shows minutes only under an hour, never negative", () => {
		expect(formatResetCountdown(13 * MIN + 59_000)).toBe("13m");
		expect(formatResetCountdown(-5 * MIN)).toBe("0m");
	});
});
