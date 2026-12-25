import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { FishingData } from "./fishing-load";
import { fishingDataStore } from "$lib/stores/fishing";
import { fishingFishStore, fishingListExpandedStore, fishingOpenZoneStore, fishingSearchStore } from "$lib/stores/ui-state";
import { pendingFishingMapMove } from "./detached-map-main";
import { showFish } from "./fishing-jump";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: (p: string) => p }));
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

const zone = (i: number, bbox: number[]) => ({ i, key: `#00000${i}`, name: `Zone ${i}`, kind: "water", bbox, catches: [], seen: [], groups: [] });
const data = {
	zones: { zones: [zone(0, [0, 0, 10, 10]), zone(1, [50, 50, 60, 60]), zone(2, [20, 5, 30, 40])] },
	fishById: new Map([[8207, { id: 8207, en: "Porgy" }]]),
	byFish: new Map([[8207, { hits: [{ zone: 0 }, { zone: 2 }], unmarked: [] }]]),
} as unknown as FishingData;

beforeEach(() => {
	fishingDataStore.set(data);
	fishingFishStore.set(null);
	fishingOpenZoneStore.set("#000001");
	fishingListExpandedStore.set(true);
	fishingSearchStore.set("");
});

describe("showFish", () => {
	it("picks the fish and frames all its zones, with no zone open", () => {
		expect(showFish(8207, null)).toBe(true);
		expect([get(fishingFishStore), get(fishingSearchStore), get(fishingOpenZoneStore), get(fishingListExpandedStore)]).toEqual([8207, "Porgy", null, false]);
		expect(get(pendingFishingMapMove)).toMatchObject({ rect: [0, 0, 30, 40], padPx: 40 });
	});

	it("opens one zone and goes there", () => {
		expect(showFish(8207, 2)).toBe(true);
		expect(get(fishingOpenZoneStore)).toBe("#000002");
		expect(get(pendingFishingMapMove)).toMatchObject({ rect: [20, 5, 30, 40], padPx: 60 });
	});

	it("changes nothing for an item that is no fish, or without the data", () => {
		expect(showFish(1, null)).toBe(false);
		fishingDataStore.set(null);
		expect(showFish(8207, null)).toBe(false);
		expect(get(fishingFishStore)).toBeNull();
	});
});
