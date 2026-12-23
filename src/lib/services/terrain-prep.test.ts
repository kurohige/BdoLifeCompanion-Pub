/**
 * Height preparation for the 3D map. Every fixture is a small synthetic grid built here, never
 * real data. Values are u16 samples; in these grids the sea is 100, "no terrain" is 100 too (as
 * in the source, where the fill sits on the sea level) and the deep-ocean fill is 5.
 */
import { describe, expect, it } from "vitest";
import type { MapTerrainInfo } from "$lib/models/world-map";
import {
	HEIGHT_SCALE,
	MAX_LAKE_SAMPLES,
	fillLakeHoles,
	prepareTerrain,
	rampGapEdges,
	sceneHeight,
	seaValue,
	unitsPerStep,
} from "./terrain-prep";

const SEA = 100;
const NT = 100; // "no terrain"
const DEEP = 5;

/** A grid from rows of numbers (row 0 = north). */
function grid(rows: number[][]): { data: Uint16Array; width: number; height: number } {
	return { data: Uint16Array.from(rows.flat()), width: rows[0].length, height: rows.length };
}

function rowsOf(data: Uint16Array, width: number): number[][] {
	const out: number[][] = [];
	for (let o = 0; o < data.length; o += width) out.push(Array.from(data.subarray(o, o + width)));
	return out;
}

/** hMin 0, hMax 65535: one world unit per u16 step; sea at 100; "no terrain" 100. */
function info(width: number, height: number, over: Partial<MapTerrainInfo> = {}): MapTerrainInfo {
	return {
		file: "terrain/heights.v2.bin",
		width,
		height,
		originPx: [0, 0],
		pxPerSample: 4,
		phasePx: [0, 0],
		hMin: 0,
		hMax: 65535,
		seaLevel: SEA,
		fill: [DEEP, NT],
		bytes: width * height * 2,
		sha256: "0".repeat(64),
		...over,
	};
}

describe("sea clamp and height scale", () => {
	it("puts the sea and everything under it at zero", () => {
		expect(sceneHeight(-500, -100, 10)).toBe(0);
		expect(sceneHeight(-100, -100, 10)).toBe(0);
	});

	it("scales height above the sea by 2", () => {
		expect(HEIGHT_SCALE).toBe(2);
		// 300 world units above the sea, 10 world units per map px: 30 map px, times 2.
		expect(sceneHeight(200, -100, 10)).toBe(60);
		expect(sceneHeight(200, -100, 10, 1)).toBe(30);
	});

	it("reads the sea value from the manifest block", () => {
		const i = info(1, 1, { hMin: -38400, hMax: 88959.64, seaLevel: -8175 });
		expect(unitsPerStep(i)).toBeCloseTo(1.9434, 3);
		expect(seaValue(i)).toBe(15553);
	});
});

describe("fillLakeHoles", () => {
	it.each([MAX_LAKE_SAMPLES - 1, MAX_LAKE_SAMPLES, MAX_LAKE_SAMPLES + 1])(
		"only fills a fully enclosed hole of %i samples if it fits the limit",
		(size) => {
			const width = size + 2;
			const data = new Uint16Array(width * 3).fill(500);
			data.fill(NT, width + 1, width + 1 + size);
			const result = fillLakeHoles(data, width, 3, NT, SEA);
			const filled = size <= MAX_LAKE_SAMPLES;
			expect(result.holes).toBe(filled ? 1 : 0);
			expect(result.samples).toBe(filled ? size : 0);
			expect(result.data.slice(width + 1, width + 1 + size)).toEqual(new Uint16Array(size).fill(filled ? 500 : NT));
		},
	);

	it("fills a hole inside land flat at the lowest height of its rim", () => {
		const g = grid([
			[500, 500, 500, 500, 500, 500],
			[500, 400, 450, 470, 480, 500],
			[500, 420, NT, NT, 460, 500],
			[500, 430, NT, NT, 300, 500],
			[500, 440, 450, 460, 470, 500],
			[500, 500, 500, 500, 500, 500],
		]);
		const before = Uint16Array.from(g.data);
		const r = fillLakeHoles(g.data, g.width, g.height, NT, SEA);
		expect(r.holes).toBe(1);
		expect(r.samples).toBe(4);
		const out = rowsOf(r.data, g.width);
		// The rim (8 neighbours) holds 400 at the diagonal corner and 300 next to the hole.
		expect([out[2][2], out[2][3], out[3][2], out[3][3]]).toEqual([300, 300, 300, 300]);
		// Nothing outside the hole changed, and the input is untouched.
		for (let o = 0; o < before.length; o++) if (before[o] !== NT) expect(r.data[o]).toBe(before[o]);
		expect(g.data).toEqual(before);
	});

	it("leaves a hole that touches the edge of the data", () => {
		const g = grid([
			[500, NT, 500, 500],
			[500, NT, 500, 500],
			[500, 500, 500, 500],
		]);
		const r = fillLakeHoles(g.data, g.width, g.height, NT, SEA);
		expect(r.holes).toBe(0);
		expect(r.data).toEqual(g.data);
	});

	it("leaves a hole whose rim reaches the sea", () => {
		const g = grid([
			[500, 500, 500, 500, 500],
			[500, NT, NT, 60, 500],
			[500, 500, 500, 500, 500],
		]);
		const r = fillLakeHoles(g.data, g.width, g.height, NT, SEA);
		expect(r.holes).toBe(0);
		expect(r.data).toEqual(g.data);
	});

	it("leaves a hole next to the deep-ocean fill", () => {
		const g = grid([
			[500, 500, 500, 500],
			[500, NT, DEEP, 500],
			[500, 500, 500, 500],
		]);
		expect(fillLakeHoles(g.data, g.width, g.height, NT, SEA).holes).toBe(0);
	});

	it("treats a diagonal link as connected: a pocket joined to the open gap is left", () => {
		// The pocket at (1,1) touches the edge-connected region at (2,2)..(3,3) only diagonally.
		const g = grid([
			[500, 500, 500, 500],
			[500, NT, 500, 500],
			[500, 500, NT, 500],
			[500, 500, 500, NT],
		]);
		const r = fillLakeHoles(g.data, g.width, g.height, NT, SEA);
		expect(r.holes).toBe(0);
		expect(r.data).toEqual(g.data);
	});

	it("fills each of two separate holes at its own rim", () => {
		const g = grid([
			[500, 500, 500, 500, 500, 500, 500],
			[500, 300, NT, 500, NT, 700, 500],
			[500, 500, 500, 500, 500, 500, 500],
		]);
		// The right hole's rim is 500 and 700: it fills at 500; the left one at 300.
		const r = fillLakeHoles(g.data, g.width, g.height, NT, SEA);
		expect(r.holes).toBe(2);
		expect(rowsOf(r.data, g.width)[1]).toEqual([500, 300, 300, 500, 500, 700, 500]);
	});
});

