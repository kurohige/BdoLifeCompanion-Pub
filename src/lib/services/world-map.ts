/**
 * Pure helpers for the real game map (docs/BARTER_REAL_MAP_DESIGN.md).
 *
 * - the world <-> map pixel transform, with numbers read from the manifest;
 * - strict parsers for `manifest.json` and `barter-positions.json`;
 * - `resolveIslandPositions`, the one place that turns islands, the saved layout and the
 *   loaded map into placed nodes (Routes, Logs and the log thumbnails all call it).
 *
 * No coordinate or transform number of the real map is in this file.
 */

import type { BarterMapLayout, IslandNode, IslandsData } from "$lib/models/bartering";
import type {
	BarterPosition,
	BarterPositions,
	LoadedMap,
	MapBounds,
	MapLevel,
	MapManifest,
	MapSource,
	MapTerrainInfo,
	MapSpace,
	PlacedIsland,
	ResolvedIslands,
	WorldTransform,
} from "$lib/models/world-map";

/** Smallest span a view fits to, per space (the log thumbnails and the map fitter). */
export const MIN_SPAN_SKETCH = 200;
export const MIN_SPAN_WORLD = 1530;

export function minSpanFor(space: MapSpace): number {
	return space === "world" ? MIN_SPAN_WORLD : MIN_SPAN_SKETCH;
}

// ---------------------------------------------------------------- transform

/** World x/z to map pixels (origin top left, y down: world z grows to the north). */
export function worldToMapPx(t: WorldTransform, x: number, z: number): { x: number; y: number } {
	return {
		x: (x / t.worldPerSector - t.left) * t.pxPerSector,
		y: (t.top - z / t.worldPerSector) * t.pxPerSector,
	};
}

/** Inverse of `worldToMapPx`. */
export function mapPxToWorld(t: WorldTransform, px: number, py: number): { x: number; z: number } {
	return {
		x: (px / t.pxPerSector + t.left) * t.worldPerSector,
		z: (t.top - py / t.pxPerSector) * t.worldPerSector,
	};
}

// ------------------------------------------------------------------ parsing

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNum(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

function isPosNum(v: unknown): v is number {
	return isNum(v) && v > 0;
}

function parseTransform(raw: unknown): WorldTransform | null {
	if (!isRecord(raw)) return null;
	const { left, right, bottom, top, worldPerSector, pxPerSector, imageWidth, imageHeight } = raw;
	if (!isNum(left) || !isNum(right) || !isNum(bottom) || !isNum(top)) return null;
	if (!isPosNum(worldPerSector) || !isPosNum(pxPerSector)) return null;
	if (!isPosNum(imageWidth) || !isPosNum(imageHeight)) return null;
	return { left, right, bottom, top, worldPerSector, pxPerSector, imageWidth, imageHeight };
}

function parseLevel(raw: unknown): MapLevel | null {
	if (!isRecord(raw)) return null;
	const { id, mapPxPerTile, imagePx, cols, rows } = raw;
	if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,8}$/.test(id)) return null;
	if (!isPosNum(mapPxPerTile) || !isPosNum(imagePx)) return null;
	if (!Number.isInteger(cols) || !Number.isInteger(rows)) return null;
	if ((cols as number) < 1 || (rows as number) < 1) return null;
	return { id, mapPxPerTile, imagePx, cols: cols as number, rows: rows as number };
}

function parseBounds(raw: unknown): MapBounds | null | undefined {
	if (raw === null || raw === undefined) return null;
	if (!isRecord(raw)) return undefined;
	const { minX, maxX, minZ, maxZ } = raw;
	if (!isNum(minX) || !isNum(maxX) || !isNum(minZ) || !isNum(maxZ)) return undefined;
	return { minX, maxX, minZ, maxZ };
}

function parseSource(raw: unknown): MapSource | null {
	if (!isRecord(raw)) return null;
	const { id, terrain, levels } = raw;
	if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,8}$/.test(id)) return null;
	if (typeof terrain !== "boolean") return null;
	const transform = parseTransform(raw.transform);
	if (!transform) return null;
	const bounds = parseBounds(raw.bounds);
	if (bounds === undefined) return null;
	if (!Array.isArray(levels) || levels.length === 0) return null;
	const out: MapLevel[] = [];
	for (const l of levels) {
		const level = parseLevel(l);
		if (!level) return null;
		out.push(level);
	}
	return { id, transform, bounds, terrain, levels: out };
}

function isPair(v: unknown): v is [number, number] {
	return Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
}

