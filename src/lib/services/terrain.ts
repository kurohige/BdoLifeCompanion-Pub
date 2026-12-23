/**
 * The terrain heights of the real game map (docs/BARTER_REAL_MAP_DESIGN.md section 5, "3D").
 *
 * `map/terrain/heights.v2.bin` holds a mosaic of u16 samples (packed, see `decodeHeightsV2`; the
 * decoded grid is little-endian, one sample per `pxPerSample` map pixels, starting at `originPx` (map pixels, same space as `worldToMapPx`)). The manifest's
 * optional `terrain` block describes it. Nothing here knows a number of the real data: every
 * figure comes from the manifest.
 *
 * Imported by `scripts/build_barter_map.mjs` (Node strips the types), so this file must not
 * import anything at run time (no `$lib` alias).
 */

import type { MapTerrainInfo } from "$lib/models/world-map";

/** The loaded mosaic: samples row major, row 0 = north, plus the manifest block that describes it. */
export interface Terrain {
	width: number;
	height: number;
	data: Uint16Array;
	info: MapTerrainInfo;
}

/** Samples of the u16 grid to world heights: linear between `hMin` and `hMax`. */
export function heightOfSample(info: MapTerrainInfo, v: number): number {
	return info.hMin + (v * (info.hMax - info.hMin)) / 65535;
}

/**
 * Height in world units at a point given in map pixels (the position `worldToMapPx` returns).
 * Bilinear between the four nearest samples, after the manifest's phase shift. Outside the
 * mosaic it returns the sea level.
 */
export function sampleHeight(terrain: Terrain, mapPxX: number, mapPxY: number): number {
	const { info, width, height, data } = terrain;
	const fj = (mapPxX + info.phasePx[0] - info.originPx[0]) / info.pxPerSample;
	const fi = (mapPxY + info.phasePx[1] - info.originPx[1]) / info.pxPerSample;
	if (!(fj >= 0 && fi >= 0 && fj <= width - 1 && fi <= height - 1)) return info.seaLevel;
	// The last row and column take the cell before them, so a point on the edge is in range.
	const j0 = Math.min(Math.floor(fj), width - 2);
	const i0 = Math.min(Math.floor(fi), height - 2);
	const a = fi - i0;
	const b = fj - j0;
	const o = i0 * width + j0;
	const v =
		data[o] * (1 - a) * (1 - b) + data[o + 1] * (1 - a) * b + data[o + width] * a * (1 - b) + data[o + width + 1] * a * b;
	return heightOfSample(info, v);
}

/** The packed file's header: magic, version, predictor, width, height, raw byte length (little endian). */
export const HEIGHTS_V2_MAGIC = "BDHT";
export const HEIGHTS_V2_VERSION = 2;
/** Predictor 1: each sample minus the one above it (row 0: the one to its left, sample 0: itself), wrapping u16. */
export const HEIGHTS_V2_PREDICTOR_UP = 1;
export const HEIGHTS_V2_HEADER_BYTES = 20;

/** Predictor and byte shuffle: the bytes that get deflated (all low bytes, then all high bytes). */
export function heightsToShuffled(data: Uint16Array, width: number, height: number): Uint8Array {
	const n = width * height;
	const out = new Uint8Array(n * 2);
	for (let i = 0; i < height; i++) {
		for (let j = 0; j < width; j++) {
			const o = i * width + j;
			const pred = i > 0 ? data[o - width] : j > 0 ? data[o - 1] : 0;
			const r = (data[o] - pred) & 0xffff;
			out[o] = r & 255;
			out[n + o] = r >> 8;
		}
	}
	return out;
}

/** The reverse of `heightsToShuffled`. */
export function heightsFromShuffled(bytes: Uint8Array, width: number, height: number): Uint16Array {
	const n = width * height;
	const out = new Uint16Array(n);
	for (let i = 0; i < height; i++) {
		for (let j = 0; j < width; j++) {
			const o = i * width + j;
			const pred = i > 0 ? out[o - width] : j > 0 ? out[o - 1] : 0;
			out[o] = (pred + (bytes[o] | (bytes[n + o] << 8))) & 0xffff;
		}
	}
	return out;
}

