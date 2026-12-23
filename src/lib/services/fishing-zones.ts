/**
 * Fishing zones: the readers of our three binary files, the parsers of the two JSON files and of
 * the manifest's fishing block, and the pure functions the Fishing tab derives its state from
 * (docs/FISHING_ZONES_DESIGN.md sections 1, 3 and 4).
 *
 * Everything is matched on the game item id, never on a label: two different items are both
 * called "Yellow Corvina" (a Prize fish and a Trash item).
 *
 * Imported by `scripts/build_fishing_zones.mjs` (Node strips the types), so this file must not
 * import anything at run time (no `$lib` alias, no other module).
 */

import type {
	CatchMethod,
	FishGroup,
	FishingBinaryRef,
	FishingBlock,
	FishingFileRef,
	FishingFish,
	FishingFishFile,
	FishingIndexRef,
	FishingZone,
	FishingZonesFile,
	FishMethod,
	FishZoneHit,
	FishZones,
	ZoneBox,
	ZoneCatch,
	ZoneIndex,
	ZoneKind,
	ZonePolygon,
	ZoneRing,
	ZoneShape,
	ZoneSpans,
} from "$lib/models/fishing";

// ---- zone classes and groups ----

/** The rod groups by slot. Slot 6 is the harpoon, which has no group share. */
export const GROUP_OF_SLOT: Readonly<Record<number, FishGroup>> = {
	1: "prize",
	2: "rare",
	3: "hq",
	4: "general",
	5: "trash",
};
export const HARPOON_SLOT = 6;

const VOID_NAME = "Out-Of-Bounds";
const LAND_SUFFIX = " - Terrain Default";

/**
 * The class of a zone, by its exact name: `Out-Of-Bounds` is outside the world, a name ending in
 * " - Terrain Default" is land, everything else is water. A name that merely holds "Default"
 * ("Other Regions - Coast: Surfperch Default", "Biraghi Den - Default") is water.
 */
export function classifyZone(name: string): ZoneKind {
	if (name === VOID_NAME) return "void";
	if (name.endsWith(LAND_SUFFIX)) return "land";
	return "water";
}

/** "Balenos - Terrain Default" -> "Balenos"; `null` for any other name. */
export function landRegion(name: string): string | null {
	return name.endsWith(LAND_SUFFIX) ? name.slice(0, -LAND_SUFFIX.length) : null;
}

/** Only water zones are ever highlighted or opened. */
export function isHighlightable(zone: Pick<FishingZone, "kind"> | undefined): boolean {
	return zone?.kind === "water";
}

// ---- small validators ----

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}
function isInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}
function isBox(v: unknown): v is ZoneBox {
	return Array.isArray(v) && v.length === 4 && v.every(isNum) && v[0] <= v[2] && v[1] <= v[3];
}
const SHA256 = /^[0-9a-f]{64}$/;
const ZONE_KEY = /^#[0-9a-f]{6}$/;
const GRADES: readonly FishGroup[] = ["prize", "rare", "hq", "general", "trash"];
const FISH_METHODS: readonly FishMethod[] = ["rod", "harpoon", "hotspot"];
const KINDS: readonly ZoneKind[] = ["water", "land", "void"];

/** The five files of the fishing folder, by their key in the manifest block. */
export const FISHING_FILES = {
	zones: "fishing/fishing-zones.json",
	fish: "fishing/fishing-fish.json",
	polygons: "fishing/zone-polygons.bin",
	spans: "fishing/zone-spans.bin",
	index: "fishing/zone-index.bin",
} as const;

function parseFileRef(raw: unknown, file: string): FishingFileRef | null {
	if (!isRecord(raw) || raw.file !== file) return null;
	if (!isInt(raw.bytes, 1) || typeof raw.sha256 !== "string" || !SHA256.test(raw.sha256)) return null;
	return { file, bytes: raw.bytes, sha256: raw.sha256 };
}

