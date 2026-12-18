import { describe, it, expect } from "vitest";
import { blockSaves, allowSaves, savesBlocked } from "./load-guard";

describe("load-guard", () => {
	it("blocks per key until a clean load allows saving again", () => {
		expect(savesBlocked("notes")).toBe(false);
		blockSaves("notes");
		expect(savesBlocked("notes")).toBe(true);
		expect(savesBlocked("planner")).toBe(false);
		allowSaves("notes");
		expect(savesBlocked("notes")).toBe(false);
	});
});
