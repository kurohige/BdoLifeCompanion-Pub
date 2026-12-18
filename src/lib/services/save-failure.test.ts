import { describe, it, expect, vi, beforeEach } from "vitest";

const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { showSaveFailure, SAVE_FAILURE_TOAST_MS } from "./save-failure";

describe("showSaveFailure", () => {
	beforeEach(() => showToast.mockClear());

	it("shows an error toast that stays long enough to read", () => {
		showSaveFailure("Could not save Inventory.");
		expect(showToast).toHaveBeenCalledWith("Could not save Inventory.", "error", SAVE_FAILURE_TOAST_MS);
		expect(SAVE_FAILURE_TOAST_MS).toBeGreaterThanOrEqual(10_000);
	});
});
