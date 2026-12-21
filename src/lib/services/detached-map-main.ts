import { get, writable } from "svelte/store";
import { activeTabStore } from "$lib/stores/view-mode";
import { barterMapLayoutStore, currentRouteStore, islandsDataStore, routeOpenNodeStore } from "$lib/stores/bartering-routes";
import { barterMapViewStore, barterSubTabStore, fishingFishStore, fishingMapViewStore, fishingOpenZoneStore, fishingViewStore } from "$lib/stores/ui-state";
import { fishingDataStore } from "$lib/stores/fishing";
import { failTerrain3d, mapDataStore, terrain3dFailedStore } from "$lib/stores/barter-map";
import { showToast } from "$lib/stores/toast";
import { lastRoutesMapCommand, routesMapCommand, acknowledgeRoutesMapCommand } from "$lib/stores/routes-map-command";
import type { FishingMapMove, RouteMode, Scene } from "$lib/models/detached-map";
import { resolveIslandPositions } from "./world-map";
import { routesMapData } from "./routes-map-data";
import { createDetachedMapWindow } from "./detached-map-window";
import { appendStop, clearStops, reconcileStops, undoStop, type RouteDraft } from "$lib/utils/route-draft";
import { getCurrentLocale } from "$lib/i18n/locale.svelte";
import { m } from "$lib/paraglide/messages";

const fishingMove = writable<FishingMapMove | null>(null);
export const pendingFishingMapMove = { subscribe: fishingMove.subscribe };
export function finishFishingMapMove(sequence: number) {
	if (get(fishingMove)?.sequence === sequence) fishingMove.set(null);
}
let fishingSequence = 0;
export function moveDetachedFishing(rect: FishingMapMove["rect"], padPx: number) {
	fishingMove.set({ sequence: ++fishingSequence, rect, padPx });
}

const draft = writable<RouteDraft>([]);
const routeMode = writable<RouteMode>("trade");
export const plannedRoute = { subscribe: draft.subscribe };
export const routesClickMode = { subscribe: routeMode.subscribe };

function routesScene(): Extract<Scene, { kind: "routes" }> {
	const { nodes } = resolveIslandPositions(get(islandsDataStore), get(barterMapLayoutStore), get(mapDataStore));
	const { markers, route } = routesMapData(nodes, get(currentRouteStore), get(routeOpenNodeStore));
	return { kind: "routes", markers, route, command: get(routesMapCommand), draft: get(draft), routeMode: get(routeMode) };
}

function zoneKeys() {
	return new Set(get(fishingDataStore)?.zones.zones.map((zone) => zone.key));
}

function routeIds() {
	return new Set(routesScene().markers.map((marker) => marker.id));
}

export function setRoutesClickMode(mode: RouteMode) {
	routeMode.set(mode);
}

export function undoPlannedStop() {
	draft.update((stops) => undoStop(stops, routeIds()));
}

export function clearPlannedStops(confirmed: boolean) {
	draft.update((stops) => clearStops(stops, confirmed));
}

export function selectRoutesIsland(id: string | null, intent: RouteMode) {
	if (intent === "plan") {
		if (id !== null) draft.update((stops) => appendStop(stops, id, routeIds()));
		return;
	}
	routeOpenNodeStore.set(id);
}

export const detachedMap = createDetachedMapWindow({
	scene(kind) {
		if (kind === "routes") return routesScene();
		return { kind, fishId: get(fishingFishStore), zoneKey: get(fishingOpenZoneStore), hoverZone: null, move: get(fishingMove) };
	},
	can3d: () => !!get(mapDataStore)?.manifest.terrain && !get(terrain3dFailedStore),
	zoneKeys,
	selection(action) {
		switch (action.type) {
			case "island":
				selectRoutesIsland(action.id, action.intent);
				if (action.intent === "trade" && action.id !== null) {
					barterSubTabStore.set("routes");
					activeTabStore.set("bartering");
				}
				break;
			case "zone":
				fishingOpenZoneStore.set(action.key);
				if (action.key !== null) activeTabStore.set("fishing");
				break;
			case "route-mode": setRoutesClickMode(action.mode); break;
			case "route-undo": undoPlannedStop(); break;
			case "route-clear": clearPlannedStops(action.confirmed); break;
		}
	},
	mode(kind, mode) {
		(kind === "routes" ? barterMapViewStore : fishingMapViewStore).set(mode);
	},
	camera(kind, camera) {
		if (kind === "fishing" && camera.kind !== "sketch")
			fishingViewStore.update((views) => ({ ...views, [camera.kind]: camera }));
	},
	consumedCommand: lastRoutesMapCommand,
	commandHandled: acknowledgeRoutesMapCommand,
	fishingMoveHandled: finishFishingMapMove,
	terrainFailed: () => failTerrain3d("Detached map terrain could not be rendered"),
	locale: getCurrentLocale,
	error: () => showToast(m.detached_map_failed(), "error", 6000),
	title: () => m.detached_map_title(),
});

/** Installed once by the main route, above both conditionally mounted tabs. */
export function syncDetachedMapStores() {
	const syncRoutes = () => detachedMap.sync("routes");
	const syncFishing = () => detachedMap.sync("fishing");
	const reconcile = () => {
		const previous = get(draft);
		if (previous.length) {
			const next = reconcileStops(previous, routeIds());
			if (next.length !== previous.length) return draft.set(next);
		}
		syncRoutes();
	};
	const unlisten = [
		islandsDataStore.subscribe(reconcile), barterMapLayoutStore.subscribe(reconcile), mapDataStore.subscribe(reconcile),
		currentRouteStore.subscribe(syncRoutes), routeOpenNodeStore.subscribe(syncRoutes), routesMapCommand.subscribe(syncRoutes),
		draft.subscribe(syncRoutes), routeMode.subscribe(syncRoutes),
		fishingFishStore.subscribe(syncFishing), fishingOpenZoneStore.subscribe(syncFishing), fishingDataStore.subscribe(syncFishing), fishingMove.subscribe(syncFishing),
	];
	return () => unlisten.forEach((stop) => stop());
}
