import { describe, expect, it } from "vitest";
import { holdOrder } from "./held-order";

const row = (id: string) => ({ itemId: id });

describe("holdOrder", () => {
	it("returns the rows as they are when nothing is held", () => {
		const rows = [row("b"), row("a")];
		expect(holdOrder(rows, null, (r) => r.itemId)).toBe(rows);
	});

	it("keeps the order of the frozen ids even when the live order changed", () => {
		const live = [row("a"), row("b"), row("c")];
		expect(holdOrder(live, ["c", "a", "b"], (r) => r.itemId).map((r) => r.itemId)).toEqual(["c", "a", "b"]);
	});

	it("puts rows that were not frozen at the end, drops frozen ids that are gone", () => {
		const live = [row("a"), row("n"), row("c")];
		expect(holdOrder(live, ["c", "gone", "a"], (r) => r.itemId).map((r) => r.itemId)).toEqual(["c", "a", "n"]);
	});

	it("uses the live data of each row", () => {
		const live = [{ itemId: "a", have: 5 }];
		expect(holdOrder(live, ["a"], (r) => r.itemId)[0].have).toBe(5);
	});
});
