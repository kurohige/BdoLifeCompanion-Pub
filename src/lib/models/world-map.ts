/**
 * Types for the real game map (docs/BARTER_REAL_MAP_DESIGN.md).
 *
 * The map data (manifest, island positions, tiles) lives in a `map/` folder beside the
 * exe and is read at runtime. Nothing in this file or in the code that uses it holds a
 * real coordinate or transform number: they all come from the manifest.
 */

import type { BarterTier, IslandNode, IslandRegion } from "./bartering.js";

/** How a world position becomes a pixel on the canonical map image (design: "The map transform"). */
export interface WorldTransform {
	/** Sector bounds of the image: left and right on the x axis, bottom and top on the z axis. */
	left: number;
	right: number;
	bottom: number;
	top: number;
	/** World units in one sector. */
	worldPerSector: number;
	/** Map pixels in one sector. */
	pxPerSector: number;
	imageWidth: number;
	imageHeight: number;
}

/** One zoom level of a tile set. A tile's map area doubles per level while its image size differs. */
export interface MapLevel {
	id: string;
	/** Map pixels one tile covers. */
	mapPxPerTile: number;
	/** Pixels in the tile image. */
	imagePx: number;
	cols: number;
	rows: number;
}

/** World-space box (x and z) a regional source is clipped to. */
export interface MapBounds {
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
}

export interface MapSource {
	id: string;
	transform: WorldTransform;
	/** `null` = the whole world. */
	bounds: MapBounds | null;
	/** Whether heights exist for this region (3D phase). `false` = 2D only. */
	terrain: boolean;
	levels: MapLevel[];
}

/** The optional `terrain` block of the manifest: where `heights.v2.bin` is and how to read it. */
export interface MapTerrainInfo {
	/** Path under `map/`, always `terrain/heights.v2.bin`. */
	file: string;
	/** Samples per row and rows. */
	width: number;
	height: number;
	/** Map pixel of sample (0, 0). */
	originPx: [number, number];
	/** Map pixels between two samples. */
	pxPerSample: number;
	/** Sample position shift in map pixels, added to a point before it is looked up. */
	phasePx: [number, number];
	/** World heights of u16 0 and 65535. */
	hMin: number;
	hMax: number;
	/** World height of the sea surface (inferred, not stated by the source). */
	seaLevel: number;
	/** u16 values the source uses as filler (deep ocean floor, no terrain). */
	fill: [number, number];
	bytes: number;
	/** Lower-case hex SHA-256 of the file. */
	sha256: string;
}

export interface MapManifest {
	schema: "bdolc.map";
	version: 1;
	/** Changes on every run of the ingest script; goes in tile URLs to defeat the cache. */
	revision: string;
	attribution: string[];
	/** The first source is the primary one. */
	sources: MapSource[];
	/** Heights for the 3D view; absent = 2D only. */
	terrain?: MapTerrainInfo;
	/**
	 * The optional `fishing` block, passed through UNVALIDATED: the fishing loader checks it
	 * (`parseFishingBlock`), so a bad block can never turn the barter map off.
	 */
	fishing?: unknown;
}

export interface BarterPosition {
	/** World x. */
	x: number;
	/** World height, when the source has it. */
	y?: number;
	/** World z. */
	z: number;
	/** Which data source it came from. */
	src: string;
}

export interface BarterPositions {
	schema: "bdolc.barter-positions";
	version: 1;
	generatedAt: string;
	/** Island id to position. */
	islands: Record<string, BarterPosition>;
}

/** An island node placed in the active space (sketch units or map pixels). */
export interface PlacedIsland extends IslandNode {
	custom?: true;
	/** Data source of a world position; absent on the sketch map. */
	src?: string;
}

export type MapSpace = "sketch" | "world";

/** Map data that passed every load check. */
export interface LoadedMap {
	manifest: MapManifest;
	positions: BarterPositions;
}

// ------------------------------------------------------------------ the map seam

/**
 * A camera position, remembered across navigation. 2D: the centre in map px and the zoom.
 * 3D: the camera, plus `userTilt`, the last tilt the user dragged to (radians), which box fits
 * start from; absent in a view saved before it existed (the engine then keeps its own).
 */
