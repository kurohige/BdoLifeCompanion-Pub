import { describe, expect, it } from "vitest";
import type { BarterMapLayout, IslandNode, IslandsData } from "$lib/models/bartering";
import type { LoadedMap, MapManifest, WorldTransform } from "$lib/models/world-map";
import {
	MIN_SPAN_SKETCH,
	MIN_SPAN_WORLD,
	mapPxToWorld,
	parseBarterPositions,
	parseMapManifest,
	resolveIslandPositions,
	worldToMapPx,
} from "./world-map";

// Made-up transform: nothing here is a real map number.
const T: WorldTransform = {
	left: -10,
	right: 10,
	bottom: -5,
	top: 5,
	worldPerSector: 100,
	pxPerSector: 4,
	imageWidth: 80,
	imageHeight: 40,
};

function manifest(): unknown {
	return {
		schema: "bdolc.map",
		version: 1,
		revision: "r1",
		attribution: ["Alpha", "Beta"],
		sources: [
			{
				id: "a",
				transform: T,
				bounds: null,
				terrain: false,
				levels: [{ id: "0", mapPxPerTile: 8, imagePx: 16, cols: 10, rows: 5 }],
			},
		],
	};
}

function positions(): unknown {
	return {
		schema: "bdolc.barter-positions",
		version: 1,
		generatedAt: "2000-01-01T00:00:00Z",
		islands: { one: { x: 0, y: 7, z: 0, src: "a" }, two: { x: 500, z: -200, src: "b" } },
	};
}

describe("transform", () => {
	it("maps the world origin to the sector origin", () => {
		expect(worldToMapPx(T, 0, 0)).toEqual({ x: 40, y: 20 });
	});

	it("puts north (higher z) up (smaller y)", () => {
		expect(worldToMapPx(T, 0, 100).y).toBeLessThan(worldToMapPx(T, 0, 0).y);
	});

	it("covers the image from corner to corner", () => {
		expect(worldToMapPx(T, -1000, 500)).toEqual({ x: 0, y: 0 });
		expect(worldToMapPx(T, 1000, -500)).toEqual({ x: T.imageWidth, y: T.imageHeight });
	});

	it("round-trips", () => {
		for (const [x, z] of [[123.5, -77.25], [-999, 499], [0, 0]]) {
			const p = worldToMapPx(T, x, z);
			const w = mapPxToWorld(T, p.x, p.y);
			expect(w.x).toBeCloseTo(x, 9);
			expect(w.z).toBeCloseTo(z, 9);
		}
	});
});

describe("parseMapManifest", () => {
	it("accepts a valid manifest", () => {
		const m = parseMapManifest(manifest());
		expect(m?.revision).toBe("r1");
		expect(m?.sources[0].levels[0].cols).toBe(10);
		expect(m?.sources[0].bounds).toBeNull();
	});

	it("rejects a wrong schema or version", () => {
		expect(parseMapManifest({ ...(manifest() as object), schema: "other" })).toBeNull();
		expect(parseMapManifest({ ...(manifest() as object), version: 2 })).toBeNull();
	});

	it("rejects non-objects", () => {
		expect(parseMapManifest(null)).toBeNull();
		expect(parseMapManifest("x")).toBeNull();
		expect(parseMapManifest([])).toBeNull();
	});

	it("rejects bad field types", () => {
		const base = manifest() as Record<string, any>;
		const mut = (fn: (m: Record<string, any>) => void) => {
			const m = structuredClone(base);
			fn(m);
			return parseMapManifest(m);
		};
		expect(mut((m) => (m.revision = 5))).toBeNull();
		expect(mut((m) => (m.attribution = [1]))).toBeNull();
		expect(mut((m) => (m.sources = []))).toBeNull();
		expect(mut((m) => (m.sources[0].terrain = "no"))).toBeNull();
		expect(mut((m) => (m.sources[0].transform.pxPerSector = "4"))).toBeNull();
		expect(mut((m) => (m.sources[0].transform.pxPerSector = 0))).toBeNull();
		expect(mut((m) => (m.sources[0].levels = []))).toBeNull();
		expect(mut((m) => (m.sources[0].levels[0].cols = 1.5))).toBeNull();
		expect(mut((m) => (m.sources[0].levels[0].id = "../x"))).toBeNull();
		expect(mut((m) => (m.sources[0].bounds = { minX: 0 }))).toBeNull();
	});

	it("passes a fishing block through without validating it", () => {
		const base = manifest() as Record<string, any>;
		expect(parseMapManifest(base)?.fishing).toBeUndefined();
		expect("fishing" in (parseMapManifest(base) ?? {})).toBe(false);
		// A block that is wrong in every way still leaves the barter map on.
		for (const bad of [{ schema: "nope" }, "x", 5, null, [], {}]) {
			const m = parseMapManifest({ ...base, fishing: bad });
			expect(m).not.toBeNull();
			expect(m?.fishing).toEqual(bad);
			expect(m?.sources[0].levels[0].cols).toBe(10);
		}
		const good = { schema: "bdolc.fishing", version: 1 };
		expect(parseMapManifest({ ...base, fishing: good })?.fishing).toEqual(good);
	});

	it("accepts a bounds box", () => {
		const m = structuredClone(manifest()) as Record<string, any>;
		m.sources[0].bounds = { minX: -1, maxX: 1, minZ: -2, maxZ: 2 };
		expect(parseMapManifest(m)?.sources[0].bounds).toEqual({ minX: -1, maxX: 1, minZ: -2, maxZ: 2 });
	});
});

