import { describe, expect, it } from "vitest";
import { matchIslands, normalizeIslandName, reportLines, type MatchSources } from "./barter-map-match";

// Invented names only.
describe("normalizeIslandName", () => {
	it("drops accents, case, a trailing island(s) and punctuation", () => {
		expect(normalizeIslandName("Zorvan Islands")).toBe("zorvan");
		expect(normalizeIslandName("Zorvan Island")).toBe("zorvan");
		expect(normalizeIslandName("Grándola")).toBe("grandola");
		expect(normalizeIslandName("Moth's Nest")).toBe("mothsnest");
		expect(normalizeIslandName("  ÉLM-ISLE  ")).toBe("elmisle");
	});

	it("keeps island when it is not trailing", () => {
		expect(normalizeIslandName("Island Gate")).toBe("islandgate");
		expect(normalizeIslandName("Hollyisland")).toBe("hollyisland");
	});

	it("matches across spellings", () => {
		expect(normalizeIslandName("Grandola")).toBe(normalizeIslandName("Grándola Island"));
	});
});

const SOURCES: MatchSources = {
	alias: { quux: "Quuxo Island" },
	primary: [
		{ name: "Alpha Island", npcKey: 1, x: 100, y: 10, z: 200 },
		{ name: "Beta Islands", npcKey: 2, x: 0, y: 4, z: 0 },
		{ name: "Beta Islands", npcKey: 2, x: 10, y: 6, z: 20 },
		{ name: "Gamma", npcKey: 3, x: 1, z: 1 },
		{ name: "Gamma", npcKey: 4, x: 9, z: 9 },
		{ name: "Quuxo Island", npcKey: 5, x: 50, z: 60 },
		{ name: "Unused Coast", npcKey: 6, x: 0, z: 0 },
		{ name: "Overlap", npcKey: 7, x: 1, z: 1 },
	],
	ships: [{ name: "Delta Raft", x: -5, z: -6 }, { name: "Overlap", x: 7, z: 7 }],
	nodes: [{ name: "Epsilon", x: 3, y: 2, z: 4 }, { name: "Delta Raft", x: 8, z: 8 }],
};

const ISLANDS = [
	{ id: "alpha", name: "Alpha" },
	{ id: "beta", name: "Beta" },
	{ id: "gamma", name: "Gamma" },
	{ id: "quux", name: "Quux" },
	{ id: "delta", name: "Delta Raft" },
	{ id: "epsilon", name: "Epsilon" },
	{ id: "overlap", name: "Overlap" },
	{ id: "lost", name: "Lost Isle" },
];

describe("matchIslands", () => {
	const report = matchIslands(ISLANDS, SOURCES);
	const rule = (id: string) => report.results.find((r) => r.id === id)?.rule;

	it("applies the rule order", () => {
		expect(rule("alpha")).toBe("primary");
		expect(rule("quux")).toBe("alias");
		expect(rule("delta")).toBe("ship");
		expect(rule("epsilon")).toBe("nodes");
		expect(rule("lost")).toBe("unresolved");
	});

	it("prefers the primary source over the ship layer and the node list", () => {
		expect(rule("overlap")).toBe("primary");
		expect(report.positions.overlap).toEqual({ x: 1, z: 1, src: "fs" });
		// the ship layer wins over the node list
		expect(report.positions.delta).toEqual({ x: -5, z: -6, src: "bw" });
	});

	it("resolves an alias through the sources", () => {
		expect(report.positions.quux).toEqual({ x: 50, z: 60, src: "fs" });
	});

	it("takes the mean of spawns with the same NPC key", () => {
		expect(report.positions.beta).toEqual({ x: 5, y: 5, z: 10, src: "fs" });
		expect(report.results.find((r) => r.id === "beta")?.spawnsMeaned).toBe(2);
	});

	it("uses the first NPC when several share a name, and records the others", () => {
		expect(report.positions.gamma).toEqual({ x: 1, z: 1, src: "fs" });
		expect(report.results.find((r) => r.id === "gamma")?.otherNpcKeys).toEqual([4]);
	});

	it("keeps the height when the source has one, omits it otherwise", () => {
		expect(report.positions.alpha.y).toBe(10);
		expect("y" in report.positions.delta).toBe(false);
		expect(report.positions.epsilon.y).toBe(2);
	});

	it("leaves unresolved islands out of the positions", () => {
		expect(report.positions.lost).toBeUndefined();
		expect(report.unresolved).toEqual(["Lost Isle"]);
	});

	it("lists source names no island used", () => {
		expect(report.unusedPrimaryNames).toEqual(["Unused Coast"]);
	});

	it("also accepts an alias keyed by normalised name", () => {
		const r = matchIslands([{ id: "x1", name: "Quux Isle" }], {
			...SOURCES,
			alias: { quuxisle: "Alpha" },
		});
		expect(r.positions.x1.x).toBe(100);
	});

	it("writes report lines", () => {
		const lines = reportLines(report);
		expect(lines[0]).toBe("Islands: 8, resolved: 7");
		expect(lines).toContain("Mean of 2 spawns: Beta");
		expect(lines).toContain("Unresolved: Lost Isle");
		expect(lines).toContain("In the source, not in our islands: Unused Coast");
		expect(lines.some((l) => l.startsWith("Several NPCs on Gamma"))).toBe(true);
	});
});