export type SavedView =
	| { kind: "2d"; x: number; y: number; zoom: number }
	| {
			kind: "3d";
			target: [number, number, number];
			distance: number;
			polar: number;
			azimuth: number;
			userTilt?: number;
	  };

/** A move of the map asked by the island search. `seq` makes every request new. */
export type MapCommand =
	| { seq: number; kind: "all" }
	| { seq: number; kind: "region"; ids: string[] }
	| { seq: number; kind: "island"; id: string; x: number; y: number; shiftPx: number };

/** One island as a map view draws it; x/y are in the view's own units (sketch canvas or map px). */
export interface MapMarker {
	id: string;
	name: string;
	tier: BarterTier;
	region: IslandRegion;
	x: number;
	y: number;
	count: number;
	isLast: boolean;
	isOpen: boolean;
	isCustom: boolean;
	planVisits?: readonly number[];
}

/** The props every map view (sketch today, real map later) takes. */
export interface MapViewProps {
	markers: MapMarker[];
	/** Visit order, as `visitOrder` in RoutesView. */
	route: string[];
	planned?: readonly string[];
	command: MapCommand | null;
	onCommandHandled?: (sequence: number) => void;
	onSelect: (id: string) => void;
	onPaneClick: () => void;
}

/** What the real-map view takes on top of the shared props: the tile set and where its tiles are. */
export interface RealMapViewProps extends MapViewProps {
	onFail?: (reason: unknown) => void;
	onCamera?: (view: SavedView) => void;
	manifest: MapManifest;
	/** URL of one tile image; the app passes `convertFileSrc("tiles/<level>/<x>_<y>.webp", "bdomap")`. */
	tileUrl: (levelId: string, x: number, y: number) => string;
	/** Called once with the Leaflet engine; for the dev harness and checks, the app does not use it. */
	onReady?: (engine: import("$lib/components/real-map-engine.svelte").RealMapEngine) => void;
	/**
	 * Map px box (minX, minY, maxX, maxY) the view fits when there are no markers: the Fishing tab.
	 * Routes never sets it, so nothing changes there.
	 */
	home?: [number, number, number, number];
	/** A camera to restore on mount; the first fit is skipped. */
	startView?: SavedView | null;
	/** A click that did not drag, in map px (`onPaneClick` still fires as before). */
	onMapClick?: (pt: { x: number; y: number }) => void;
	/** The pointer over the map, in map px; `null` when it leaves. */
	onMapHover?: (pt: { x: number; y: number } | null) => void;
}

/** What the 3D view takes on top of the shared props: the tile set, the heights file and its outcome. */
export interface RealMap3DViewProps extends MapViewProps {
	onCamera?: (view: SavedView) => void;
	manifest: MapManifest;
	tileUrl: (levelId: string, x: number, y: number) => string;
	/** URL of a file under `map/` (the `bdomap` helper); used for `heights.v2.bin`. */
	fileUrl: (path: string, revision: string) => string;
	/** The first frame is on screen: the 2D map underneath may be hidden. */
	onReady?: (engine: import("$lib/components/real-map-3d-engine.svelte").Map3DEngine) => void;
	/** The view cannot run (no WebGL2, a lost context, a bad heights file): show 2D again. */
	onFail: (reason: string) => void;
	/** As on `RealMapViewProps` (the Fishing tab); Routes sets none of these. */
	home?: [number, number, number, number];
	/** A 3D camera to restore on mount; the first fit is skipped. */
	startView?: SavedView | null;
	/** A click that did not drag, at the terrain point under it, in map px. */
	onMapClick?: (pt: { x: number; y: number }) => void;
	/** The terrain point under the pointer, in map px, at most once a frame; `null` when it leaves. */
	onMapHover?: (pt: { x: number; y: number } | null) => void;
}

export interface ResolvedIslands {
	space: MapSpace;
	nodes: PlacedIsland[];
	/** Islands with no true position: listed in the search, not drawn. Empty on the sketch map. */
	unplaced: IslandNode[];
	/** Smallest span (in this space's units) a view may fit to. */
	minSpan: number;
}
