import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { RouteSession } from "$lib/models/bartering";

vi.mock("$lib/stores/bartering-routes", async () => {
	const { writable } = await import("svelte/store");
	return {
		currentRouteStore: writable(null),
		routeOpenNodeStore: writable(null),
		islandsDataStore: writable({
			version: 1,
			nodes: ["ajir", "iliya"].map((id, x) => ({
				id, name: id, x, y: 1, tier: 1, region: "inner", parleyCostKey: "regular",
			})),
		}),
		barterMapLayoutStore: writable({ positionOverrides: {}, customNodes: [] }),
	};
});
vi.mock("$lib/stores/barter-map", async () => {
	const { writable } = await import("svelte/store");
	return { mapDataStore: writable(null), terrain3dFailedStore: writable(false) };
});
vi.mock("$lib/stores/fishing", async () => {
	const { writable } = await import("svelte/store");
	return { fishingDataStore: writable(null) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("$lib/paraglide/messages", () => ({ m: {} }));
vi.mock("./detached-map-window", () => ({
	createDetachedMapWindow: () => ({ sync: vi.fn() }),
}));

import { currentRouteStore, routeOpenNodeStore } from "$lib/stores/bartering-routes";
import {
	plannedRoute, routesClickMode, selectRoutesIsland, setRoutesClickMode, clearPlannedStops,
	undoPlannedStop, syncDetachedMapStores,
} from "./detached-map-main";

describe("planning on the Routes map", () => {
	it("retains a draft across remounts without editing trades or starting a session", () => {
		const ledger: RouteSession = {
			id: "existing", startedAt: 50, pausedAt: 80, pausedMs: 2, parleyMax: 1000000,
			parleyRefilled: 100, barterLevelAtStart: "Beginner 1", hasValuePackAtStart: false,
			trades: [{ id: "one", ts: 60, nodeId: "iliya", receiveName: "Goods", receiveTier: 2, qty: 3, silverPerUnit: 50 }],
		};
		currentRouteStore.set(structuredClone(ledger));
		let stop = syncDetachedMapStores();
		try {
			expect(get(routesClickMode)).toBe("trade");
			setRoutesClickMode("plan");
			for (const id of ["ajir", "iliya", "iliya", "ajir"]) selectRoutesIsland(id, get(routesClickMode));
			expect(get(routeOpenNodeStore)).toBeNull();
			stop();
			stop = syncDetachedMapStores();
			expect(get(plannedRoute)).toEqual(["ajir", "iliya", "ajir"]);
			setRoutesClickMode("trade");
			selectRoutesIsland("iliya", get(routesClickMode));
			expect(get(routeOpenNodeStore)).toBe("iliya");
			undoPlannedStop();
			clearPlannedStops(false);
			expect(get(plannedRoute)).toEqual(["ajir", "iliya"]);
			clearPlannedStops(true);
			expect(get(plannedRoute)).toEqual([]);
			expect(get(currentRouteStore)).toEqual(ledger);
			currentRouteStore.set(null);
			selectRoutesIsland("ajir", "plan");
			expect(get(currentRouteStore)).toBeNull();
		} finally {
			stop();
			clearPlannedStops(true);
			setRoutesClickMode("trade");
			routeOpenNodeStore.set(null);
			currentRouteStore.set(null);
		}
	});
});
