import { describe, expect, it } from "vitest";
import type { BarterTier, IslandNode, IslandRegion, RouteLog, Trade } from "$lib/models/bartering";
import {
	foldName,
	islandListRows,
	mapCommandForRow,
	popoverShiftPx,
	regionCounts,
	startingQty,
} from "./barter-island-search";

const isle = (id: string, name: string, region: IslandRegion, tier: BarterTier = 1): IslandNode => ({
	id, name, region, tier, x: 0, y: 0, parleyCostKey: "regular",
} as IslandNode);

const NODES = [
	isle("a", "Dallae Pier", "morningLight"),
	isle("b", "Pila Ku's Island", "inner"),
	isle("c", "Ancient Pila", "inner"),
	isle("d", "Álamo Cove", "inner"),
	isle("e", "Grandiha", "kamasylvia"),
];
const ORDER: IslandRegion[] = ["inner", "alHalam", "morningLight", "margoria", "kamasylvia"];
const LABEL: Record<IslandRegion, string> = {
	inner: "Inner Sea", alHalam: "Al Halam", morningLight: "Morning Light", margoria: "Margoria", kamasylvia: "Kamasylvia",
};
const rows = (q: string) => islandListRows(NODES, q, ORDER, (r) => LABEL[r]);
const names = (q: string) =>
	rows(q).map((r) => (r.kind === "island" ? r.node.name : r.kind === "region" ? `R:${r.region}` : "ALL"));

describe("foldName", () => {
	it("ignores case, accents, apostrophes and extra spaces", () => {
		expect(foldName("  Álamo   Cove ")).toBe("alamo cove");
		expect(foldName("Pila Ku’s")).toBe(foldName("pila  kus"));
	});
});

describe("islandListRows", () => {
	it("empty text lists All and only the regions that have islands", () => {
		expect(names("")).toEqual(["ALL", "R:inner", "R:morningLight", "R:kamasylvia"]);
		expect(rows("")[1]).toEqual({ kind: "region", region: "inner", count: 3 });
	});
	it("name-starts-with comes before name-contains", () => {
		expect(names("pila")).toEqual(["Pila Ku's Island", "Ancient Pila"]);
	});
	it("matches through accents and apostrophes", () => {
		expect(names("alamo")).toEqual(["Álamo Cove"]);
		expect(names("pila kus")).toEqual(["Pila Ku's Island"]);
	});
	it("lists matching regions after the islands", () => {
		expect(names("inner")).toEqual(["R:inner"]);
		expect(names("sea")).toEqual(["R:inner"]);
	});
	it("returns nothing for text that matches nothing", () => {
		expect(rows("zzz")).toEqual([]);
	});
	it("respects the island limit", () => {
		const many = Array.from({ length: 30 }, (_, i) => isle(`x${i}`, `Isle ${i}`, "inner"));
		const out = islandListRows(many, "isle", ORDER, (r) => LABEL[r], 5);
		expect(out).toHaveLength(5);
	});
});

describe("regionCounts", () => {
	it("keeps the given order and skips empty regions", () => {
		expect(regionCounts(NODES, ORDER).map((r) => r.region)).toEqual(["inner", "morningLight", "kamasylvia"]);
	});
});

describe("popoverShiftPx", () => {
	it("shifts the island left on a narrow map and not on a wide one", () => {
		expect(popoverShiftPx(340)).toBeGreaterThan(0);
		expect(popoverShiftPx(340)).toBeLessThanOrEqual(340 / 2 - 30);
		expect(popoverShiftPx(900)).toBe(0);
		expect(popoverShiftPx(0)).toBe(0);
	});
});

describe("startingQty", () => {
	const trade = (receiveTier: BarterTier, qty: number): Trade =>
		({ id: `t${qty}${receiveTier}`, ts: 0, nodeId: "a", receiveName: "x", receiveTier, qty, silverPerUnit: 0 });
	const log = (endedAt: number, trades: Trade[]): RouteLog => ({ endedAt, trades } as RouteLog);

	it("is 1 with no history", () => {
		expect(startingQty(3, [], [])).toBe(1);
	});
	it("takes the newest trade of that tier in the current route", () => {
		expect(startingQty(3, [trade(3, 20), trade(2, 7), trade(3, 12)], [log(5, [trade(3, 99)])])).toBe(12);
	});
	it("falls back to the newest saved log that has the tier", () => {
		const logs = [log(10, [trade(2, 4)]), log(30, [trade(3, 8), trade(3, 6)]), log(20, [trade(3, 50)])];
		expect(startingQty(3, [trade(2, 9)], logs)).toBe(6);
	});
	it("skips a newer log without that tier, and ignores legacy logs with no trades", () => {
		const logs = [log(40, []), log(30, [trade(1, 3)]), log(20, [trade(4, 15)])];
		expect(startingQty(4, [], logs)).toBe(15);
		expect(startingQty(5, [], logs)).toBe(1);
	});
});

describe("no map position (world space)", () => {
	const unplaced = new Set(["b"]);
	const placed = NODES.filter((n) => !unplaced.has(n.id)).map((n, i) => ({ ...n, x: 10 * i, y: 5 * i }));
	const typed = (q: string) => islandListRows(NODES, q, ORDER, (r) => LABEL[r], 12, unplaced);

	it("flags only the unplaced island, and nothing on the sketch map", () => {
		const hit = typed("pila").find((r) => r.kind === "island" && r.node.id === "b");
		expect(hit).toEqual({ kind: "island", node: NODES[1], noPosition: true });
		const other = typed("pila").find((r) => r.kind === "island" && r.node.id === "c");
		expect(other).toEqual({ kind: "island", node: NODES[2] });
		expect(islandListRows(NODES, "pila", ORDER, (r) => LABEL[r]).some((r) => r.kind === "island" && r.noPosition)).toBe(false);
	});

	it("an island without a position gives no map move; a placed one moves the map", () => {
		const row = typed("pila").find((r) => r.kind === "island" && r.node.id === "b")!;
		expect(mapCommandForRow(row, placed, 1, 0)).toBeNull();
		// RoutesView lists placed nodes (real x/y) plus the unplaced ones.
		const all = [...placed, NODES[1]];
		const ok = islandListRows(all, "grandiha", ORDER, (r) => LABEL[r], 12, unplaced)[0];
		const e = placed.find((n) => n.id === "e")!;
		expect(mapCommandForRow(ok, placed, 7, 90)).toEqual({ seq: 7, kind: "island", id: "e", x: e.x, y: e.y, shiftPx: 90 });
	});

	it("all and region rows still move; a region fits only placed islands, or nothing", () => {
		expect(mapCommandForRow({ kind: "all" }, placed, 2, 0)).toEqual({ seq: 2, kind: "all" });
		expect(mapCommandForRow({ kind: "region", region: "inner", count: 3 }, placed, 3, 0)).toEqual({
			seq: 3, kind: "region", ids: ["c", "d"],
		});
		expect(mapCommandForRow({ kind: "region", region: "morningLight", count: 1 }, [], 4, 0)).toBeNull();
	});
});