function parseBinaryRef(raw: unknown, file: string): FishingBinaryRef | null {
	const ref = parseFileRef(raw, file);
	if (!ref || !isRecord(raw) || !isInt(raw.inflated, 1)) return null;
	return { ...ref, inflated: raw.inflated };
}

/**
 * The manifest's optional `fishing` block (schema `bdolc.fishing` version 1). `null` when absent or
 * malformed; the barter map never depends on it. Every file path must be the expected one.
 */
export function parseFishingBlock(raw: unknown): FishingBlock | null {
	if (!isRecord(raw)) return null;
	if (raw.schema !== "bdolc.fishing" || raw.version !== 1) return null;
	if (typeof raw.revision !== "string" || raw.revision === "") return null;
	const s = raw.source;
	if (!isRecord(s) || typeof s.facts !== "string" || typeof s.mask !== "string" || typeof s.maskSha256 !== "string") {
		return null;
	}
	if (!isInt(raw.zoneCount, 1, 256)) return null;
	if (!Array.isArray(raw.attribution) || !raw.attribution.every((a) => typeof a === "string")) return null;
	const f = raw.files;
	if (!isRecord(f)) return null;
	const zones = parseFileRef(f.zones, FISHING_FILES.zones);
	const fish = parseFileRef(f.fish, FISHING_FILES.fish);
	const polygons = parseBinaryRef(f.polygons, FISHING_FILES.polygons);
	const spans = parseBinaryRef(f.spans, FISHING_FILES.spans);
	const indexBase = parseBinaryRef(f.index, FISHING_FILES.index);
	if (!zones || !fish || !polygons || !spans || !indexBase || !isRecord(f.index)) return null;
	const { width, height, pxPerTexel } = f.index;
	if (!isInt(width, 1, 65535) || !isInt(height, 1, 65535) || !isInt(pxPerTexel, 1, 255)) return null;
	const index: FishingIndexRef = { ...indexBase, width, height, pxPerTexel };
	return {
		schema: "bdolc.fishing",
		version: 1,
		revision: raw.revision,
		source: { facts: s.facts, mask: s.mask, maskSha256: s.maskSha256 },
		zoneCount: raw.zoneCount,
		files: { zones, fish, polygons, spans, index },
		attribution: [...raw.attribution] as string[],
	};
}

function parseCatch(raw: unknown): ZoneCatch | null {
	if (!isRecord(raw)) return null;
	const method = raw.method;
	if (method !== "rod" && method !== "harpoon") return null;
	if (method === "rod" ? !isInt(raw.slot, 1, 5) : raw.slot !== HARPOON_SLOT) return null;
	if (!isInt(raw.item, 1) || !isNum(raw.pct) || raw.pct < 0 || raw.pct > 100) return null;
	if (typeof raw.fish !== "boolean") return null;
	if (raw.label !== undefined && typeof raw.label !== "string") return null;
	const c: ZoneCatch = { method: method as CatchMethod, slot: raw.slot as number, item: raw.item, pct: raw.pct, fish: raw.fish };
	if (typeof raw.label === "string") c.label = raw.label;
	if (raw.icon !== undefined && typeof raw.icon !== "string") return null;
	if (typeof raw.icon === "string" && raw.icon !== "") c.icon = raw.icon;
	return c;
}

