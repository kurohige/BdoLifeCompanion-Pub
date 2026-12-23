/**
 * Height preparation for the 3D barter map (docs/BARTER_REAL_MAP_DESIGN.md section 5, "What the
 * owner decided after the spike"). Runs once when 3D starts, on a copy: `heights.bin` stays a
 * faithful copy of the source, so a later change here needs no map rebuild.
 *
 * In order:
 *   1. lake holes flattened to their rim (`fillLakeHoles`),
 *   2. the cliffs where the data stops turned into ramps (`rampGapEdges`),
 *   3. at draw time, heights below the sea clamped flat and the rest scaled 2x (`sceneHeight`).
 *
 * Pure functions on plain arrays: no three.js, no DOM, no `$lib` import at run time.
 */

import type { MapTerrainInfo } from "$lib/models/world-map";
import type { Terrain } from "./terrain";

/** Vertical exaggeration, fixed. Owner picked 2x on 2026-12-18 (1x flat, 3x turns small islands to spikes). */
export const HEIGHT_SCALE = 2;

/**
 * Steepest ramp at the data gap, in map px of height (at 1x) per map px of distance. The spike's
 * value, which the owner judged at 2x (so about 45 degrees on screen).
 */
export const GAP_RAMP_SLOPE = 0.5;

/** Largest covered lake in the shipped grid is 100 samples. Larger gaps stay unfilled. */
export const MAX_LAKE_SAMPLES = 128;

/** World units per u16 step. */
export function unitsPerStep(info: MapTerrainInfo): number {
	return (info.hMax - info.hMin) / 65535;
}

/** The u16 value of the sea level (rounded). */
export function seaValue(info: MapTerrainInfo): number {
	return Math.round((info.seaLevel - info.hMin) / unitsPerStep(info));
}

/**
 * Height in scene units (map px) of a world height: zero at and below the sea (the sea is flat
 * and keeps the map's own colour), scaled by `scale` above it.
 */
export function sceneHeight(worldHeight: number, seaLevel: number, worldPerMapPx: number, scale = HEIGHT_SCALE): number {
	return Math.max(0, (worldHeight - seaLevel) / worldPerMapPx) * scale;
}

export interface LakeFillResult {
	data: Uint16Array;
	/** Holes filled. */
	holes: number;
	/** Samples written. */
	samples: number;
}

/**
 * Flattens the small "no terrain" holes inside land (probably lakes) to the lowest height of
 * their rim. A hole is a connected region (8 neighbours) of `noTerrain` samples that:
 *   - does not touch the edge of the grid, and
 *   - has only real terrain above the sea on its rim (no sample at or below `seaV`, which
 *     includes the deep-ocean fill), and
 *   - contains at most MAX_LAKE_SAMPLES samples.
 * Every sample of such a hole gets the rim's lowest value. Nothing outside the holes changes;
 * `data` itself is not modified.
 */
export function fillLakeHoles(
	data: Uint16Array,
	width: number,
	height: number,
	noTerrain: number,
	seaV: number,
): LakeFillResult {
	const out = new Uint16Array(data);
	const n = width * height;
	const seen = new Uint8Array(n);
	// One queue for every region: a region's samples are queue[0 .. len) while it is walked.
	const queue = new Int32Array(n);
	let holes = 0;
	let samples = 0;
	for (let start = 0; start < n; start++) {
		if (seen[start] || data[start] !== noTerrain) continue;
		seen[start] = 1;
		queue[0] = start;
		let len = 1;
		let head = 0;
		let edge = false;
		let sea = false;
		let rimMin = Infinity;
		while (head < len) {
			const o = queue[head++];
			const i = (o / width) | 0;
			const j = o - i * width;
			if (i === 0 || j === 0 || i === height - 1 || j === width - 1) edge = true;
			for (let di = -1; di <= 1; di++) {
				const ii = i + di;
				if (ii < 0 || ii >= height) continue;
				for (let dj = -1; dj <= 1; dj++) {
					if (di === 0 && dj === 0) continue;
					const jj = j + dj;
					if (jj < 0 || jj >= width) continue;
					const p = ii * width + jj;
					const v = data[p];
					if (v === noTerrain) {
						if (!seen[p]) {
							seen[p] = 1;
							queue[len++] = p;
						}
					} else if (v <= seaV) {
						sea = true;
					} else if (v < rimMin) {
						rimMin = v;
					}
				}
			}
		}
		if (edge || sea || len > MAX_LAKE_SAMPLES || rimMin === Infinity) continue;
		holes++;
		samples += len;
		for (let k = 0; k < len; k++) out[queue[k]] = rimMin;
	}
	return { data: out, holes, samples };
}

