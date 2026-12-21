import { describe, expect, it } from "vitest";
import { appendStop, clearStops, reconcileStops, undoStop, visitNumbers, routeLegs, plannedMapMarkers, type RouteDraft } from "./route-draft";

describe("route draft", () => {
	const ids = new Set(["al-naha", "ajir", "iliya", "custom"]);

	it("ignores consecutive repeats and numbers all visits to a revisited island", () => {
		const clicks = ["al-naha", "al-naha", "ajir", "iliya", "al-naha"];
		const draft = clicks.reduce<RouteDraft>((stops, id) => appendStop(stops, id, ids), []);
		expect(draft).toEqual(["al-naha", "ajir", "iliya", "al-naha"]);
		expect([...visitNumbers(draft)]).toEqual([["al-naha", [1, 4]], ["ajir", [2]], ["iliya", [3]]]);
	});

	it("ignores unknown stops and collapses repeats exposed by a deletion", () => {
		const draft = ["ajir", "custom", "ajir", "iliya"];
		const remaining = new Set(["ajir", "iliya"]);
		expect(reconcileStops(draft, remaining)).toEqual(["ajir", "iliya"]);
		expect(appendStop(draft, "missing", remaining)).toEqual(["ajir", "iliya"]);
		expect(undoStop(draft, remaining)).toEqual(["ajir"]);
		expect(draft).toEqual(["ajir", "custom", "ajir", "iliya"]);
	});

	it("clears only after confirmation and allows undo on an empty draft", () => {
		const draft = ["ajir"];
		expect(clearStops(draft, false)).toBe(draft);
		expect(clearStops(draft, true)).toEqual([]);
		expect(undoStop([], ids)).toEqual([]);
	});
});

it("keeps repeated directed legs distinct across the recorded and planned layers", () => {
	const path = ["A", "B", "A", "B"];
	const planned = routeLegs(path, "planned");
	const recorded = routeLegs(path, "recorded");
	expect(new Set([...planned, ...recorded].map((leg) => leg.id)).size).toBe(6);
	expect(planned.filter((leg) => leg.source === "A" && leg.target === "B")).toHaveLength(2);
});

it("adds visit numbers without changing the recorded marker fields", () => {
	const marker = { id: "A", name: "A", tier: 1, region: "inner", x: 0, y: 0,
		count: 42, isOpen: true, isLast: false, isCustom: false } as const;
	expect(plannedMapMarkers([marker], ["A", "B", "A"])).toEqual([{ ...marker, planVisits: [1, 3] }]);
	expect(marker).not.toHaveProperty("planVisits");
});