describe("rampGapEdges", () => {
	// The gap is the left two columns; a plateau at 1000 runs to the right.
	const g = grid([
		[NT, NT, 1000, 1000, 1000, 1000, 1000, 1000],
		[NT, NT, 1000, 1000, 1000, 1000, 1000, 1000],
		[NT, NT, 1000, 1000, 1000, 1000, 1000, 1000],
	]);

	it("caps ground near the gap at a slope from the sea, turning the wall into a ramp", () => {
		const r = rampGapEdges(g.data, g.width, g.height, NT, SEA, 200);
		const row = rowsOf(r.data, g.width)[1];
		// Distance 1, 2, 3, 4 samples from the gap: 100 + 200 d, then the plateau again.
		expect(row).toEqual([NT, NT, 300, 500, 700, 900, 1000, 1000]);
		expect(r.lowered).toBe(12);
	});

	it("adds no height inside the gap and raises nothing anywhere", () => {
		const r = rampGapEdges(g.data, g.width, g.height, NT, SEA, 200);
		for (let o = 0; o < g.data.length; o++) {
			expect(r.data[o]).toBeLessThanOrEqual(g.data[o]);
			if (g.data[o] === NT) expect(r.data[o]).toBe(NT);
		}
		expect(g.data[2]).toBe(1000); // the input is untouched
	});

	it("leaves ground under the sea and ground out of reach alone", () => {
		const s = grid([
			[NT, 40, 40, 2000],
			[NT, 40, 40, 2000],
		]);
		const r = rampGapEdges(s.data, s.width, s.height, NT, SEA, 1000);
		// 40 is under the sea: not touched. 2000 at distance 3 is under its cap of 3100.
		expect(r.data).toEqual(s.data);
		expect(r.lowered).toBe(0);
	});

	it("does nothing on a grid with no gap", () => {
		const s = grid([
			[900, 900],
			[900, 900],
		]);
		expect(rampGapEdges(s.data, s.width, s.height, NT, SEA, 1).data).toEqual(s.data);
	});
});

describe("prepareTerrain", () => {
	it("flattens a lake before ramping, so no ramp is cut around the lake", () => {
		const L = [900, 900, 900, 900, 900, 900, 900, 900];
		const g = grid([
			[NT, ...L],
			[NT, ...L],
			[NT, 900, 900, 900, 900, 900, NT, 900, 900],
			[NT, ...L],
			[NT, ...L],
		]);
		const i = info(g.width, g.height);
		// 100 world units per map px, slope 0.5, 4 map px a sample: 200 u16 steps a sample of distance.
		const p = prepareTerrain({ width: g.width, height: g.height, data: g.data, info: i }, 100, 0.5);
		const out = rowsOf(p.terrain.data, g.width);
		expect(p.holes).toBe(1);
		expect(out[2][6]).toBe(900); // the lake, at its rim
		expect(out[2][5]).toBe(900); // its shores are not lowered
		expect(out[2][7]).toBe(900);
		expect(out[2][1]).toBe(300); // next to the open gap on the west edge: ramped
		expect(out[2][0]).toBe(NT); // the gap itself is not touched
		expect(p.terrain.info).toBe(i);
		expect(g.data[6 + 2 * g.width]).toBe(NT); // the loaded heights stay as they were
	});
});
