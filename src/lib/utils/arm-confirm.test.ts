import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createArmConfirm } from "./arm-confirm";

describe("createArmConfirm", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("first press arms, second press on the same row confirms", () => {
		const seen: (string | null)[] = [];
		const a = createArmConfirm((v) => seen.push(v));
		expect(a.press("x")).toBe(false);
		expect(a.armed).toBe("x");
		expect(a.press("x")).toBe(true);
		expect(a.armed).toBeNull();
		expect(seen).toEqual(["x", null]);
	});

	it("disarms after the timeout and then needs two presses again", () => {
		const a = createArmConfirm(() => {}, 3000);
		a.press("x");
		vi.advanceTimersByTime(3001);
		expect(a.armed).toBeNull();
		expect(a.press("x")).toBe(false);
	});

	it("pressing another row moves the arm and never confirms it", () => {
		const a = createArmConfirm(() => {});
		a.press("x");
		expect(a.press("y")).toBe(false);
		expect(a.armed).toBe("y");
		vi.advanceTimersByTime(3001);
		expect(a.armed).toBeNull();
	});

	it("disarm cancels the arm and its timer", () => {
		const seen: (string | null)[] = [];
		const a = createArmConfirm((v) => seen.push(v));
		a.press("x");
		a.disarm();
		vi.advanceTimersByTime(5000);
		expect(seen).toEqual(["x", null]);
		expect(a.press("x")).toBe(false);
	});
});
