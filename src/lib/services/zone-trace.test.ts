/**
 * Zone tracing and shared-arc simplification. Every grid here is synthetic, drawn in the test or
 * made by a seeded generator: never real data.
 */
import { describe, expect, it } from "vitest";
import type { ZoneShape } from "$lib/models/fishing";
import {
	FILL_NONE,
	FILL_OVERLAP,
	compareFill,
	indexFromGrid,
	labelPoint,
	ringArea2,
	ringConflicts,
	scanlineFill,
	segmentsConflict,
	spansFromGrid,
	traceTopology,
	traceZones,
	zoneStats,
	type ZoneGrid,
} from "./zone-trace";

/** Rows of digits (0-9) or letters (a = 10 ...), one character per pixel. */
function grid(rows: string[]): ZoneGrid {
	const h = rows.length;
	const w = rows[0].length;
	const data = new Uint8Array(w * h);
	rows.forEach((row, y) => {
		expect(row.length).toBe(w);
		for (let x = 0; x < w; x++) data[y * w + x] = parseInt(row[x], 36);
	});
	return { width: w, height: h, data };
}

/** Mulberry32: a small seeded generator, so the random grids are the same on every run. */
function rng(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Blobs grown from seeds, then pixel noise: many corners-only touches, one-pixel zones and thin bits. */
function randomGrid(w: number, h: number, zones: number, seed: number, noise = 0.06): ZoneGrid {
	const r = rng(seed);
	const data = new Uint8Array(w * h).fill(255);
	const queue: number[] = [];
	for (let z = 0; z < zones; z++) {
		const p = Math.floor(r() * w * h);
		if (data[p] === 255) {
			data[p] = z;
			queue.push(p);
		}
	}
	while (queue.length) {
		const k = Math.floor(r() * queue.length);
		const p = queue[k];
		queue[k] = queue[queue.length - 1];
		queue.pop();
		const x = p % w;
		const y = (p - x) / w;
		for (const [dx, dy] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1],
		]) {
			const nx = x + dx;
			const ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
			const q = ny * w + nx;
			if (data[q] !== 255) continue;
			data[q] = data[p];
			queue.push(q);
		}
	}
	for (let p = 0; p < w * h; p++) if (data[p] === 255) data[p] = 0;
	for (let p = 0; p < w * h; p++) if (r() < noise) data[p] = Math.floor(r() * zones);
	return { width: w, height: h, data };
}

function shapeArea2(shape: ZoneShape): number {
	return shape.reduce((s, poly) => s + poly.reduce((t, ring) => t + ringArea2(ring), 0), 0);
}

/** Every pixel centre filled exactly by its own zone (tol 0) or by exactly one zone (tol > 0). */
function expectFill(g: ZoneGrid, shapes: ZoneShape[], exact: boolean): void {
	const fill = scanlineFill(shapes, g.width, g.height, 1);
	let none = 0;
	let overlap = 0;
	let wrong = 0;
	for (let k = 0; k < g.data.length; k++) {
		if (fill.data[k] === FILL_NONE) none++;
		else if (fill.data[k] === FILL_OVERLAP) overlap++;
		else if (fill.data[k] !== g.data[k]) wrong++;
	}
	expect({ none, overlap }).toEqual({ none: 0, overlap: 0 });
	if (exact) expect(wrong).toBe(0);
}

/** Directed segments "x1,y1>x2,y2" of a zone's rings that do not lie on the frame. */
function innerSegments(shape: ZoneShape, w: number, h: number): Set<string> {
	const out = new Set<string>();
	const onFrame = (x1: number, y1: number, x2: number, y2: number): boolean =>
		(x1 === x2 && (x1 === 0 || x1 === w)) || (y1 === y2 && (y1 === 0 || y1 === h));
	for (const poly of shape) {
		for (const ring of poly) {
			const n = ring.length >> 1;
			for (let i = 0; i < n; i++) {
				const j = (i + 1) % n;
				const [x1, y1, x2, y2] = [ring[2 * i], ring[2 * i + 1], ring[2 * j], ring[2 * j + 1]];
				if (!onFrame(x1, y1, x2, y2)) out.add(`${x1},${y1}>${x2},${y2}`);
			}
		}
	}
	return out;
}

