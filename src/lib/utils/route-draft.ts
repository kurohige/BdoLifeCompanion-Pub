import type { MapMarker } from "../models/world-map";

export type RouteDraft = readonly string[];

/** Reconcile the draft with current map nodes, including deleted custom islands. */
export function reconcileStops(draft: RouteDraft, validIds: ReadonlySet<string>): RouteDraft {
	const stops: string[] = [];
	for (const id of draft) {
		if (validIds.has(id) && stops.at(-1) !== id) stops.push(id);
	}
	return stops;
}

export function appendStop(draft: RouteDraft, id: string, validIds: ReadonlySet<string>): RouteDraft {
	const stops = reconcileStops(draft, validIds);
	return validIds.has(id) && stops.at(-1) !== id ? [...stops, id] : stops;
}

export function undoStop(draft: RouteDraft, validIds: ReadonlySet<string>): RouteDraft {
	return reconcileStops(draft, validIds).slice(0, -1);
}

export function clearStops(draft: RouteDraft, confirmed: boolean): RouteDraft {
	return confirmed ? [] : draft;
}

/** Each island gets all its one-based visit numbers, in order. */
export function visitNumbers(draft: RouteDraft): Map<string, number[]> {
	const visits = new Map<string, number[]>();
	draft.forEach((id, index) => {
		const existing = visits.get(id);
		if (existing) existing.push(index + 1);
		else visits.set(id, [index + 1]);
	});
	return visits;
}
export function plannedMapMarkers(markers: MapMarker[], draft: RouteDraft) {
	if (!draft.length) return markers;
	const visits = visitNumbers(draft);
	return markers.map((marker) => ({ ...marker, planVisits: visits.get(marker.id) }));
}

export function routeLegs(stops: readonly string[], layer: "recorded" | "planned") {
	return stops.slice(1).map((target, index) => ({ id: layer + "-" + index, source: stops[index], target }));
}
