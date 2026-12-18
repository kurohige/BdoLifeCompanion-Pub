import { describe, it, expect } from "vitest";
import { trackUncommittedEdit } from "./uncommitted-edit";
import { flushPendingSaves, pendingSaveKeys } from "./pending-saves";

describe("trackUncommittedEdit", () => {
	it("commits the text still being typed when the exit flush runs", async () => {
		let text = "5";
		const committed: string[] = [];
		const edit = trackUncommittedEdit(() => text, (t) => committed.push(t));
		edit.typed();
		text = "500";
		await flushPendingSaves();
		expect(committed).toEqual(["500"]);
		expect(pendingSaveKeys()).toEqual([]);
	});

	it("commits nothing once the edit was committed by Enter or blur", async () => {
		const committed: string[] = [];
		const edit = trackUncommittedEdit(() => "7", (t) => committed.push(t));
		edit.typed();
		edit.settled();
		await flushPendingSaves();
		expect(committed).toEqual([]);
	});

	it("commits once however many keystrokes came", async () => {
		const committed: string[] = [];
		const edit = trackUncommittedEdit(() => "9", (t) => committed.push(t));
		edit.typed();
		edit.typed();
		edit.typed();
		await flushPendingSaves();
		expect(committed).toEqual(["9"]);
	});
});