describe("segmentsConflict", () => {
	it("accepts segments that only share an end point at an angle", () => {
		expect(segmentsConflict(0, 0, 4, 0, 4, 0, 4, 3)).toBe(false);
		expect(segmentsConflict(0, 0, 4, 0, 4, 0, 8, 0)).toBe(false); // straight on
	});
	it("flags crossings, touches, overlaps and fold-backs", () => {
		expect(segmentsConflict(0, 0, 4, 4, 0, 4, 4, 0)).toBe(true); // crossing
		expect(segmentsConflict(0, 0, 4, 0, 2, 0, 2, 3)).toBe(true); // T touch
		expect(segmentsConflict(0, 0, 4, 0, 2, 0, 6, 0)).toBe(true); // collinear overlap
		expect(segmentsConflict(0, 0, 4, 0, 0, 0, 2, 0)).toBe(true); // fold back from a shared point
		expect(segmentsConflict(0, 0, 4, 0, 4, 0, 0, 0)).toBe(true); // the same segment
		expect(segmentsConflict(0, 0, 4, 0, 0, 1, 4, 1)).toBe(false); // parallel apart
	});
});

describe("traceZones: exact tracing", () => {
	it("reproduces every pixel of a hand-drawn grid at tolerance 0", () => {
		const g = grid(["001122", "001122", "331122", "333344", "353344"]);
		const { shapes } = traceZones(g, { tolerance: 0 });
		expectFill(g, shapes, true);
		const stats = zoneStats(g);
		shapes.forEach((shape, z) => expect(shapeArea2(shape) / 2).toBe(stats.area[z]));
		expect(ringConflicts(shapes)).toEqual([]);
	});

	it("reproduces seeded random grids exactly at tolerance 0", () => {
		for (const seed of [1, 2, 3]) {
			const g = randomGrid(40, 32, 6, seed);
			const { shapes } = traceZones(g, { tolerance: 0 });
			expectFill(g, shapes, true);
			const stats = zoneStats(g);
			shapes.forEach((shape, z) => expect(shapeArea2(shape) / 2).toBe(stats.area[z]));
		}
	});

	it("a grid of one zone is one ring along the frame", () => {
		const g = grid(["000", "000"]);
		const { shapes, labels } = traceZones(g, { tolerance: 1.5 });
		expect(shapes[0]).toHaveLength(1);
		expect(Array.from(shapes[0][0][0])).toEqual([0, 0, 3, 0, 3, 2, 0, 2]);
		expect(labels[0]).toEqual([1.5, 1]);
	});
});

describe("traceZones: shared borders", () => {
	/** Two zones split by a wavy staircase from top to bottom. */
	function wavy(w: number, h: number): ZoneGrid {
		const data = new Uint8Array(w * h);
		for (let y = 0; y < h; y++) {
			const edge = Math.round(w / 2 + 6 * Math.sin(y / 3) + 3 * Math.sin(y / 1.3));
			for (let x = 0; x < w; x++) data[y * w + x] = x < edge ? 0 : 1;
		}
		return { width: w, height: h, data };
	}

	it("two neighbours share their border exactly after simplification", () => {
		const g = wavy(60, 48);
		const { shapes, stats } = traceZones(g, { tolerance: 1.5 });
		expect(stats.keptPoints).toBeLessThan(stats.exactPoints);
		const a = innerSegments(shapes[0], g.width, g.height);
		const b = innerSegments(shapes[1], g.width, g.height);
		expect(a.size).toBeGreaterThan(0);
		const reversed = new Set([...b].map((s) => s.split(">").reverse().join(">")));
		expect(reversed).toEqual(a);
		expectFill(g, shapes, false);
	});

	it("never leaves a gap or an overlap, whatever the tolerance (seeded random grids)", () => {
		for (const seed of [11, 12, 13, 14]) {
			const g = randomGrid(48, 40, 7, seed);
			for (const tolerance of [0.75, 1.5, 3, 6]) {
				const { shapes } = traceZones(g, { tolerance });
				expectFill(g, shapes, false);
				expect(ringConflicts(shapes)).toEqual([]);
				// Every inner border segment is drawn once each way: by the zone on each side.
				const uses = new Map<string, number>();
				for (const shape of shapes) {
					for (const s of innerSegments(shape, g.width, g.height)) uses.set(s, (uses.get(s) ?? 0) + 1);
				}
				for (const [s, n] of uses) {
					expect(n).toBe(1);
					expect(uses.get(s.split(">").reverse().join(">"))).toBe(1);
				}
				shapes.forEach((shape, z) => {
					if (zoneStats(g).area[z] > 0) expect(shape.length).toBeGreaterThan(0);
				});
			}
		}
	});

	it("keeps drawn zones apart when only some zones are drawn", () => {
		for (const seed of [21, 22]) {
			const g = randomGrid(48, 40, 6, seed, 0.1);
			const include = (z: number): boolean => z % 2 === 0;
			const { shapes } = traceZones(g, { tolerance: 3, include });
			shapes.forEach((shape, z) => {
				if (!include(z)) expect(shape).toEqual([]);
			});
			const fill = scanlineFill(shapes, g.width, g.height, 1);
			expect(fill.data.includes(FILL_OVERLAP)).toBe(false);
			expect(ringConflicts(shapes)).toEqual([]);
		}
	});

	it("a one-pixel-wide winding river survives a large tolerance without crossing its banks", () => {
		const w = 40;
		const h = 30;
		const data = new Uint8Array(w * h);
		for (let y = 0; y < h; y++) {
			const rx = Math.round(20 + 8 * Math.sin(y / 2.5));
			for (let x = 0; x < w; x++) data[y * w + x] = x < rx ? 0 : x === rx ? 2 : 1;
			// join the river where it steps sideways, so it is one 4-connected zone
			if (y > 0) {
				const prev = Math.round(20 + 8 * Math.sin((y - 1) / 2.5));
				for (let x = Math.min(prev, rx); x <= Math.max(prev, rx); x++) data[y * w + x] = 2;
			}
		}
		const g = { width: w, height: h, data };
		const { shapes } = traceZones(g, { tolerance: 4, include: (z) => z === 2 });
		expect(shapes[2]).toHaveLength(1);
		expect(ringConflicts(shapes)).toEqual([]);
		const all = traceZones(g, { tolerance: 4 });
		expectFill(g, all.shapes, false);
		expect(ringConflicts(all.shapes)).toEqual([]);
	});
});

