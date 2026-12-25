/**
 * "Fished at" in the item panel: opens a fish on the Fishing tab's map, with all its zones in view
 * or with one zone open. The caller switches the tab; the map view takes the camera move when it is
 * ready, or the detached map window takes it when Fishing is popped out.
 */
import { get } from "svelte/store";
import { fishingDataStore } from "$lib/stores/fishing";
import { fishingFishStore, fishingListExpandedStore, fishingOpenZoneStore, fishingSearchStore } from "$lib/stores/ui-state";
import { moveDetachedFishing } from "./detached-map-main";
import { unionBox } from "./fishing-zones";

/** `zone` is a FishingZone.i, or null for all the fish's zones. False when the data does not have the fish. */
export function showFish(fishId: number, zone: number | null): boolean {
	const data = get(fishingDataStore);
	const fish = data?.fishById.get(fishId);
	if (!data || !fish) return false;
	const zones = data.zones.zones;
	const open = zone === null ? undefined : zones[zone];
	fishingSearchStore.set(fish.en);
	fishingFishStore.set(fishId);
	fishingListExpandedStore.set(false);
	fishingOpenZoneStore.set(open?.key ?? null);
	const box = open?.bbox ?? unionBox(zones, (data.byFish.get(fishId)?.hits ?? []).map((h) => h.zone));
	// The same margins as a pick in the search and a click in the fish card.
	if (box) moveDetachedFishing(box, open ? 60 : 40);
	return true;
}
