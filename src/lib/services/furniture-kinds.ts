/**
 * Furniture "kind" classifier (docs/superpowers/specs/2026-12-13-crafting-browse-and-tabs-design.md, section 5).
 * Pure: no I/O. `scripts/build_furniture_kinds.mjs` runs it over furniture.json and writes
 * furniture-kinds.json; the app only reads that file through `parseFurnitureKindsFile`.
 *
 * Precedence for one recipe (the script applies the first two): hand override, icon-file stem,
 * whole-word name match (head noun = last matching word), otherwise "other".
 */

export const FURNITURE_KINDS = [
	"table",
	"chair",
	"sofa_bench",
	"bed",
	"storage",
	"bookshelf_shelf",
	"lighting",
	"carpet_floor",
	"wall",
	"plants",
	"tableware_kitchen",
	"outdoor_manor",
	"decoration",
	"other",
] as const;
export type FurnitureKind = (typeof FURNITURE_KINDS)[number];

/** Icon keyword (last segment of an `inhouse_*` icon file name) -> kind. Material words (paper, wood, marble, back, tied) are left out on purpose. */
const ICON_KEYWORDS: Record<string, FurnitureKind> = {
	table: "table",
	sidetable: "table",
	tabledeco: "table",
	chair: "chair",
	stool: "chair",
	sofa: "sofa_bench",
	bench: "sofa_bench",
	cushion: "sofa_bench",
	bed: "bed",
	bedding: "bed",
	closet: "storage",
	dresser: "storage",
	chest: "storage",
	cabinet: "storage",
	drawer: "storage",
	wardrobe: "storage",
	basket: "storage",
	bookcase: "bookshelf_shelf",
	shelf: "bookshelf_shelf",
	lamp: "lighting",
	light: "lighting",
	chandelier: "lighting",
	candle: "lighting",
	lantern: "lighting",
	carpet: "carpet_floor",
	rug: "carpet_floor",
	floor: "carpet_floor",
	tile: "carpet_floor",
	walldeco: "wall",
	wall: "wall",
	partition: "wall",
	curtain: "wall",
	frame: "wall",
	painting: "wall",
	mirror: "wall",
	flowerpot: "plants",
	flower: "plants",
	plant: "plants",
	cup: "tableware_kitchen",
	teapot: "tableware_kitchen",
	teaset: "tableware_kitchen",
	dish: "tableware_kitchen",
	bottle: "tableware_kitchen",
	sink: "tableware_kitchen",
	kettle: "tableware_kitchen",
	pot: "tableware_kitchen",
	fountain: "outdoor_manor",
	gazebo: "outdoor_manor",
	fence: "outdoor_manor",
	pedestal: "outdoor_manor",
	stage: "outdoor_manor",
};

/** Whole name words -> kind. Matched against single words only ("vegetable" never matches "table"). */
const NAME_WORDS: Record<string, FurnitureKind> = {
	table: "table",
	desk: "table",
	tabletop: "table",
	chair: "chair",
	stool: "chair",
	armchair: "chair",
	throne: "chair",
	sofa: "sofa_bench",
	couch: "sofa_bench",
	bench: "sofa_bench",
	cushion: "sofa_bench",
	loveseat: "sofa_bench",
	bed: "bed",
	bedding: "bed",
	hammock: "bed",
	closet: "storage",
	dresser: "storage",
	chest: "storage",
	cabinet: "storage",
	drawer: "storage",
	drawers: "storage",
	wardrobe: "storage",
	box: "storage",
	trunk: "storage",
	basket: "storage",
	bookcase: "bookshelf_shelf",
	bookshelf: "bookshelf_shelf",
	shelf: "bookshelf_shelf",
	shelves: "bookshelf_shelf",
	lamp: "lighting",
	light: "lighting",
	lights: "lighting",
	chandelier: "lighting",
	candle: "lighting",
	candles: "lighting",
	candlestick: "lighting",
	lantern: "lighting",
	carpet: "carpet_floor",
	rug: "carpet_floor",
	floor: "carpet_floor",
	tile: "carpet_floor",
	tiles: "carpet_floor",
	wall: "wall",
	partition: "wall",
	curtain: "wall",
	curtains: "wall",
	frame: "wall",
	painting: "wall",
	mirror: "wall",
	screen: "wall",
	flowerpot: "plants",
	flowers: "plants",
	flower: "plants",
	plant: "plants",
	tree: "plants",
	cup: "tableware_kitchen",
	cups: "tableware_kitchen",
	teapot: "tableware_kitchen",
	teaset: "tableware_kitchen",
	dish: "tableware_kitchen",
	dishes: "tableware_kitchen",
	bottle: "tableware_kitchen",
	bottles: "tableware_kitchen",
	sink: "tableware_kitchen",
	kettle: "tableware_kitchen",
	pitcher: "tableware_kitchen",
	vase: "tableware_kitchen",
	fountain: "outdoor_manor",
	gazebo: "outdoor_manor",
	fence: "outdoor_manor",
	pedestal: "outdoor_manor",
	stage: "outdoor_manor",
	pavilion: "outdoor_manor",
};

/** Stem of a bdocodex icon path: ".../inhouse_d_dff_table_01.webp" -> "table"; non-"inhouse_" or empty -> null. */
export function iconStemKeyword(iconPath: string | undefined): string | null {
	if (!iconPath) return null;
	const file = iconPath.split(/[\\/]/).pop() ?? "";
	const base = file.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
	if (!base.startsWith("inhouse_")) return null;
	const parts = base.split("_").filter((p) => p.length > 0);
	while (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) parts.pop();
	const stem = parts[parts.length - 1];
	return stem && stem !== "inhouse" ? stem : null;
}

/** Kind from the icon keyword (preferred) or whole-word name match; null when neither decides. */
export function classifyFurnitureKind(name: string, iconKeyword: string | null): FurnitureKind | null {
	if (iconKeyword) {
		const k = ICON_KEYWORDS[iconKeyword.toLowerCase()];
		if (k) return k;
	}
	const words = name
		.replace(/\[[^\]]*\]/g, " ")
		.toLowerCase()
		.split(/[^a-z]+/)
		.filter((w) => w.length > 0);
	// Head noun is usually the last word: "Olvian Table Lamp" is a lamp.
	for (let i = words.length - 1; i >= 0; i--) {
		const k = NAME_WORDS[words[i]];
		if (k) return k;
	}
	return null;
}

/** File shape: { version: 1, kinds: Record<recipeId, FurnitureKind> }. Throws on unknown kind ids. */
export function parseFurnitureKindsFile(json: unknown): Map<string, FurnitureKind> {
	if (!json || typeof json !== "object") throw new Error("furniture kinds: not an object");
	const kinds = (json as { kinds?: unknown }).kinds;
	if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) {
		throw new Error("furniture kinds: missing kinds object");
	}
	const valid = new Set<string>(FURNITURE_KINDS);
	const out = new Map<string, FurnitureKind>();
	for (const [id, kind] of Object.entries(kinds as Record<string, unknown>)) {
		if (typeof kind !== "string" || !valid.has(kind)) {
			throw new Error(`furniture kinds: unknown kind "${String(kind)}" for "${id}"`);
		}
		out.set(id, kind as FurnitureKind);
	}
	return out;
}
