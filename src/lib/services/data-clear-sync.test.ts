import { describe, it, expect, afterEach } from "vitest";
import { applyDataClear, survivesClear } from "./data-clear-sync";
import { registerPendingSave, pendingSaveKeys, discardPendingSaves } from "./pending-saves";

afterEach(() => discardPendingSaves());

describe("data clear sync", () => {
	it("ignores its own event", () => {
		registerPendingSave("notes", () => {});
		expect(applyDataClear({ source: "pad" }, "pad")).toBe(false);
		expect(applyDataClear(undefined, "pad")).toBe(false);
		expect(pendingSaveKeys()).toEqual(["notes"]);
	});

	it("cancels a draft timer so it cannot write the old note back", () => {
		let fired = false;
		const timer = setTimeout(() => (fired = true), 5);
		registerPendingSave("note-editor:drafts", () => {}, 0, () => clearTimeout(timer));
		registerPendingSave("settings", () => {});
		expect(applyDataClear({ source: "main" }, "note-editor")).toBe(true);
		expect(pendingSaveKeys()).toEqual(["settings"]);
		return new Promise<void>((resolve) =>
			setTimeout(() => {
				expect(fired).toBe(false);
				resolve();
			}, 20),
		);
	});

	it("settings always survive, notes only when they are kept, the rest never", () => {
		expect(survivesClear("settings", true)).toBe(true);
		expect(survivesClear("notes", true)).toBe(false);
		expect(survivesClear("notes", false)).toBe(true);
		expect(survivesClear("inventory", false)).toBe(false);
	});

	it("the write of a file that could not be deleted survives", () => {
		const kept = new Set(["inventory", "notes"]);
		expect(survivesClear("inventory", false, kept)).toBe(true);
		expect(survivesClear("planner", false, kept)).toBe(false);
	});
});
