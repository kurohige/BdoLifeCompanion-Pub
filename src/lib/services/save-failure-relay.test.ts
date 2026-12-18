/** The scratchpad and the note editor draw no toasts: they hand the message to the main window. */
import { describe, expect, it, vi, beforeEach } from "vitest";

let label = "scratchpad";
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label }) }));
const emit = vi.fn(async () => undefined);
let handler: ((e: { payload: unknown }) => void) | null = null;
vi.mock("@tauri-apps/api/event", () => ({
	emit: (...a: unknown[]) => (emit as any)(...a),
	listen: vi.fn(async (_n: string, h: (e: { payload: unknown }) => void) => {
		handler = h;
		return () => undefined;
	}),
}));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { showSaveFailure, listenForSaveFailures, SAVE_FAILURE_EVENT, SAVE_FAILURE_TOAST_MS } from "./save-failure";

beforeEach(() => {
	emit.mockClear();
	showToast.mockClear();
});

describe("save failures from another window", () => {
	it("a child window sends the message and shows nothing itself", () => {
		label = "note-editor";
		showSaveFailure("Could not save Notes.", "notes");
		expect(emit).toHaveBeenCalledWith(SAVE_FAILURE_EVENT, { message: "Could not save Notes.", key: "notes" });
		expect(showToast).not.toHaveBeenCalled();
	});

	it("the main window shows what it receives", async () => {
		label = "main";
		await listenForSaveFailures();
		handler!({ payload: { message: "Could not save Notes.", key: "notes" } });
		expect(showToast).toHaveBeenCalledWith("Could not save Notes.", "error", SAVE_FAILURE_TOAST_MS);
		expect(emit).not.toHaveBeenCalled();
	});
});
