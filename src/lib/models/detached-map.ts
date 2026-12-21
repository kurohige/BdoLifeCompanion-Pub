import type { MapCommand, MapMarker, SavedView } from "./world-map";
import type { ThemePreference } from "../services/theme";

/** Separate from scene revisions so appearance changes never invalidate camera replies. */
export interface MapAppearance {
	preference: ThemePreference;
	sequence: number;
}

export type Camera = SavedView | { kind: "sketch"; x: number; y: number; zoom: number };
export type MapMode = "2d" | "3d";
export type RouteMode = "trade" | "plan";

export interface FishingMapMove { sequence: number; rect: import("./fishing").ZoneBox; padPx: number }

export type Scene =
	| {
			kind: "routes";
			markers: MapMarker[];
			route: string[];
			command: MapCommand | null;
			draft: readonly string[];
			routeMode: RouteMode;
	  }
	| { kind: "fishing"; fishId: number | null; zoneKey: string | null; hoverZone: number | null; move?: FishingMapMove | null };

export interface Snapshot {
	session: string;
	revision: number;
	mode: MapMode;
	scene: Scene;
	camera: Camera | null;
}

export type OrderedMapAction =
	| { type: "island"; id: string | null; intent: RouteMode; sequence: number }
	| { type: "zone"; key: string | null; sequence: number }
	| { type: "route-mode"; mode: RouteMode; sequence: number }
	| { type: "route-undo"; sequence: number }
	| { type: "route-clear"; confirmed: boolean; sequence: number };

export type MapAction =
	| { type: "ready" | "dock" | "failed" }
	| { type: "camera"; camera: Camera; sequence: number; revision: number }
	| { type: "command-handled" | "fishing-move-handled"; sequence: number }
	| { type: "terrain-failed" }
	| { type: "mode"; mode: MapMode; revision: number }
	| OrderedMapAction;

export interface MapReply {
	session: string;
	action: MapAction;
}