function parseZone(raw: unknown, i: number): FishingZone | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.key !== "string" || !ZONE_KEY.test(raw.key) || raw.i !== i) return null;
	if (typeof raw.name !== "string" || raw.name === "") return null;
	if (!KINDS.includes(raw.kind as ZoneKind)) return null;
	if (!isBox(raw.bbox)) return null;
	if (!Array.isArray(raw.label) || raw.label.length !== 2 || !raw.label.every(isNum)) return null;
	if (!isNum(raw.area) || raw.area < 0) return null;
	if (!Array.isArray(raw.groups) || !Array.isArray(raw.catches) || !Array.isArray(raw.seen)) return null;
	const groups: FishingZone["groups"] = [];
	const slots = new Set<number>();
	for (const g of raw.groups) {
		if (!isRecord(g) || !isInt(g.slot, 1, 5) || g.group !== GROUP_OF_SLOT[g.slot] || slots.has(g.slot)) return null;
		if (!isNum(g.pct) || g.pct < 0 || g.pct > 100) return null;
		slots.add(g.slot);
		groups.push({ slot: g.slot, group: GROUP_OF_SLOT[g.slot], pct: g.pct });
	}
	const catches: ZoneCatch[] = [];
	for (const c of raw.catches) {
		const parsed = parseCatch(c);
		if (!parsed) return null;
		catches.push(parsed);
	}
	if (!raw.seen.every((id) => isInt(id, 1))) return null;
	return {
		key: raw.key,
		i,
		name: raw.name,
		kind: raw.kind as ZoneKind,
		bbox: [...raw.bbox] as ZoneBox,
		label: [raw.label[0], raw.label[1]],
		area: raw.area,
		groups,
		catches,
		seen: [...(raw.seen as number[])],
	};
}

/** `fishing-zones.json`. A bad entry rejects the whole file; `i` must equal the position, keys are unique. */
export function parseZonesFile(raw: unknown): FishingZonesFile | null {
	if (!isRecord(raw)) return null;
	if (raw.schema !== "bdolc.fishing-zones" || raw.version !== 1) return null;
	if (!isBox(raw.extent) || !Array.isArray(raw.zones) || raw.zones.length > 256) return null;
	const zones: FishingZone[] = [];
	const keys = new Set<string>();
	for (let i = 0; i < raw.zones.length; i++) {
		const z = parseZone(raw.zones[i], i);
		if (!z || keys.has(z.key)) return null;
		keys.add(z.key);
		zones.push(z);
	}
	return { schema: "bdolc.fishing-zones", version: 1, extent: [...raw.extent] as ZoneBox, zones };
}

/** `fishing-fish.json`. A bad entry rejects the whole file; ids are unique. */
export function parseFishFile(raw: unknown): FishingFishFile | null {
	if (!isRecord(raw)) return null;
	if (raw.schema !== "bdolc.fishing-fish" || raw.version !== 1 || !Array.isArray(raw.fish)) return null;
	const fish: FishingFish[] = [];
	const ids = new Set<number>();
	for (const f of raw.fish) {
		if (!isRecord(f) || !isInt(f.id, 1) || ids.has(f.id)) return null;
		if (typeof f.en !== "string" || f.en === "") return null;
		if (f.es !== undefined && typeof f.es !== "string") return null;
		if (!GRADES.includes(f.grade as FishGroup)) return null;
		if (!Array.isArray(f.methods) || !f.methods.every((m) => FISH_METHODS.includes(m as FishMethod))) return null;
		if (typeof f.icon !== "string") return null;
		ids.add(f.id);
		const entry: FishingFish = {
			id: f.id,
			en: f.en,
			grade: f.grade as FishGroup,
			methods: [...(f.methods as FishMethod[])],
			icon: f.icon,
		};
		if (typeof f.es === "string" && f.es !== "") entry.es = f.es;
		fish.push(entry);
	}
	return { schema: "bdolc.fishing-fish", version: 1, fish };
}

// ---- the binary readers (inflated bytes in; integers little endian) ----

export const SPANS_MAGIC = "BLFZSP01";
export const INDEX_MAGIC = "BLFZIX01";
export const POLYGONS_MAGIC = "BLFZPG01";

