import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";
import { toastStore, showToast, dismissToast, pauseToast, resumeToast, runToastAction } from "./toast";

beforeEach(() => {
	vi.useFakeTimers();
	toastStore.set([]);
});
afterEach(() => vi.useRealTimers());

describe("toast", () => {
	it("keeps the old call shape and dismisses on time", () => {
		showToast("hi", "info");
		expect(get(toastStore)).toHaveLength(1);
		vi.advanceTimersByTime(3000);
		expect(get(toastStore)).toHaveLength(0);
	});

	it("runs the action once and dismisses first", () => {
		let seenWhileRunning = -1;
		const run = vi.fn(() => {
			seenWhileRunning = get(toastStore).length;
		});
		const id = showToast("m", "success", 8000, { label: "Undo", run });
		runToastAction(id);
		runToastAction(id);
		expect(run).toHaveBeenCalledTimes(1);
		expect(seenWhileRunning).toBe(0);
	});

	it("ignores an action id that has no action", () => {
		const id = showToast("m");
		runToastAction(id);
		expect(get(toastStore)).toHaveLength(1);
		dismissToast(id);
	});

	it("pauses the countdown and resumes with the time left", () => {
		const id = showToast("m", "success", 8000, { label: "Undo", run: () => {} });
		vi.advanceTimersByTime(5000);
		pauseToast(id);
		vi.advanceTimersByTime(60_000);
		expect(get(toastStore)).toHaveLength(1);
		resumeToast(id);
		vi.advanceTimersByTime(2999);
		expect(get(toastStore)).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(get(toastStore)).toHaveLength(0);
	});
});