describe("traceZones: rings, holes and connectivity", () => {
	it("a zone around another has one polygon with one hole", () => {
		const g = grid(["11111", "10001", "10001", "11111"]);
		const { shapes } = traceZones(g, { tolerance: 0 });
		expect(shapes[1]).toHaveLength(1);
		expect(shapes[1][0]).toHaveLength(2);
		expect(ringArea2(shapes[1][0][0])).toBe(2 * 20);
		expect(ringArea2(shapes[1][0][1])).toBe(-2 * 6);
		expect(shapes[0]).toHaveLength(1);
		expect(shapes[0][0]).toHaveLength(1);
		expect(ringArea2(shapes[0][0][0])).toBe(2 * 6);
	});

	it("puts each hole under the smallest outer ring that holds it (sea, island, lake, islet)", () => {
		const g = grid([
			"000000000",
			"011111110",
			"012222210",
			"012000210",
			"012000210",
			"012222210",
			"011111110",
			"000000000",
		]);
		const { shapes } = traceZones(g, { tolerance: 0 });
		// zone 0: the outer sea with one hole, and the inner pond with none
		expect(shapes[0]).toHaveLength(2);
		const sorted = [...shapes[0]].sort((a, b) => ringArea2(b[0]) - ringArea2(a[0]));
		expect(sorted[0]).toHaveLength(2);
		expect(sorted[1]).toHaveLength(1);
		expect(shapes[1]).toHaveLength(1);
		expect(shapes[1][0]).toHaveLength(2);
		expect(shapes[2][0]).toHaveLength(2);
		expectFill(g, shapes, true);
	});

	it("4-connected: pixels touching only at a corner are separate polygons", () => {
		const g = grid(["01", "10"]);
		const { shapes } = traceZones(g, { tolerance: 0 });
		expect(shapes[0]).toHaveLength(2);
		expect(shapes[1]).toHaveLength(2);
		for (const shape of shapes) for (const poly of shape) expect(ringArea2(poly[0])).toBe(2);
		expectFill(g, shapes, true);
	});

	it("4-connected: two corner-touching holes stay two holes that share the corner", () => {
		const g = grid(["1111", "1011", "1101", "1111"]);
		const { shapes } = traceZones(g, { tolerance: 0 });
		expect(shapes[0]).toHaveLength(2);
		expect(shapes[1]).toHaveLength(1);
		const [outer, ...holes] = shapes[1][0];
		expect(ringArea2(outer)).toBe(32);
		expect(holes).toHaveLength(2);
		for (const hole of holes) {
			expect(ringArea2(hole)).toBe(-2);
			const pts = Array.from({ length: hole.length / 2 }, (_, k) => `${hole[2 * k]},${hole[2 * k + 1]}`);
			expect(pts).toContain("2,2");
		}
		expectFill(g, shapes, true);
		// the corner (2, 2) is a node where the four arcs meet
		expect(traceTopology(g).nodes).toBe(1);
	});

	it("keeps a one-pixel zone, with at least four points, at any tolerance", () => {
		const g = grid(["0000000", "0000000", "0001000", "0000000", "0000000"]);
		for (const tolerance of [0, 1.5, 3, 10]) {
			const { shapes, labels } = traceZones(g, { tolerance });
			expect(shapes[1]).toHaveLength(1);
			expect(Array.from(shapes[1][0][0])).toHaveLength(8);
			expect(ringArea2(shapes[1][0][0])).toBe(2);
			expect(labels[1]).toEqual([3.5, 2.5]);
			expectFill(g, shapes, tolerance === 0);
		}
	});

	it("a zone touching the grid edge keeps the frame exactly", () => {
		const g = grid(["110000", "110000", "100000", "000000"]);
		const { shapes } = traceZones(g, { tolerance: 3 });
		const ring = shapes[1][0][0];
		const pts = Array.from({ length: ring.length / 2 }, (_, k) => `${ring[2 * k]},${ring[2 * k + 1]}`);
		expect(pts).toContain("0,0");
		expect(pts).toContain("0,3");
		expect(zoneStats(g).bbox[1]).toEqual([0, 0, 2, 3]);
		expectFill(g, shapes, false);
		// zone 0 reaches the right and bottom edges
		const outer = shapes[0][0][0];
		const xs = Array.from({ length: outer.length / 2 }, (_, k) => outer[2 * k]);
		const ys = Array.from({ length: outer.length / 2 }, (_, k) => outer[2 * k + 1]);
		expect(Math.max(...xs)).toBe(6);
		expect(Math.max(...ys)).toBe(4);
	});
});

