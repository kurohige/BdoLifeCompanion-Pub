/**
 * Fishing zones on the real map (docs/FISHING_ZONES_DESIGN.md section 1).
 *
 * The files are written by `scripts/build_fishing_zones.mjs` into `map/fishing/` and read by the
 * app over `bdomap`. These types describe our own formats only, never FishyStuff's.
 *
 * Type-only module: the build script imports the services that use it, and Node strips the types.
 */

export type FishGroup = "prize" | "rare" | "hq" | "general" | "trash";
export type CatchMethod = "rod" | "harpoon";
export type ZoneKind = "water" | "land" | "void";

/** Map px: minX, minY, maxX, maxY (pixel-edge lattice, so a 1 px zone at (3, 4) is [3, 4, 4, 5]). */
export type ZoneBox = [number, number, number, number];

/** One row of a zone's loot table. */
export interface ZoneCatch {
	method: CatchMethod;
	/** Rod: 1..5 (the group's slot). Harpoon: 6. */
	slot: number;
	/** Game item id. */
	item: number;
	/** Share within (zone, method, slot), 0..100, as FishyStuff states it. */
	pct: number;
	/** FishyStuff's isFish. */
	fish: boolean;
	/** English label for a non-fish row (fish names come from fishing-fish.json); absent for a bare number. */
	label?: string;
	/** Icon stem in static/items/ for a non-fish row, when the file exists. */
	icon?: string;
}

export interface FishingZone {
	/** "#rrggbb", FishyStuff's zone colour: the stable key across rebuilds. */
	key: string;
	/** 0..zoneCount-1: the value in the index texture and the spans. Sorted by colour. */
	i: number;
	/** English, as FishyStuff writes it. */
	name: string;
	kind: ZoneKind;
	bbox: ZoneBox;
	/** Map px: a point inside the zone's largest part, far from its edges (for the small-zone ring). */
	label: [number, number];
	/** Map px squared. */
	area: number;
	/** Rod group shares, slots 1..5; empty = no rates for this zone. */
	groups: { slot: number; group: FishGroup; pct: number }[];
	catches: ZoneCatch[];
	/** Fish item ids the community has seen here, beyond the loot rows (no rate). */
	seen: number[];
}

export interface FishingZonesFile {
	schema: "bdolc.fishing-zones";
	version: 1;
	/** Map px box of everything that is not void: the Fishing tab's "home" view. */
	extent: ZoneBox;
	zones: FishingZone[];
}

export type FishMethod = "rod" | "harpoon" | "hotspot";

export interface FishingFish {
	id: number;
	en: string;
	/** FishyStuff's Spanish name, when the cache has it. */
	es?: string;
	grade: FishGroup;
	methods: FishMethod[];
	/** File stem under static/items/ (`Snakehead`), or "" when the app has no icon for it. */
	icon: string;
}

export interface FishingFishFile {
	schema: "bdolc.fishing-fish";
	version: 1;
	fish: FishingFish[];
}

/** What the app builds at load: one entry per (fish, zone). */
export interface FishZoneHit {
	/** FishingZone.i */
	zone: number;
	/** `perCast` = groupPct x pct / 100: the chance per cast, in percent. */
	rod: { slot: number; group: FishGroup; groupPct: number; pct: number; perCast: number }[];
	/** Share among harpoon catches. */
	harpoon: number | null;
	/** Community sighting, no row in the loot table. */
	seenOnly: boolean;
}

/** One fish's zones, from `invertFishZones`. */
export interface FishZones {
	/** Water zones only, in zone index order. The only ones that are ever highlighted. */
	hits: FishZoneHit[];
	/** Land ("Terrain Default") zones whose fallback table lists the fish, in zone index order. */
	unmarked: number[];
}

// ---- the manifest's fishing block ----

export interface FishingFileRef {
	/** Path under `map/`, always `fishing/<name>`. */
	file: string;
	/** Size as stored. */
	bytes: number;
	/** Lower-case hex SHA-256 of the file as stored. */
	sha256: string;
}

export interface FishingBinaryRef extends FishingFileRef {
	/** Length after inflating (the files are zlib-deflated on disk). */
	inflated: number;
}

export interface FishingIndexRef extends FishingBinaryRef {
	width: number;
	height: number;
	pxPerTexel: number;
}

export interface FishingBlock {
	schema: "bdolc.fishing";
	version: 1;
	/** Goes in the fishing files' query string; independent of the manifest's own revision. */
	revision: string;
	source: { facts: string; mask: string; maskSha256: string };
	zoneCount: number;
	files: {
		zones: FishingFileRef;
		fish: FishingFileRef;
		polygons: FishingBinaryRef;
		spans: FishingBinaryRef;
		index: FishingIndexRef;
	};
	attribution: string[];
}

// ---- the binary files, as read ----

/** `zone-spans.bin`: exclusive span ends per row, row 0 north; the exact click lookup. */
export interface ZoneSpans {
	width: number;
	height: number;
	/** Row y's spans are `rowStart[y]` .. `rowStart[y + 1] - 1`. Length height + 1. */
	rowStart: Uint32Array;
	/** Exclusive end x of each span. */
	end: Uint16Array;
	/** FishingZone.i of each span. */
	zone: Uint8Array;
}

/** `zone-index.bin`: one zone index per texel, row 0 north. */
export interface ZoneIndex {
	width: number;
	height: number;
	/** Texel (i, j) is the zone at map px (pxPerTexel * i + pxPerTexel / 2, pxPerTexel * j + pxPerTexel / 2). */
	pxPerTexel: number;
	data: Uint8Array;
}

/**
 * One ring: x, y pairs on the pixel-edge lattice, closed implicitly (the first point is not
 * repeated). Outer rings have a positive signed area in map px (clockwise on screen, y down),
 * holes a negative one.
 */
export type ZoneRing = Uint16Array;
/** Outer ring first, then its holes. */
export type ZonePolygon = ZoneRing[];
/** Every part of one zone; empty for land and void zones (never drawn). */
export type ZoneShape = ZonePolygon[];
