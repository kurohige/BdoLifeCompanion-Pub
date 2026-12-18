import { describe, it, expect } from "vitest";
import { decideFollow } from "./note-editor-follow";

describe("note editor follow rule", () => {
	it("stays on the note it shows", () => {
		expect(decideFollow({ heldId: "a", heldPresent: true, shownId: "a" })).toBe("stay");
	});

	it("swaps onto a different note that is in the store", () => {
		expect(decideFollow({ heldId: "b", heldPresent: true, shownId: "a" })).toBe("swap");
	});

	it("adopts the first note on a cold start", () => {
		expect(decideFollow({ heldId: "a", heldPresent: true, shownId: null })).toBe("swap");
	});

	it("stays, does not close, while the store is still loading at cold start", () => {
		expect(decideFollow({ heldId: "a", heldPresent: false, shownId: null })).toBe("stay");
	});

	it("waits when the held id moves to a note not loaded yet (new note)", () => {
		expect(decideFollow({ heldId: "new", heldPresent: false, shownId: "a" })).toBe("wait");
	});

	it("closes when the shown note disappears while still held", () => {
		expect(decideFollow({ heldId: "a", heldPresent: false, shownId: "a" })).toBe("close");
	});

	it("closes when the held id is cleared after a note was shown", () => {
		expect(decideFollow({ heldId: null, heldPresent: false, shownId: "a" })).toBe("close");
	});
});