/** Builds the packed file; `deflate` is zlib's `deflateSync` (build script, tests), the zlib format. */
export function encodeHeightsV2(data: Uint16Array, width: number, height: number, deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
	const body = deflate(heightsToShuffled(data, width, height));
	const out = new Uint8Array(HEIGHTS_V2_HEADER_BYTES + body.length);
	const dv = new DataView(out.buffer);
	for (let k = 0; k < 4; k++) out[k] = HEIGHTS_V2_MAGIC.charCodeAt(k);
	dv.setUint16(4, HEIGHTS_V2_VERSION, true);
	dv.setUint16(6, HEIGHTS_V2_PREDICTOR_UP, true);
	dv.setUint32(8, width, true);
	dv.setUint32(12, height, true);
	dv.setUint32(16, width * height * 2, true);
	out.set(body, HEIGHTS_V2_HEADER_BYTES);
	return out;
}

/**
 * Unpacks the file into the grid. `null` on a bad header, a size other than `width` x `height`, a
 * stream the webview cannot inflate, or an inflated length that is not the one the header names.
 */
export async function decodeHeightsV2(packed: ArrayBuffer, width: number, height: number): Promise<Uint16Array | null> {
	try {
		if (packed.byteLength <= HEIGHTS_V2_HEADER_BYTES) return null;
		const head = new Uint8Array(packed, 0, 4);
		for (let k = 0; k < 4; k++) if (head[k] !== HEIGHTS_V2_MAGIC.charCodeAt(k)) return null;
		const dv = new DataView(packed);
		if (dv.getUint16(4, true) !== HEIGHTS_V2_VERSION || dv.getUint16(6, true) !== HEIGHTS_V2_PREDICTOR_UP) return null;
		const rawLen = width * height * 2;
		if (dv.getUint32(8, true) !== width || dv.getUint32(12, true) !== height || dv.getUint32(16, true) !== rawLen) return null;
		const stream = new Blob([new Uint8Array(packed, HEIGHTS_V2_HEADER_BYTES)]).stream().pipeThrough(new DecompressionStream("deflate"));
		const inflated = new Uint8Array(await new Response(stream).arrayBuffer());
		if (inflated.length !== rawLen) return null;
		return heightsFromShuffled(inflated, width, height);
	} catch {
		return null;
	}
}

/** Lower-case hex SHA-256 of a byte buffer (Web Crypto, present in the webview and in Node). */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Wraps the unpacked grid's bytes as a `Terrain` after checking its length and hash against the
 * manifest block (`bytes` and `sha256` describe the unpacked grid). `null` when either differs.
 */
export async function terrainFromBytes(info: MapTerrainInfo, bytes: ArrayBuffer): Promise<Terrain | null> {
	if (bytes.byteLength !== info.bytes) return null;
	if (info.bytes !== info.width * info.height * 2) return null;
	if ((await sha256Hex(bytes)) !== info.sha256.toLowerCase()) return null;
	return { width: info.width, height: info.height, data: new Uint16Array(bytes), info };
}

export async function terrainFromPacked(info: MapTerrainInfo, packed: ArrayBuffer): Promise<Terrain | null> {
	const grid = await decodeHeightsV2(packed, info.width, info.height);
	return grid ? terrainFromBytes(info, grid.buffer as ArrayBuffer) : null;
}

/**
 * Fetches `heights.v2.bin`, unpacks it and checks it. `urlFor` is the `bdomap` URL helper (the caller owns
 * `convertFileSrc`); `fetchFn` is only replaced in tests. Returns `null` when the manifest has no
 * terrain block, the request fails, or the size or hash is wrong: the caller stays in 2D.
 */
export async function loadTerrain(
	manifest: { revision: string; terrain?: MapTerrainInfo },
	urlFor: (path: string, revision: string) => string,
	fetchFn: typeof fetch = fetch,
): Promise<Terrain | null> {
	const info = manifest.terrain;
	if (!info) return null;
	try {
		const res = await fetchFn(urlFor(info.file, manifest.revision));
		if (!res.ok) return null;
		return await terrainFromPacked(info, await res.arrayBuffer());
	} catch {
		return null;
	}
}