function asBytes(bytes: ArrayBuffer | Uint8Array): Uint8Array {
	return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function hasMagic(u8: Uint8Array, magic: string): boolean {
	if (u8.length < magic.length) return false;
	for (let k = 0; k < magic.length; k++) if (u8[k] !== magic.charCodeAt(k)) return false;
	return true;
}

/**
 * `zone-spans.bin`: "BLFZSP01" u16 w  u16 h  u32 n  u32 rowStart[h + 1]  u16 end[n]  u8 zone[n].
 * `null` unless the length is exact, rowStart runs from 0 to n without falling, and every row has
 * at least one span, ends rising strictly and the last one equal to w.
 */
export function readSpans(bytes: ArrayBuffer | Uint8Array): ZoneSpans | null {
	const u8 = asBytes(bytes);
	if (u8.length < 16 || !hasMagic(u8, SPANS_MAGIC)) return null;
	const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
	const width = dv.getUint16(8, true);
	const height = dv.getUint16(10, true);
	const n = dv.getUint32(12, true);
	if (width === 0 || height === 0) return null;
	const rowAt = 16;
	const endAt = rowAt + 4 * (height + 1);
	const zoneOff = endAt + 2 * n;
	if (u8.length !== zoneOff + n) return null;
	const rowStart = new Uint32Array(height + 1);
	for (let y = 0; y <= height; y++) rowStart[y] = dv.getUint32(rowAt + 4 * y, true);
	if (rowStart[0] !== 0 || rowStart[height] !== n) return null;
	const end = new Uint16Array(n);
	for (let k = 0; k < n; k++) end[k] = dv.getUint16(endAt + 2 * k, true);
	for (let y = 0; y < height; y++) {
		const a = rowStart[y];
		const b = rowStart[y + 1];
		if (b <= a) return null;
		let prev = 0;
		for (let k = a; k < b; k++) {
			if (end[k] <= prev) return null;
			prev = end[k];
		}
		if (prev !== width) return null;
	}
	const zone = u8.slice(zoneOff, zoneOff + n);
	return { width, height, rowStart, end, zone };
}

/** `zone-index.bin`: "BLFZIX01" u16 w  u16 h  u8 pxPerTexel  u8[3] 0  u8 index[w * h]. */
export function readIndex(bytes: ArrayBuffer | Uint8Array): ZoneIndex | null {
	const u8 = asBytes(bytes);
	if (u8.length < 16 || !hasMagic(u8, INDEX_MAGIC)) return null;
	const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
	const width = dv.getUint16(8, true);
	const height = dv.getUint16(10, true);
	const pxPerTexel = u8[12];
	if (width === 0 || height === 0 || pxPerTexel === 0) return null;
	if (u8[13] !== 0 || u8[14] !== 0 || u8[15] !== 0) return null;
	if (u8.length !== 16 + width * height) return null;
	return { width, height, pxPerTexel, data: u8.subarray(16) };
}

/**
 * `zone-polygons.bin`: "BLFZPG01" u16 zoneCount  u16 0, then per zone in index order u16 polyCount,
 * per polygon u16 ringCount (outer first, then its holes), per ring u32 pointCount and pointCount
 * x (u16 x, u16 y). `null` on a short or long file, a polygon without rings or a ring under 3 points.
 */
export function readPolygons(bytes: ArrayBuffer | Uint8Array): ZoneShape[] | null {
	const u8 = asBytes(bytes);
	if (u8.length < 12 || !hasMagic(u8, POLYGONS_MAGIC)) return null;
	const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
	const zoneCount = dv.getUint16(8, true);
	if (dv.getUint16(10, true) !== 0) return null;
	let at = 12;
	const need = (k: number): boolean => at + k <= u8.length;
	const shapes: ZoneShape[] = [];
	for (let z = 0; z < zoneCount; z++) {
		if (!need(2)) return null;
		const polyCount = dv.getUint16(at, true);
		at += 2;
		const shape: ZoneShape = [];
		for (let p = 0; p < polyCount; p++) {
			if (!need(2)) return null;
			const ringCount = dv.getUint16(at, true);
			at += 2;
			if (ringCount === 0) return null;
			const poly: ZonePolygon = [];
			for (let r = 0; r < ringCount; r++) {
				if (!need(4)) return null;
				const count = dv.getUint32(at, true);
				at += 4;
				if (count < 3 || !need(4 * count)) return null;
				const ring: ZoneRing = new Uint16Array(2 * count);
				for (let k = 0; k < 2 * count; k++) ring[k] = dv.getUint16(at + 2 * k, true);
				at += 4 * count;
				poly.push(ring);
			}
			shape.push(poly);
		}
		shapes.push(shape);
	}
	return at === u8.length ? shapes : null;
}

/**
 * The zone at a map px point, exact: row `floor(y)`, then a binary search for the first span whose
 * end is past `x`. `null` outside the frame.
 */
export function zoneAt(spans: ZoneSpans, x: number, y: number): number | null {
	if (!(x >= 0 && y >= 0 && x < spans.width && y < spans.height)) return null;
	const row = Math.floor(y);
	let lo = spans.rowStart[row];
	let hi = spans.rowStart[row + 1] - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (spans.end[mid] > x) hi = mid;
		else lo = mid + 1;
	}
	return spans.zone[lo];
}