/** The optional `terrain` block: `undefined` = absent (valid), `null` = present but wrong. */
function parseTerrain(raw: unknown): MapTerrainInfo | null | undefined {
	if (raw === undefined) return undefined;
	if (!isRecord(raw)) return null;
	const { file, width, height, originPx, pxPerSample, phasePx, hMin, hMax, seaLevel, fill, bytes, sha256 } = raw;
	if (file !== "terrain/heights.v2.bin") return null;
	if (!Number.isInteger(width) || !Number.isInteger(height) || (width as number) < 2 || (height as number) < 2) return null;
	if (!isPair(originPx) || !isPosNum(pxPerSample) || !isPair(phasePx)) return null;
	if (!isNum(hMin) || !isNum(hMax) || hMax <= hMin || !isNum(seaLevel)) return null;
	if (!isPair(fill) || !fill.every((f) => Number.isInteger(f) && f >= 0 && f <= 65535)) return null;
	if (!Number.isInteger(bytes) || bytes !== (width as number) * (height as number) * 2) return null;
	if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) return null;
	return {
		file,
		width: width as number,
		height: height as number,
		originPx: [originPx[0], originPx[1]],
		pxPerSample,
		phasePx: [phasePx[0], phasePx[1]],
		hMin,
		hMax,
		seaLevel,
		fill: [fill[0], fill[1]],
		bytes: bytes as number,
		sha256: sha256.toLowerCase(),
	};
}

/** Accepts schema `bdolc.map` version 1 and checks every field's type; anything else is `null`. */
export function parseMapManifest(raw: unknown): MapManifest | null {
	if (!isRecord(raw)) return null;
	if (raw.schema !== "bdolc.map" || raw.version !== 1) return null;
	if (typeof raw.revision !== "string" || raw.revision === "") return null;
	if (!Array.isArray(raw.attribution) || !raw.attribution.every((a) => typeof a === "string")) {
		return null;
	}
	if (!Array.isArray(raw.sources) || raw.sources.length === 0) return null;
	const sources: MapSource[] = [];
	for (const s of raw.sources) {
		const source = parseSource(s);
		if (!source) return null;
		sources.push(source);
	}
	const terrain = parseTerrain(raw.terrain);
	if (terrain === null) return null;
	return {
		schema: "bdolc.map",
		version: 1,
		revision: raw.revision,
		attribution: [...raw.attribution] as string[],
		sources,
		...(terrain ? { terrain } : {}),
		// Not validated here on purpose (docs/FISHING_ZONES_DESIGN.md section 2): parseFishingBlock does it.
		...(raw.fishing !== undefined ? { fishing: raw.fishing } : {}),
	};
}

/** Accepts schema `bdolc.barter-positions` version 1; a bad entry rejects the whole file. */
export function parseBarterPositions(raw: unknown): BarterPositions | null {
	if (!isRecord(raw)) return null;
	if (raw.schema !== "bdolc.barter-positions" || raw.version !== 1) return null;
	if (typeof raw.generatedAt !== "string") return null;
	if (!isRecord(raw.islands)) return null;
	const islands: Record<string, BarterPosition> = {};
	for (const [id, p] of Object.entries(raw.islands)) {
		if (!isRecord(p)) return null;
		if (!isNum(p.x) || !isNum(p.z)) return null;
		if (p.y !== undefined && !isNum(p.y)) return null;
		if (typeof p.src !== "string") return null;
		islands[id] = p.y === undefined ? { x: p.x, z: p.z, src: p.src } : { x: p.x, y: p.y, z: p.z, src: p.src };
	}
	return {
		schema: "bdolc.barter-positions",
		version: 1,
		generatedAt: raw.generatedAt,
		islands,
	};
}

// ---------------------------------------------------------------- resolver

/**
 * One list of placed islands for every view.
 *
 * - `map === null`: today's behaviour exactly: shipped islands with the saved position
 *   overrides applied, then the custom nodes. Space `sketch`.
 * - `map` loaded: every shipped island with an entry in the positions file is placed at its
 *   true position in map pixels (primary source's transform). The rest, and every custom
 *   node, are `unplaced` (still tradable from the search). Overrides are ignored but never
 *   touched. Space `world`.
 */
export function resolveIslandPositions(
	data: IslandsData | null,
	layout: BarterMapLayout,
	map: LoadedMap | null,
): ResolvedIslands {
	const space: MapSpace = map ? "world" : "sketch";
	const minSpan = minSpanFor(space);
	if (!data) return { space, nodes: [], unplaced: [], minSpan };

	if (!map) {
		const shipped: PlacedIsland[] = data.nodes.map((n) => {
			const o = layout.positionOverrides[n.id];
			return o ? { ...n, x: o.x, y: o.y } : n;
		});
		const custom: PlacedIsland[] = layout.customNodes.map((c) => ({ ...c }));
		return { space, nodes: [...shipped, ...custom], unplaced: [], minSpan };
	}

	const transform = map.manifest.sources[0].transform;
	const nodes: PlacedIsland[] = [];
	const unplaced: IslandNode[] = [];
	for (const n of data.nodes) {
		const p = map.positions.islands[n.id];
		if (!p) {
			unplaced.push(n);
			continue;
		}
		const px = worldToMapPx(transform, p.x, p.z);
		nodes.push({ ...n, x: px.x, y: px.y, src: p.src });
	}
	for (const c of layout.customNodes) unplaced.push({ ...c });
	return { space, nodes, unplaced, minSpan };
}
