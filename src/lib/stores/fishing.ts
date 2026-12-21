/**
 * The fishing data, loaded once per session after the map (docs/FISHING_ZONES_DESIGN.md section 5).
 *
 * Status: `loading` until `loadFishingData` answers; `no-map` (no `map/` folder), `no-fishing` (a
 * map folder with no `fishing` block), `broken` (a block whose files are missing, damaged or fail
 * their hash: one toast and a diagnostic line), or `ready`. A broken fishing block never touches the
 * barter map: `mapDataStore` is not changed here.
 *
 * The zone index (`zone-index.bin`, 3D only) loads apart, the first time 3D starts
 * (`loadZoneIndex`). A bad index leaves 3D running without the highlight, with one toast a session.
 */
import { writable } from "svelte/store";
import { diagLog } from "$lib/services/loot-diagnostic";
import { loadFishingFiles, loadFishingIndex, type FishingData } from "$lib/services/fishing-load";
import { parseFishingBlock } from "$lib/services/fishing-zones";
import type { ZoneIndex } from "$lib/models/fishing";
import { loadMapData, url } from "$lib/stores/barter-map";
import { showToast } from "$lib/stores/toast";
import { fishingFishStore, fishingOpenZoneStore } from "$lib/stores/ui-state";
import { m } from "$lib/paraglide/messages";
import { get } from "svelte/store";

export type FishingStatus = "loading" | "ready" | "no-map" | "no-fishing" | "broken";

export const fishingDataStore = writable<FishingData | null>(null);
export const fishingStatusStore = writable<FishingStatus>("loading");

let pending: Promise<void> | null = null;

async function load(): Promise<void> {
	const map = await loadMapData();
	if (!map) {
		fishingStatusStore.set("no-map");
		return;
	}
	if (map.manifest.fishing === undefined) {
		fishingStatusStore.set("no-fishing");
		return;
	}
	const block = parseFishingBlock(map.manifest.fishing);
	if (!block) {
		diagLog("fishing", "the manifest's fishing block failed validation");
		showToast(m.fishing_damaged_toast(), "error", 6000);
		fishingStatusStore.set("broken");
		return;
	}
	const result = await loadFishingFiles(block, url);
	if (!result.ok) {
		diagLog("fishing", `fishing data not usable: ${result.reason}`);
		showToast(m.fishing_damaged_toast(), "error", 6000);
		fishingStatusStore.set("broken");
		return;
	}
	const data = result.data;
	// A fish or zone a rebuild no longer has is forgotten.
	const fishId = get(fishingFishStore);
	if (fishId !== null && !data.fishById.has(fishId)) fishingFishStore.set(null);
	const key = get(fishingOpenZoneStore);
	if (key !== null && !data.zones.zones.some((z) => z.key === key && z.kind === "water")) fishingOpenZoneStore.set(null);
	fishingDataStore.set(data);
	fishingStatusStore.set("ready");
}

/** Load the fishing data. Runs once per session; later calls return the first run. Never throws. */
export function loadFishingData(): Promise<void> {
	if (pending) return pending;
	pending = load().catch((e) => {
		diagLog("fishing", `fishing data not usable: ${String(e)}`);
		fishingStatusStore.set("broken");
	});
	return pending;
}

let indexPending: Promise<ZoneIndex | null> | null = null;
let indexFailed = false;

/** The index cannot be drawn (damaged, or the GPU refused it): a diagnostic line, and one toast a session. */
export function failZoneIndex(reason: string): void {
	diagLog("fishing", `zone index not usable, 3D shows no zones: ${reason}`);
	if (indexFailed) return;
	indexFailed = true;
	showToast(m.fishing_index_damaged_toast(), "error", 6000);
}

/**
 * The zone index for the 3D highlight, loaded and checked the first time it is asked for (when 3D
 * starts; 2D never asks), then kept for the session. `null` when the fishing data is not loaded, or
 * when the index is bad (then `failZoneIndex` has run). Never throws.
 */
export function loadZoneIndex(): Promise<ZoneIndex | null> {
	const data = get(fishingDataStore);
	if (!data) return Promise.resolve(null);
	if (!indexPending) {
		indexPending = loadFishingIndex(data.block, url).then((r) => {
			if (r.ok) return r.index;
			failZoneIndex(r.reason);
			return null;
		});
	}
	return indexPending;
}

/** Test hook. */
export function resetFishingForTests(): void {
	pending = null;
	indexPending = null;
	indexFailed = false;
	fishingDataStore.set(null);
	fishingStatusStore.set("loading");
}