describe("labelPoint", () => {
	it("is the centre of a square and stays out of a hole", () => {
		const square = new Uint16Array([0, 0, 10, 0, 10, 10, 0, 10]);
		const [x, y] = labelPoint([square], 0.1);
		expect(x).toBeCloseTo(5, 0);
		expect(y).toBeCloseTo(5, 0);
		const hole = new Uint16Array([3, 3, 3, 7, 7, 7, 7, 3]);
		const [hx, hy] = labelPoint([square, hole], 0.1);
		expect(hx >= 3 && hx <= 7 && hy >= 3 && hy <= 7).toBe(false);
	});

	it("lands in the thick part of an L", () => {
		// a 20 x 20 block with a 4 px tail to the right
		const l = new Uint16Array([0, 0, 40, 0, 40, 4, 20, 4, 20, 20, 0, 20]);
		const [x, y] = labelPoint([l], 0.5);
		expect(x).toBeGreaterThan(5);
		expect(x).toBeLessThan(15);
		expect(y).toBeGreaterThan(5);
		expect(y).toBeLessThan(15);
	});
});

describe("checks and stats", () => {
	it("zoneStats counts pixels and pixel-edge boxes", () => {
		const g = grid(["0011", "0211", "0000"]);
		const s = zoneStats(g);
		expect(s.area.slice(0, 3)).toEqual([7, 4, 1]);
		expect(s.bbox[0]).toEqual([0, 0, 4, 3]);
		expect(s.bbox[1]).toEqual([2, 0, 4, 2]);
		expect(s.bbox[2]).toEqual([1, 1, 2, 2]);
		expect(s.bbox[3]).toBeNull();
	});

	it("scanlineFill at a coarser texel samples the same points as indexFromGrid", () => {
		const g = randomGrid(37, 29, 5, 7, 0);
		const { shapes } = traceZones(g, { tolerance: 0 });
		for (const p of [2, 3, 4]) {
			const index = indexFromGrid(g, p);
			const fill = scanlineFill(shapes, g.width, g.height, p);
			const cmp = compareFill(fill, index);
			expect(cmp.agree).toBe(cmp.total);
			expect([...cmp.perZone.values()].every((e) => e.agree === e.texels)).toBe(true);
		}
	});

	it("compareFill counts disagreements per zone of the index", () => {
		const index = { width: 3, height: 1, data: new Uint8Array([0, 0, 1]) };
		const fill = { width: 3, height: 1, data: new Int16Array([0, 1, 1]) };
		const cmp = compareFill(fill, index);
		expect(cmp).toMatchObject({ total: 3, agree: 2 });
		expect(cmp.perZone.get(0)).toEqual({ texels: 2, agree: 1 });
		expect(cmp.perZone.get(1)).toEqual({ texels: 1, agree: 1 });
	});

	it("ringConflicts finds a bow-tie ring", () => {
		const bowtie = new Uint16Array([0, 0, 4, 4, 4, 0, 0, 4]);
		expect(ringConflicts([[[bowtie]]])).toEqual([{ zone: 0, conflicts: 1 }]);
	});

	it("spansFromGrid merges equal neighbours", () => {
		const s = spansFromGrid(grid(["0011", "1111"]));
		expect(Array.from(s.rowStart)).toEqual([0, 2, 3]);
		expect(Array.from(s.end)).toEqual([2, 4, 4]);
		expect(Array.from(s.zone)).toEqual([0, 1, 1]);
	});
});
