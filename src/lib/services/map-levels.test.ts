import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MapLevel } from "$lib/models/world-map";
import { ABSOLUTE_MIN_ZOOM, MAX_ZOOM, levelAt, levelCeiling, levelExtent, levelRanges, maxZoomFor, snapDown, zoomFloor } from "./map-levels";

// The shipped tile set's shape: a tile's map area doubles per level while its image halves.
const LEVELS: MapLevel[] = [
	{ id: "0", mapPxPerTile: 512, imagePx: 1542, cols: 23, rows: 21 },
	{ id: "1", mapPxPerTile: 1024, imagePx: 771, cols: 12, rows: 11 },
	{ id: "2", mapPxPerTile: 2048, imagePx: 386, cols: 6, rows: 6 },
	{ id: "3", mapPxPerTile: 4096, imagePx: 193, cols: 3, rows: 3 },
];

describe("level ceilings", () => {
	it("steps two zooms per level (a quarter of the image px per map px)", () => {
		const c = LEVELS.map((l) => levelCeiling(l, 1.27));
		expect(c[0] - c[1]).toBeCloseTo(2, 1);
		expect(c[1] - c[2]).toBeCloseTo(2, 1);
	});

	it("the tolerance lets z3 reach the whole-world fit of a small box", () => {
		// A small map box fits the whole world at about -4.5 at 127 %.
		expect(levelAt(LEVELS, 1.27, -4.5).id).toBe("3");
		// Without tolerance z3 would stop at about -4.75: the next level up would show.
		expect(levelCeiling(LEVELS[3], 1.27, 1)).toBeLessThan(-4.5);
	});

	it("picks the finest level when zoomed in past every ceiling", () => {
		expect(levelAt(LEVELS, 1.27, MAX_ZOOM).id).toBe("0");
	});
});

describe("level ranges", () => {
	const r = levelRanges(LEVELS, 1.27);
	it("each level shows under the next finer one while it loads", () => {
		expect(r[1].maxZoom).toBeCloseTo(levelCeiling(LEVELS[0], 1.27));
		expect(r[1].minZoom).toBeCloseTo(levelCeiling(LEVELS[2], 1.27));
	});
	it("coarsest reaches the floor, finest reaches past the max zoom", () => {
		expect(r[3].minZoom).toBeLessThan(ABSOLUTE_MIN_ZOOM);
		expect(r[0].maxZoom).toBeGreaterThan(MAX_ZOOM);
	});
	it("finer levels draw above coarser ones", () => {
		expect(r[0].zIndex).toBeGreaterThan(r[1].zIndex);
		expect(r[2].zIndex).toBeGreaterThan(r[3].zIndex);
	});
});

describe("zoom floor", () => {
	it("snapDown keeps snapped values and drops the rest to the step below", () => {
		expect(snapDown(-3.75)).toBe(-3.75);
		expect(snapDown(-3.6)).toBe(-3.75);
		expect(snapDown(0.1)).toBe(0);
	});
	it("is a snapped value, below the fit", () => {
		const f = zoomFloor(-3.75);
		expect(f).toBe(-4.25);
		expect(Math.abs(f % 0.25)).toBe(0);
		expect(zoomFloor(-3.8)).toBeLessThanOrEqual(-4.3);
	});
});

describe("max zoom", () => {
	it("is unchanged (1.5) with the full set, at 100 % and 127 %", () => {
		expect(maxZoomFor(LEVELS, 1.27)).toBe(1.5);
		expect(maxZoomFor(LEVELS, 1)).toBe(1.5);
	});
	it("caps a set without z0 at the finest level's snapped ceiling", () => {
		const shipped = LEVELS.slice(1);
		const cap = maxZoomFor(shipped, 1.27);
		expect(cap).toBe(-0.5);
		expect(Math.abs(cap % 0.25)).toBe(0);
		expect(cap).toBeLessThanOrEqual(levelCeiling(shipped[0], 1.27));
		expect(levelAt(shipped, 1.27, cap).id).toBe("1");
		expect(maxZoomFor(shipped, 1)).toBe(-0.25);
	});
	it("the finest range reaches past the cap and the floor stays under it", () => {
		const shipped = LEVELS.slice(1);
		expect(levelRanges(shipped, 1.27)[0].maxZoom).toBeGreaterThan(maxZoomFor(shipped, 1.27));
		expect(zoomFloor(5, undefined, -0.5)).toBe(-0.5);
		expect(zoomFloor(-3.75, undefined, -0.5)).toBe(-4.25);
	});
});

describe("level extent", () => {
	// 2026-12-18: the east column of the world view went missing. Pin that every level asks for
	// its whole grid, the partly covered last column and row included, and covers the image.
	const IMAGE = { w: 11700, h: 10300 }; // made up, near the tile set's size

	it("indexes every tile from 0 to cols-1 and 0 to rows-1", () => {
		for (const l of LEVELS) {
			const e = levelExtent(l);
			expect([e.minX, e.maxX, e.minY, e.maxY]).toEqual([0, l.cols - 1, 0, l.rows - 1]);
		}
		expect(levelExtent(LEVELS[2])).toMatchObject({ maxX: 5, maxY: 5 });
		expect(levelExtent(LEVELS[3])).toMatchObject({ maxX: 2, maxY: 2 });
	});

	it("covers the whole image at every level, with less than one tile to spare", () => {
		for (const l of LEVELS) {
			const e = levelExtent(l);
			expect(e.east).toBeGreaterThanOrEqual(IMAGE.w);
			expect(e.south).toBeGreaterThanOrEqual(IMAGE.h);
			expect(e.east - IMAGE.w).toBeLessThan(l.mapPxPerTile);
			expect(e.south - IMAGE.h).toBeLessThan(l.mapPxPerTile);
		}
	});

	it("keeps each level's layer in its own compositor layer", () => {
		// Without will-change WebView2 painted only part of a level at the world view and the tiles
		// stopped at a straight edge. Only the real app shows it.
		const css = readFileSync(new URL("../components/real-map.css", import.meta.url), "utf8");
		expect(css).toMatch(/\.bdo-tile-layer \.leaflet-tile-container\s*\{[^}]*will-change:\s*transform/);
	});
});