// ---- fish to zones ----

/** "rates" = a positive chance (rod or harpoon); "seen" = a community sighting or a 0 % group only. */
export type HitTier = "rates" | "seen";

export function hitTier(hit: FishZoneHit): HitTier {
	if ((hit.harpoon ?? 0) > 0) return "rates";
	return hit.rod.some((r) => r.perCast > 0) ? "rates" : "seen";
}

/**
 * Fish item id -> its zones, built from the zones' loot rows and sightings (the one source of
 * truth; fish-to-zones is never shipped). Water zones become hits; land zones only feed the
 * "unmarked waters" line; void zones are ignored. Every row counts by its item id, whatever its
 * `fish` flag says, so nothing is ever matched by name. A rod row's group share is 0 when the
 * zone does not state its slot.
 */
export function invertFishZones(zones: readonly FishingZone[]): Map<number, FishZones> {
	const out = new Map<number, FishZones>();
	const entry = (id: number): FishZones => {
		let e = out.get(id);
		if (!e) {
			e = { hits: [], unmarked: [] };
			out.set(id, e);
		}
		return e;
	};
	for (const zone of zones) {
		if (zone.kind === "void") continue;
		if (zone.kind === "land") {
			const ids = new Set<number>(zone.catches.map((c) => c.item));
			for (const id of zone.seen) ids.add(id);
			for (const id of ids) entry(id).unmarked.push(zone.i);
			continue;
		}
		const groupPct = new Map<number, number>(zone.groups.map((g) => [g.slot, g.pct]));
		const hits = new Map<number, FishZoneHit>();
		const hit = (id: number): FishZoneHit => {
			let h = hits.get(id);
			if (!h) {
				h = { zone: zone.i, rod: [], harpoon: null, seenOnly: false };
				hits.set(id, h);
			}
			return h;
		};
		for (const c of zone.catches) {
			const h = hit(c.item);
			if (c.method === "harpoon") {
				h.harpoon = (h.harpoon ?? 0) + c.pct;
			} else {
				const g = groupPct.get(c.slot) ?? 0;
				h.rod.push({ slot: c.slot, group: GROUP_OF_SLOT[c.slot], groupPct: g, pct: c.pct, perCast: (g * c.pct) / 100 });
			}
		}
		for (const id of zone.seen) if (!hits.has(id)) hits.set(id, { zone: zone.i, rod: [], harpoon: null, seenOnly: true });
		for (const [id, h] of hits) {
			h.rod.sort((a, b) => b.perCast - a.perCast || a.slot - b.slot);
			entry(id).hits.push(h);
		}
	}
	return out;
}

/** The distinct regions of a fish's land tables ("Balenos", "Serendia"), in zone order. */
export function unmarkedRegions(fz: FishZones | undefined, zones: readonly FishingZone[]): string[] {
	const out: string[] = [];
	for (const i of fz?.unmarked ?? []) {
		const r = landRegion(zones[i]?.name ?? "");
		if (r !== null && !out.includes(r)) out.push(r);
	}
	return out;
}

export type FishZoneRowKind = "rod" | "harpoon" | "zero" | "seen";

