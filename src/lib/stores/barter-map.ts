/**
 * The real game map data, loaded once per session (docs/BARTER_REAL_MAP_DESIGN.md section 4).
 *
 * The files sit in a `map/` folder beside the exe and are served by the `bdomap` scheme, so
 * they are read with `fetch`. No Tauri command is involved.
 *
 * `mapDataStore` stays `null` (the sketch map shows) unless all of these hold:
 *   1. `manifest.json` loads and parses;
 *   2. `barter-positions.json` loads, parses and places at least one island;
 *   3. every z3 tile (the coarsest level) of the primary source loads.
 *
 * Absent (`manifest.json` not there): `null`, no message. Present but broken: `null`, one
 * toast and a line in the diagnostic log.
 */

import { writable } from "svelte/store";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { LoadedMap, MapManifest } from "$lib/models/world-map";
import { parseBarterPositions, parseMapManifest } from "$lib/services/world-map";
import { diagLog } from "$lib/services/loot-diagnostic";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";

const SCHEME = "bdomap";

/** The loaded map, or `null` (absent, broken, or not loaded yet). */
export const mapDataStore = writable<LoadedMap | null>(null);

/**
 * True once the 3D view failed this session (no WebGL2, a lost context, a bad `heights.bin`):
 * the 2D | 3D switch is hidden until the next launch, so the failure is told once.
 */
export const terrain3dFailedStore = writable(false);

/** The 3D view could not go on: one toast, a diagnostic line, and 2D for the rest of the session. */
export function failTerrain3d(reason: string): void {
	diagLog("barter-map", `3D view not usable: ${reason}`);
	terrain3dFailedStore.set(true);
	showToast(m.bartering_map_3d_failed_toast(), "error", 6000);
}

/** True while `loadMapData` is working. */
export const mapDataLoadingStore = writable(false);

let pending: Promise<LoadedMap | null> | null = null;

/** A `bdomap` URL for a file under `map/`; also what `loadTerrain` is given. */
export function url(path: string, revision?: string): string {
	const base = convertFileSrc(path, SCHEME);
	return revision ? `${base}?r=${encodeURIComponent(revision)}` : base;
}

async function fetchOk(target: string): Promise<Response | null> {
	try {
		const res = await fetch(target);
		return res.ok ? res : null;
	} catch {
		return null;
	}
}

/** The coarsest level of the primary source, and the paths of its tiles. */
function probePaths(manifest: MapManifest): string[] {
	const levels = manifest.sources[0].levels;
	const coarsest = levels.reduce((a, b) => (b.mapPxPerTile > a.mapPxPerTile ? b : a));
	const out: string[] = [];
	for (let x = 0; x < coarsest.cols; x++) {
		for (let y = 0; y < coarsest.rows; y++) out.push(`tiles/${coarsest.id}/${x}_${y}.webp`);
	}
	return out;
}

function broken(reason: string): null {
	diagLog("barter-map", `map data not usable: ${reason}`);
	showToast(m.bartering_map_damaged_toast(), "error", 6000);
	return null;
}

async function load(): Promise<LoadedMap | null> {
	const manifestRes = await fetchOk(url("manifest.json"));
	if (!manifestRes) return null; // no map folder: normal, say nothing

	let manifestRaw: unknown;
	try {
		manifestRaw = await manifestRes.json();
	} catch {
		return broken("manifest.json is not valid JSON");
	}
	const manifest = parseMapManifest(manifestRaw);
	if (!manifest) return broken("manifest.json failed validation");

	const positionsRes = await fetchOk(url("barter-positions.json", manifest.revision));
	if (!positionsRes) return broken("barter-positions.json could not be read");
	let positionsRaw: unknown;
	try {
		positionsRaw = await positionsRes.json();
	} catch {
		return broken("barter-positions.json is not valid JSON");
	}
	const positions = parseBarterPositions(positionsRaw);
	if (!positions) return broken("barter-positions.json failed validation");
	if (Object.keys(positions.islands).length === 0) return broken("barter-positions.json places no island");

	const probes = await Promise.all(probePaths(manifest).map((p) => fetchOk(url(p, manifest.revision))));
	if (probes.some((r) => r === null)) return broken("a coarse tile could not be read");

	return { manifest, positions };
}

/**
 * Load the map data. Runs once per session: later calls return the first result. Never
 * throws.
 */
export function loadMapData(): Promise<LoadedMap | null> {
	if (pending) return pending;
	mapDataLoadingStore.set(true);
	pending = load()
		.catch((e) => broken(String(e)))
		.then((result) => {
			mapDataStore.set(result);
			mapDataLoadingStore.set(false);
			return result;
		});
	return pending;
}

/** Test hook: forget the session result so `loadMapData` runs again. */
export function resetMapDataForTests(): void {
	pending = null;
	mapDataStore.set(null);
	mapDataLoadingStore.set(false);
	terrain3dFailedStore.set(false);
}