describe("parseBarterPositions", () => {
	it("accepts a valid file, with and without height", () => {
		const p = parseBarterPositions(positions());
		expect(p?.islands.one).toEqual({ x: 0, y: 7, z: 0, src: "a" });
		expect(p?.islands.two).toEqual({ x: 500, z: -200, src: "b" });
	});

	it("rejects a wrong schema, version or field type", () => {
		const base = positions() as Record<string, any>;
		expect(parseBarterPositions({ ...base, schema: "x" })).toBeNull();
		expect(parseBarterPositions({ ...base, version: 3 })).toBeNull();
		expect(parseBarterPositions({ ...base, islands: [] })).toBeNull();
		expect(parseBarterPositions({ ...base, islands: { a: { x: "1", z: 2, src: "a" } } })).toBeNull();
		expect(parseBarterPositions({ ...base, islands: { a: { x: 1, z: 2 } } })).toBeNull();
		expect(parseBarterPositions({ ...base, islands: { a: { x: 1, y: "h", z: 2, src: "a" } } })).toBeNull();
		expect(parseBarterPositions({ ...base, islands: { a: { x: NaN, z: 2, src: "a" } } })).toBeNull();
	});
});

// ----------------------------------------------------------------- resolver

function node(id: string, x: number, y: number): IslandNode {
	return { id, name: id, tier: 1 as IslandNode["tier"], region: "inner", x, y, parleyCostKey: "regular" };
}

const DATA: IslandsData = { version: 1, nodes: [node("one", 10, 20), node("two", 30, 40), node("three", 50, 60)] };
const EMPTY_LAYOUT: BarterMapLayout = { positionOverrides: {}, customNodes: [] };

/** The code the three views carry today (RoutesView), kept here as the reference. */
function legacyEffectiveNodes(data: IslandsData, layout: BarterMapLayout) {
	const shipped = data.nodes.map((n) => {
		const o = layout.positionOverrides[n.id];
		return o ? { ...n, x: o.x, y: o.y } : n;
	});
	const custom = layout.customNodes.map((c) => ({ ...c }));
	return [...shipped, ...custom];
}

function loaded(): LoadedMap {
	return {
		manifest: parseMapManifest(manifest()) as MapManifest,
		positions: parseBarterPositions(positions()) as LoadedMap["positions"],
	};
}

describe("resolveIslandPositions: sketch", () => {
	it("matches the three existing copies with no overrides", () => {
		const r = resolveIslandPositions(DATA, EMPTY_LAYOUT, null);
		expect(r.space).toBe("sketch");
		expect(r.nodes).toEqual(legacyEffectiveNodes(DATA, EMPTY_LAYOUT));
		expect(r.unplaced).toEqual([]);
		expect(r.minSpan).toBe(MIN_SPAN_SKETCH);
	});

	it("applies overrides and appends custom nodes, as today", () => {
		const layout: BarterMapLayout = {
			positionOverrides: { two: { x: 99, y: 98 } },
			customNodes: [{ ...node("mine", 5, 6), custom: true }],
		};
		const r = resolveIslandPositions(DATA, layout, null);
		expect(r.nodes).toEqual(legacyEffectiveNodes(DATA, layout));
		expect(r.nodes.find((n) => n.id === "two")).toMatchObject({ x: 99, y: 98 });
		expect(r.nodes[r.nodes.length - 1]).toMatchObject({ id: "mine", custom: true });
	});

	it("leaves untouched islands as the same object", () => {
		const r = resolveIslandPositions(DATA, EMPTY_LAYOUT, null);
		expect(r.nodes[0]).toBe(DATA.nodes[0]);
	});

	it("returns nothing before the island data is loaded", () => {
		expect(resolveIslandPositions(null, EMPTY_LAYOUT, null).nodes).toEqual([]);
	});
});

describe("resolveIslandPositions: world", () => {
	it("places resolved islands in map pixels and lists the rest as unplaced", () => {
		const r = resolveIslandPositions(DATA, EMPTY_LAYOUT, loaded());
		expect(r.space).toBe("world");
		expect(r.minSpan).toBe(MIN_SPAN_WORLD);
		expect(r.nodes.map((n) => n.id)).toEqual(["one", "two"]);
		expect(r.nodes[0]).toMatchObject({ x: 40, y: 20, src: "a" });
		expect(r.nodes[1]).toMatchObject({ x: 60, y: 28, src: "b" });
		expect(r.unplaced.map((n) => n.id)).toEqual(["three"]);
	});

	it("ignores overrides and lists custom nodes as unplaced", () => {
		const layout: BarterMapLayout = {
			positionOverrides: { one: { x: 1, y: 1 } },
			customNodes: [{ ...node("mine", 5, 6), custom: true }],
		};
		const r = resolveIslandPositions(DATA, layout, loaded());
		expect(r.nodes[0]).toMatchObject({ id: "one", x: 40, y: 20 });
		expect(r.unplaced.map((n) => n.id)).toEqual(["three", "mine"]);
		// the layout itself is not touched
		expect(layout.positionOverrides.one).toEqual({ x: 1, y: 1 });
	});
});