/** One row of the fish card. */
export interface FishZoneRow {
	zone: number;
	name: string;
	/** rod: a positive rod chance; harpoon: a harpoon share only; zero: listed under 0 % groups only; seen: a sighting. */
	kind: FishZoneRowKind;
	tier: HitTier;
	/** Chance per cast in percent: the sum over the rod entries (a fish listed in two groups of one zone). */
	perCast: number;
	/** Best first. */
	rod: FishZoneHit["rod"];
	harpoon: number | null;
}

const ROW_ORDER: Record<FishZoneRowKind, number> = { rod: 0, harpoon: 1, zero: 2, seen: 3 };

/**
 * The fish card's rows, best first: rod zones by chance per cast, then harpoon-only zones by their
 * harpoon share, then zones where the fish sits in a 0 % group, then sightings. Ties by zone name.
 */
export function fishZoneRows(fz: FishZones | undefined, zones: readonly FishingZone[]): FishZoneRow[] {
	const rows: FishZoneRow[] = [];
	for (const h of fz?.hits ?? []) {
		const perCast = h.rod.reduce((s, r) => s + r.perCast, 0);
		const harpoon = h.harpoon;
		const kind: FishZoneRowKind = h.seenOnly
			? "seen"
			: perCast > 0
				? "rod"
				: (harpoon ?? 0) > 0
					? "harpoon"
					: "zero";
		rows.push({
			zone: h.zone,
			name: zones[h.zone]?.name ?? "",
			kind,
			tier: kind === "rod" || kind === "harpoon" ? "rates" : "seen",
			perCast,
			rod: h.rod,
			harpoon,
		});
	}
	const score = (r: FishZoneRow): number => (r.kind === "rod" ? r.perCast : r.kind === "harpoon" ? (r.harpoon ?? 0) : 0);
	rows.sort(
		(a, b) =>
			ROW_ORDER[a.kind] - ROW_ORDER[b.kind] ||
			score(b) - score(a) ||
			(a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
			a.zone - b.zone,
	);
	return rows;
}

// ---- the zone panel ----

export interface LootRow {
	item: number;
	/** Share within its group (rod) or among harpoon catches. */
	pct: number;
	/** Chance per cast in percent; `null` for harpoon rows (there is no harpoon group share). */
	perCast: number | null;
	fish: boolean;
	label?: string;
	icon?: string;
}

/** The icon stem a loot row shows: the fish's own, else the row's, else "" (the generic frame). */
export function lootIconStem(fishIcon: string | undefined, rowIcon: string | undefined): string {
	return fishIcon || rowIcon || "";
}

export interface LootGroup {
	slot: number;
	group: FishGroup;
	/** The group's share; 0 when the zone does not state it. */
	pct: number;
	/** Highest share first, then item id. */
	rows: LootRow[];
	/** Sum of the rows' `pct` (100 for a complete group). */
	rowsPct: number;
}

export interface ZoneLootView {
	zone: number;
	/** False = "No rates known": no group share and no loot row. */
	hasRates: boolean;
	/** Slot order; every slot that has a share or a row, 0 % groups included. */
	groups: LootGroup[];
	harpoon: LootRow[];
	harpoonPct: number;
	/** Community sightings without a row. */
	seen: number[];
	/** Sum of the rod rows' chance per cast (100 when every group is complete). */
	rodPerCast: number;
}

const byShare = (a: LootRow, b: LootRow): number => b.pct - a.pct || a.item - b.item;

function lootRow(c: ZoneCatch, perCast: number | null): LootRow {
	const r: LootRow = { item: c.item, pct: c.pct, perCast, fish: c.fish };
	if (c.label !== undefined) r.label = c.label;
	if (c.icon !== undefined) r.icon = c.icon;
	return r;
}

/** Cheap enough for pointer moves. A recorded zero or a harpoon row still counts as data. */
export function zoneCoverage(zone: FishingZone): "rates" | "seen" | "none" {
	if (zone.groups.length || zone.catches.length) return "rates";
	return zone.seen.length ? "seen" : "none";
}

/** What the zone panel shows: rod groups with their rows, the harpoon apart, the sightings. */
export function zoneLootView(zone: FishingZone): ZoneLootView {
	const share = new Map<number, number>(zone.groups.map((g) => [g.slot, g.pct]));
	const slots = new Set<number>(zone.groups.map((g) => g.slot));
	for (const c of zone.catches) if (c.method === "rod") slots.add(c.slot);
	const groups: LootGroup[] = [...slots]
		.sort((a, b) => a - b)
		.map((slot) => {
			const pct = share.get(slot) ?? 0;
			const rows = zone.catches
				.filter((c) => c.method === "rod" && c.slot === slot)
				.map((c) => lootRow(c, (pct * c.pct) / 100))
				.sort(byShare);
			return { slot, group: GROUP_OF_SLOT[slot], pct, rows, rowsPct: rows.reduce((s, r) => s + r.pct, 0) };
		});
	const harpoon = zone.catches
		.filter((c) => c.method === "harpoon")
		.map((c) => lootRow(c, null))
		.sort(byShare);
	const listed = new Set<number>(zone.catches.map((c) => c.item));
	return {
		zone: zone.i,
		hasRates: zoneCoverage(zone) === "rates",
		groups,
		harpoon,
		harpoonPct: harpoon.reduce((s, r) => s + r.pct, 0),
		seen: zone.seen.filter((id) => !listed.has(id)),
		rodPerCast: groups.reduce((s, g) => s + g.rows.reduce((t, r) => t + (r.perCast ?? 0), 0), 0),
	};
}

// ---- the 3D lookup table ----

export type Rgb = [number, number, number];

export interface LutColors {
	/** Fill of a zone with rates. */
	fill: Rgb;
	/** 0..255 */
	fillAlpha: number;
	/** Fill alpha of the zone under a hovered list row (any tier). */
	hoverFillAlpha: number;
	/** Outline of every highlighted zone. */
	outline: Rgb;
	/** Outline of the open zone. */
	open: Rgb;
}

/** Parchment tokens: teal `--primary` #16706a at about 35 %, amber `--amber` #c07c2c (design section 4). */
export const DEFAULT_LUT_COLORS: LutColors = {
	fill: [0x16, 0x70, 0x6a],
	fillAlpha: 89,
	hoverFillAlpha: 140,
	outline: [0x16, 0x70, 0x6a],
	open: [0xc0, 0x7c, 0x2c],
};

export const LUT_WIDTH = 256;

/**
 * The 256 x 2 RGBA table of the 3D terrain shader: row 0 the fill per zone index, row 1 the
 * outline. Rates tier: fill and outline; seen tier: outline only; the open zone: outline in the
 * open colour; the hovered row's zone: the hover fill. Land and void zones, and indices past the
 * zone list, are always transparent.
 */
export function highlightLut(
	zones: readonly Pick<FishingZone, "kind">[],
	opts: {
		hits?: readonly FishZoneHit[] | null;
		open?: number | null;
		hover?: number | null;
		colors?: LutColors;
	} = {},
): Uint8Array {
	const c = opts.colors ?? DEFAULT_LUT_COLORS;
	const lut = new Uint8Array(LUT_WIDTH * 2 * 4);
	const ok = (i: number | null | undefined): i is number =>
		typeof i === "number" && Number.isInteger(i) && i >= 0 && i < LUT_WIDTH && isHighlightable(zones[i]);
	const fill = (i: number, alpha: number): void => {
		lut.set([c.fill[0], c.fill[1], c.fill[2], alpha], 4 * i);
	};
	const outline = (i: number, rgb: Rgb): void => {
		lut.set([rgb[0], rgb[1], rgb[2], 255], 4 * (LUT_WIDTH + i));
	};
	for (const h of opts.hits ?? []) {
		if (!ok(h.zone)) continue;
		if (hitTier(h) === "rates") fill(h.zone, c.fillAlpha);
		outline(h.zone, c.outline);
	}
	if (ok(opts.hover)) {
		fill(opts.hover, c.hoverFillAlpha);
		if (lut[4 * (LUT_WIDTH + opts.hover) + 3] === 0) outline(opts.hover, c.outline);
	}
	if (ok(opts.open)) outline(opts.open, c.open);
	return lut;
}

// ---- search and fit ----

/** Case, accents, apostrophes and extra spaces do not matter. */
export function foldFishName(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/['’‘`´]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

const foldedNames = new WeakMap<FishingFish, {
	en: string;
	es: FishingFish["es"];
	foldedEn: string;
	foldedEs: string;
}>();

function getFoldedNames(fish: FishingFish) {
	const cached = foldedNames.get(fish);
	if (cached && cached.en === fish.en && cached.es === fish.es) return cached;

	const names = {
		en: fish.en,
		es: fish.es,
		foldedEn: foldFishName(fish.en),
		foldedEs: fish.es ? foldFishName(fish.es) : "",
	};
	foldedNames.set(fish, names);
	return names;
}

/** 0 = the name starts with the text, 1 = a word starts with it, 2 = it appears anywhere, -1 = no match. */
function matchRank(name: string, q: string): number {
	let at = name.indexOf(q);
	if (at < 0) return -1;
	if (at === 0) return 0;
	while (at >= 0) {
		if (!/[a-z0-9]/.test(name[at - 1])) return 1;
		at = name.indexOf(q, at + 1);
	}
	return 2;
}

export interface FishSearchRow {
	fish: FishingFish;
	/** Water zones listed for the fish (rates and sightings). */
	zones: number;
	rank: number;
	/** The Spanish name gave the better match. */
	viaSpanish: boolean;
}

/**
 * The search list: nothing under `minChars` folded characters; then exact names, names starting with
 * the text, names with a word starting with it, and names containing it; ties by zone count
 * (most first), then English name. With `spanish`, the Spanish name matches too (the best of the two).
 */
export function searchFish(
	fish: readonly FishingFish[],
	query: string,
	byFish: ReadonlyMap<number, FishZones>,
	opts: { spanish?: boolean; limit?: number; minChars?: number } = {},
): FishSearchRow[] {
	const q = foldFishName(query);
	if (q.length < (opts.minChars ?? 2)) return [];
	const rows: (FishSearchRow & { key: string; exact: boolean })[] = [];
	for (const f of fish) {
		const { foldedEn: key, foldedEs } = getFoldedNames(f);
		let rank = matchRank(key, q);
		let exact = key === q;
		let viaSpanish = false;
		if (opts.spanish && f.es) {
			const spanishRank = matchRank(foldedEs, q);
			const exactSpanish = foldedEs === q;
			if (spanishRank >= 0 && (rank < 0 || spanishRank < rank || (exactSpanish && !exact))) {
				rank = spanishRank;
				exact = exactSpanish;
				viaSpanish = true;
			}
		}
		if (rank < 0) continue;
		rows.push({ fish: f, zones: byFish.get(f.id)?.hits.length ?? 0, rank, viaSpanish, key, exact });
	}
	rows.sort((a, b) => a.rank - b.rank || Number(b.exact) - Number(a.exact) || b.zones - a.zones
		|| (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || a.fish.id - b.fish.id);
	return rows.slice(0, opts.limit ?? 15).map(({ key: _key, exact: _exact, ...row }) => row);
}

/** The union of the given zones' boxes; `null` when none of them exists. */
export function unionBox(zones: readonly Pick<FishingZone, "bbox">[], indices: Iterable<number>): ZoneBox | null {
	let box: ZoneBox | null = null;
	for (const i of indices) {
		const b = zones[i]?.bbox;
		if (!b) continue;
		if (!box) box = [b[0], b[1], b[2], b[3]];
		else {
			box[0] = Math.min(box[0], b[0]);
			box[1] = Math.min(box[1], b[1]);
			box[2] = Math.max(box[2], b[2]);
			box[3] = Math.max(box[3], b[3]);
		}
	}
	return box;
}