export interface RampResult {
	data: Uint16Array;
	/** Samples lowered. */
	lowered: number;
	maxSample: number;
}

/**
 * The source's heights stop in a ragged line across the southern mountains, where the samples
 * hold the "no terrain" fill (about the sea level): high ground there ends in a wall. This caps
 * the height of present ground at `seaV + distance * capPerSample`, where distance (in samples,
 * 1 straight and 1.4 diagonal) is to the nearest `noTerrain` sample, so a wall becomes a ramp.
 * Only samples above the sea within reach of the gap are lowered; nothing is raised, and the gap
 * itself is not touched. `data` itself is not modified.
 */
export function rampGapEdges(
	data: Uint16Array,
	width: number,
	height: number,
	noTerrain: number,
	seaV: number,
	capPerSample: number,
): RampResult {
	const W = width;
	const H = height;
	const dist = new Float32Array(W * H).fill(1e9);
	for (let o = 0; o < dist.length; o++) if (data[o] === noTerrain) dist[o] = 0;
	// Chamfer distance, two passes.
	for (let i = 0; i < H; i++)
		for (let j = 0; j < W; j++) {
			const o = i * W + j;
			let d = dist[o];
			if (j > 0) d = Math.min(d, dist[o - 1] + 1);
			if (i > 0) {
				d = Math.min(d, dist[o - W] + 1);
				if (j > 0) d = Math.min(d, dist[o - W - 1] + 1.4);
				if (j < W - 1) d = Math.min(d, dist[o - W + 1] + 1.4);
			}
			dist[o] = d;
		}
	for (let i = H - 1; i >= 0; i--)
		for (let j = W - 1; j >= 0; j--) {
			const o = i * W + j;
			let d = dist[o];
			if (j < W - 1) d = Math.min(d, dist[o + 1] + 1);
			if (i < H - 1) {
				d = Math.min(d, dist[o + W] + 1);
				if (j < W - 1) d = Math.min(d, dist[o + W + 1] + 1.4);
				if (j > 0) d = Math.min(d, dist[o + W - 1] + 1.4);
			}
			dist[o] = d;
		}
	const out = new Uint16Array(data);
	let lowered = 0;
	let maxSample = 0;
	for (let o = 0; o < out.length; o++) {
		if (out[o] > seaV) {
			const cap = Math.round(seaV + dist[o] * capPerSample);
			if (out[o] > cap) {
				out[o] = cap;
				lowered++;
			}
		}
		if (out[o] > maxSample) maxSample = out[o];
	}
	return { data: out, lowered, maxSample };
}

export interface PreparedTerrain {
	terrain: Terrain;
	holes: number;
	holeSamples: number;
	lowered: number;
	maxSample: number;
}

/**
 * The terrain the 3D view draws: lakes flattened first (so no ramp is cut around a lake), then
 * the gap ramped. `worldPerMapPx` is the manifest transform's world units per map px.
 */
export function prepareTerrain(t: Terrain, worldPerMapPx: number, slope = GAP_RAMP_SLOPE): PreparedTerrain {
	const { info, width, height } = t;
	const noTerrain = info.fill[1];
	const seaV = seaValue(info);
	const lakes = fillLakeHoles(t.data, width, height, noTerrain, seaV);
	const capPerSample = (info.pxPerSample * slope * worldPerMapPx) / unitsPerStep(info);
	const ramp = rampGapEdges(lakes.data, width, height, noTerrain, seaV, capPerSample);
	return {
		terrain: { ...t, data: ramp.data },
		holes: lakes.holes,
		holeSamples: lakes.samples,
		lowered: ramp.lowered,
		maxSample: ramp.maxSample,
	};
}
