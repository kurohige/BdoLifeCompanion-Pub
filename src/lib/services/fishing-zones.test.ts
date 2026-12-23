/**
 * The fishing-zone readers, parsers and derivations. Every zone, fish, item id and name here is
 * made up; no fixture holds source data.
 */
import { describe, expect, it } from "vitest";
import type { FishingFish, FishingZone, ZoneCatch, ZoneShape } from "$lib/models/fishing";
import {
	DEFAULT_LUT_COLORS,
	LUT_WIDTH,
	classifyZone,
	fishZoneRows,
	foldFishName,
	highlightLut,
	hitTier,
	invertFishZones,
	isHighlightable,
	landRegion,
	parseFishFile,
	parseFishingBlock,
	parseZonesFile,
	lootIconStem,
	readIndex,
	readPolygons,
	readSpans,
	searchFish,
	unionBox,
	unmarkedRegions,
	zoneAt,
	zoneCoverage,
	zoneLootView,
} from "./fishing-zones";
import { encodeIndex, encodePolygons, encodeSpans, indexFromGrid, spansFromGrid, type ZoneGrid } from "./zone-trace";

// ---- byte builders, written from the format in the design, independent of the writers ----

function bytes(parts: { u8?: number[]; u16?: number[]; u32?: number[]; ascii?: string }[]): Uint8Array {
	const out: number[] = [];
	for (const p of parts) {
		if (p.ascii) for (const c of p.ascii) out.push(c.charCodeAt(0));
		for (const v of p.u8 ?? []) out.push(v & 255);
		for (const v of p.u16 ?? []) out.push(v & 255, (v >> 8) & 255);
		for (const v of p.u32 ?? []) out.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
	}
	return Uint8Array.from(out);
}

/** 5 x 2 px: row 0 = zones 3 3 7 7 7, row 1 = 1 1 1 1 1. */
const SPANS = bytes([
	{ ascii: "BLFZSP01" },
	{ u16: [5, 2] },
	{ u32: [3] },
	{ u32: [0, 2, 3] },
	{ u16: [2, 5, 5] },
	{ u8: [3, 7, 1] },
]);

function grid(rows: number[][]): ZoneGrid {
	return { width: rows[0].length, height: rows.length, data: Uint8Array.from(rows.flat()) };
}

// ---- zone fixtures ----

function zone(i: number, name: string, over: Partial<FishingZone> = {}): FishingZone {
	return {
		key: `#${(0x100000 + i).toString(16)}`,
		i,
		name,
		kind: classifyZone(name),
		bbox: [10 * i, 0, 10 * i + 5, 5],
		label: [10 * i + 2, 2],
		area: 25,
		groups: [],
		catches: [],
		seen: [],
		...over,
	};
}
const rod = (slot: number, item: number, pct: number, fish = true, label?: string): ZoneCatch =>
	label === undefined ? { method: "rod", slot, item, pct, fish } : { method: "rod", slot, item, pct, fish, label };
const harpoon = (item: number, pct: number): ZoneCatch => ({ method: "harpoon", slot: 6, item, pct, fish: true });
const groups = (prize: number, rare: number, hq: number, general: number, trash: number): FishingZone["groups"] => [
	{ slot: 1, group: "prize", pct: prize },
	{ slot: 2, group: "rare", pct: rare },
	{ slot: 3, group: "hq", pct: hq },
	{ slot: 4, group: "general", pct: general },
	{ slot: 5, group: "trash", pct: trash },
];

// Ids: 501 Twinfin (the fish), 502 Twinfin (a trash item of the same name), 510 Mudperch, 511 Glassjaw,
// 520 Reedling, 530 Deepspear (harpoon), 540 Shoal Dace (seen only), 900 a key, 901 an unnamed item.
const ZONES: FishingZone[] = [
	zone(0, "Out-Of-Bounds", { catches: [rod(4, 510, 100)] }),
	zone(1, "Westmarch - Terrain Default", { groups: groups(0, 0, 0, 100, 0), catches: [rod(4, 510, 100)] }),
	zone(2, "Westmarch River - Upper", {
		groups: groups(0, 4, 16, 70, 10),
		catches: [
			rod(2, 501, 100),
			rod(3, 511, 50),
			rod(3, 520, 50),
			rod(4, 510, 100),
			rod(5, 502, 60, false, "Twinfin"),
			rod(5, 900, 30, false, "Rusty Key"),
			rod(5, 901, 10, false),
		],
		seen: [540],
	}),
	zone(3, "Saltgate Bay - Coast: Mudperch Default", {
		groups: groups(0, 0, 25, 75, 0),
		catches: [rod(1, 501, 100), rod(4, 510, 100), harpoon(530, 80), harpoon(510, 20)],
	}),
	zone(4, "Northpool - Deep", { catches: [harpoon(530, 100)] }),
	zone(5, "Quietmere", { seen: [540, 520] }),
	zone(6, "Eastvale - Terrain Default", { catches: [rod(4, 520, 100)] }),
];

const FISH: FishingFish[] = [
	{ id: 501, en: "Twinfin", es: "Aleta Doble", grade: "rare", methods: ["rod"], icon: "Twinfin" },
	{ id: 510, en: "Mudperch", es: "Perca de Barro", grade: "general", methods: ["rod", "harpoon"], icon: "" },
	{ id: 511, en: "Glassjaw", grade: "hq", methods: ["rod"], icon: "" },
	{ id: 520, en: "Reedling", es: "Junquillo", grade: "hq", methods: ["rod"], icon: "" },
	{ id: 530, en: "Deepspear", es: "Lanza Ártica", grade: "prize", methods: ["harpoon"], icon: "" },
	{ id: 540, en: "Shoal Dace", grade: "general", methods: ["rod", "hotspot"], icon: "" },
	{ id: 550, en: "Spotted Mudskipper", es: "Saltarín Moteado", grade: "general", methods: ["rod"], icon: "" },
];

// ---------------------------------------------------------------------------------------------

describe("zone classes", () => {
	it("splits void, land and water by the exact name rules", () => {
		expect(classifyZone("Out-Of-Bounds")).toBe("void");
		expect(classifyZone("Westmarch - Terrain Default")).toBe("land");
		expect(classifyZone("Saltgate Bay - Coast: Mudperch Default")).toBe("water");
		expect(classifyZone("Hollow Den - Default")).toBe("water");
		expect(classifyZone("Inland - Freshwater Default")).toBe("water");
		expect(classifyZone("Out-Of-Bounds Pond")).toBe("water");
		expect(landRegion("Westmarch - Terrain Default")).toBe("Westmarch");
		expect(landRegion("Westmarch River")).toBeNull();
		expect(isHighlightable(ZONES[2])).toBe(true);
		expect(isHighlightable(ZONES[1])).toBe(false);
		expect(isHighlightable(ZONES[0])).toBe(false);
		expect(isHighlightable(undefined)).toBe(false);
	});
});

describe("readSpans and zoneAt", () => {
	it("reads a hand-built file and finds the zone at any point", () => {
		const s = readSpans(SPANS);
		expect(s).not.toBeNull();
		expect(zoneAt(s!, 0, 0)).toBe(3);
		expect(zoneAt(s!, 1.99, 0.5)).toBe(3);
		expect(zoneAt(s!, 2, 0)).toBe(7);
		expect(zoneAt(s!, 4.9, 0.9)).toBe(7);
		expect(zoneAt(s!, 3, 1.2)).toBe(1);
		expect(zoneAt(s!, -0.1, 0)).toBeNull();
		expect(zoneAt(s!, 5, 0)).toBeNull();
		expect(zoneAt(s!, 0, 2)).toBeNull();
		expect(zoneAt(s!, Number.NaN, 0)).toBeNull();
	});

	it("accepts an ArrayBuffer and a view at an odd offset", () => {
		expect(readSpans(SPANS.slice().buffer)).not.toBeNull();
		const padded = new Uint8Array(SPANS.length + 3);
		padded.set(SPANS, 3);
		const s = readSpans(padded.subarray(3));
		expect(s && zoneAt(s, 2, 0)).toBe(7);
	});

	it("rejects a bad magic, a wrong length, falling or short rows", () => {
		const bad = (edit: (b: Uint8Array) => Uint8Array): void => expect(readSpans(edit(SPANS.slice()))).toBeNull();
		bad((b) => ((b[0] = 0x58), b));
		bad((b) => b.subarray(0, b.length - 1));
		bad((b) => Uint8Array.from([...b, 0]));
		bad((b) => ((b[16 + 4] = 3), (b[16 + 8] = 2), b)); // rowStart 0, 3, 2... falls
		bad((b) => ((b[16 + 12 + 2] = 4), b)); // row 0 ends at 4, not 5
		bad((b) => ((b[16 + 12] = 6), b)); // ends do not rise (6 then 5)
		bad((b) => ((b[16 + 12] = 0), b)); // a span of length 0
	});

	it("round-trips the writer: every pixel of a grid comes back", () => {
		const g = grid([
			[0, 0, 1, 1, 2, 2, 2],
			[0, 9, 1, 1, 2, 2, 2],
			[5, 5, 5, 5, 5, 5, 4],
		]);
		const s = readSpans(encodeSpans(spansFromGrid(g)));
		expect(s).not.toBeNull();
		for (let y = 0; y < g.height; y++) {
			for (let x = 0; x < g.width; x++) expect(zoneAt(s!, x + 0.5, y + 0.5)).toBe(g.data[y * g.width + x]);
		}
		expect(s!.end.length).toBe(3 + 4 + 2);
	});
});

describe("readIndex", () => {
	it("reads a hand-built file", () => {
		const file = bytes([{ ascii: "BLFZIX01" }, { u16: [3, 2] }, { u8: [4, 0, 0, 0] }, { u8: [1, 2, 3, 4, 5, 6] }]);
		const ix = readIndex(file);
		expect(ix).toMatchObject({ width: 3, height: 2, pxPerTexel: 4 });
		expect(Array.from(ix!.data)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(readIndex(file.subarray(0, file.length - 1))).toBeNull();
		const pad = file.slice();
		pad[13] = 1;
		expect(readIndex(pad)).toBeNull();
		const zero = file.slice();
		zero[12] = 0;
		expect(readIndex(zero)).toBeNull();
	});

	it("round-trips the writer; texels are the block centres", () => {
		const g = grid([
			[0, 0, 0, 0, 1, 1, 1, 1],
			[0, 0, 0, 0, 1, 1, 1, 1],
			[0, 0, 7, 0, 1, 1, 8, 1],
			[0, 0, 0, 0, 1, 1, 1, 1],
			[2, 2, 2, 2, 3, 3, 3, 3],
		]);
		const ix = readIndex(encodeIndex(indexFromGrid(g, 4)));
		expect(ix).toMatchObject({ width: 2, height: 2, pxPerTexel: 4 });
		// texel (i, j) = px (4i + 2, 4j + 2); the last row is clamped to the grid
		expect(Array.from(ix!.data)).toEqual([7, 8, 2, 3]);
	});
});

describe("readPolygons", () => {
	const square = (x: number, y: number): number[] => [x, y, x + 1, y, x + 1, y + 1, x, y + 1];
	it("reads a hand-built file: zones without polygons, a polygon with a hole", () => {
		const file = bytes([
			{ ascii: "BLFZPG01" },
			{ u16: [3, 0] },
			{ u16: [0] }, // zone 0: none
			{ u16: [1, 2] }, // zone 1: one polygon, two rings
			{ u32: [4] },
			{ u16: [0, 0, 4, 0, 4, 4, 0, 4] },
			{ u32: [4] },
			{ u16: [1, 1, 1, 2, 2, 2, 2, 1] },
			{ u16: [1, 1] }, // zone 2: one polygon, one ring
			{ u32: [4] },
			{ u16: square(9, 9) },
		]);
		const shapes = readPolygons(file);
		expect(shapes).not.toBeNull();
		expect(shapes!.map((s) => s.length)).toEqual([0, 1, 1]);
		expect(shapes![1][0].map((r) => Array.from(r))).toEqual([
			[0, 0, 4, 0, 4, 4, 0, 4],
			[1, 1, 1, 2, 2, 2, 2, 1],
		]);
		expect(Array.from(shapes![2][0][0])).toEqual(square(9, 9));
		expect(readPolygons(file.subarray(0, file.length - 2))).toBeNull();
		expect(readPolygons(Uint8Array.from([...file, 0, 0]))).toBeNull();
	});

	it("rejects a polygon without rings and a ring under 3 points", () => {
		const head = { ascii: "BLFZPG01" };
		expect(readPolygons(bytes([head, { u16: [1, 0] }, { u16: [1, 0] }]))).toBeNull();
		expect(readPolygons(bytes([head, { u16: [1, 0] }, { u16: [1, 1] }, { u32: [2] }, { u16: [0, 0, 1, 1] }]))).toBeNull();
		expect(readPolygons(bytes([head, { u16: [1, 5] }, { u16: [0] }]))).toBeNull();
	});

	it("round-trips the writer", () => {
		const shapes: ZoneShape[] = [
			[],
			[[Uint16Array.from([0, 0, 65535, 0, 65535, 40000, 0, 40000]), Uint16Array.from(square(5, 5))]],
			[[Uint16Array.from(square(1, 1))], [Uint16Array.from(square(2, 2))]],
		];
		const back = readPolygons(encodePolygons(shapes));
		expect(back!.map((s) => s.map((p) => p.map((r) => Array.from(r))))).toEqual(
			shapes.map((s) => s.map((p) => p.map((r) => Array.from(r)))),
		);
	});
});

// ---------------------------------------------------------------------------------------------

const SHA = "a".repeat(64);
function block(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		schema: "bdolc.fishing",
		version: 1,
		revision: "2026-01-01T00:00:00Z",
		source: { facts: "rev-a", mask: "rev-b", maskSha256: SHA },
		zoneCount: 7,
		files: {
			zones: { file: "fishing/fishing-zones.json", bytes: 10, sha256: SHA },
			fish: { file: "fishing/fishing-fish.json", bytes: 11, sha256: SHA },
			polygons: { file: "fishing/zone-polygons.bin", bytes: 12, inflated: 20, sha256: SHA },
			spans: { file: "fishing/zone-spans.bin", bytes: 13, inflated: 21, sha256: SHA },
			index: { file: "fishing/zone-index.bin", bytes: 14, inflated: 22, sha256: SHA, width: 3, height: 2, pxPerTexel: 4 },
		},
		attribution: ["Example Source"],
		...over,
	};
}

describe("parseFishingBlock", () => {
	it("accepts a complete block", () => {
		const b = parseFishingBlock(block());
		expect(b).not.toBeNull();
		expect(b!.files.index).toMatchObject({ width: 3, height: 2, pxPerTexel: 4, inflated: 22 });
		expect(b!.attribution).toEqual(["Example Source"]);
	});

	it("rejects absence, another schema, a wrong path, a missing length or a bad hash", () => {
		expect(parseFishingBlock(undefined)).toBeNull();
		expect(parseFishingBlock(block({ schema: "bdolc.map" }))).toBeNull();
		expect(parseFishingBlock(block({ zoneCount: 257 }))).toBeNull();
		const files = (edit: (f: Record<string, Record<string, unknown>>) => void): Record<string, unknown> => {
			const b = block();
			const f = structuredClone(b.files) as Record<string, Record<string, unknown>>;
			edit(f);
			return { ...b, files: f };
		};
		expect(parseFishingBlock(files((f) => (f.spans.file = "fishing/../manifest.json")))).toBeNull();
		expect(parseFishingBlock(files((f) => delete f.polygons.inflated))).toBeNull();
		expect(parseFishingBlock(files((f) => (f.zones.sha256 = "ABC")))).toBeNull();
		expect(parseFishingBlock(files((f) => (f.index.pxPerTexel = 0)))).toBeNull();
		expect(parseFishingBlock(files((f) => delete f.fish))).toBeNull();
	});
});

describe("parseZonesFile and parseFishFile", () => {
	const file = (zones: unknown[]): unknown => ({ schema: "bdolc.fishing-zones", version: 1, extent: [0, 0, 100, 50], zones });

	it("accepts the fixture zones and rejects bad entries", () => {
		const parsed = parseZonesFile(file(ZONES));
		expect(parsed?.zones).toEqual(ZONES);
		expect(parseZonesFile(file([ZONES[1], ZONES[0]]))).toBeNull(); // i is not the position
		expect(parseZonesFile(file([ZONES[0], { ...ZONES[1], key: ZONES[0].key }]))).toBeNull(); // duplicate key
		expect(parseZonesFile(file([{ ...ZONES[0], groups: [{ slot: 2, group: "prize", pct: 5 }] }]))).toBeNull();
		expect(parseZonesFile(file([{ ...ZONES[0], catches: [{ ...harpoon(530, 10), slot: 5 }] }]))).toBeNull();
		expect(parseZonesFile(file([{ ...ZONES[0], catches: [{ ...rod(2, 501, 101) }] }]))).toBeNull();
		expect(parseZonesFile(file([{ ...ZONES[0], kind: "sea" }]))).toBeNull();
		expect(parseZonesFile(file([{ ...ZONES[0], key: "#ABCDEF" }]))).toBeNull();
	});

	it("keeps a loot row's icon, accepts a row without one, rejects a non-string icon", () => {
		const withIcon = { ...rod(2, 501, 50, false, "Silver Key"), icon: "Silver_Key" };
		const z = (c: unknown) => file([{ ...ZONES[0], catches: [c] }]);
		const parsed = parseZonesFile(z(withIcon));
		expect(parsed?.zones[0].catches[0].icon).toBe("Silver_Key");
		expect(zoneLootView(parsed!.zones[0]).groups.flatMap((g) => g.rows).find((r) => r.item === 501)?.icon).toBe("Silver_Key");
		expect(parseZonesFile(z(rod(2, 501, 50, false, "Silver Key")))?.zones[0].catches[0].icon).toBeUndefined();
		expect(parseZonesFile(z({ ...withIcon, icon: 5 }))).toBeNull();
	});

	it("lootIconStem prefers the fish icon, then the row icon, then the generic frame", () => {
		expect(lootIconStem("Fish", "Row")).toBe("Fish");
		expect(lootIconStem("", "Row")).toBe("Row");
		expect(lootIconStem(undefined, undefined)).toBe("");
	});

	it("accepts the fixture fish and rejects bad entries", () => {
		const f = (fish: unknown[]): unknown => ({ schema: "bdolc.fishing-fish", version: 1, fish });
		expect(parseFishFile(f(FISH))?.fish).toEqual(FISH);
		expect(parseFishFile(f([FISH[0], FISH[0]]))).toBeNull();
		expect(parseFishFile(f([{ ...FISH[0], grade: "legendary" }]))).toBeNull();
		expect(parseFishFile(f([{ ...FISH[0], methods: ["net"] }]))).toBeNull();
		expect(parseFishFile(f([{ ...FISH[0], icon: undefined }]))).toBeNull();
		// an empty Spanish name is dropped, not kept
		expect(parseFishFile(f([{ ...FISH[0], es: "" }]))?.fish[0].es).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------------------------

describe("invertFishZones", () => {
	const inv = invertFishZones(ZONES);

	it("computes chance per cast as group share x share within the group", () => {
		const twinfin = inv.get(501)!;
		expect(twinfin.hits.map((h) => h.zone)).toEqual([2, 3]);
		expect(twinfin.hits[0].rod).toEqual([{ slot: 2, group: "rare", groupPct: 4, pct: 100, perCast: 4 }]);
		const glassjaw = inv.get(511)!.hits[0].rod[0];
		expect(glassjaw.perCast).toBeCloseTo(8, 10);
	});

	it("matches by item id: the trash item of the same name never lights the fish's zones", () => {
		expect(inv.get(502)!.hits.map((h) => h.zone)).toEqual([2]);
		expect(inv.get(502)!.hits[0].rod[0]).toMatchObject({ slot: 5, group: "trash" });
		expect(inv.get(501)!.hits.every((h) => h.rod.every((r) => r.group !== "trash"))).toBe(true);
	});

	it("keeps the harpoon apart, without a group share", () => {
		const deep = inv.get(530)!;
		expect(deep.hits.map((h) => [h.zone, h.harpoon, h.rod.length])).toEqual([
			[3, 80, 0],
			[4, 100, 0],
		]);
		const mud3 = inv.get(510)!.hits.find((h) => h.zone === 3)!;
		expect(mud3.harpoon).toBe(20);
		expect(mud3.rod[0].perCast).toBe(75);
	});

	it("a zero-share group gives 0 per cast and the seen tier", () => {
		const twin3 = inv.get(501)!.hits.find((h) => h.zone === 3)!;
		expect(twin3.rod[0]).toMatchObject({ group: "prize", groupPct: 0, perCast: 0 });
		expect(hitTier(twin3)).toBe("seen");
		expect(hitTier(inv.get(501)!.hits[0])).toBe("rates");
		expect(hitTier(inv.get(530)!.hits[0])).toBe("rates");
	});

	it("sightings without a row are seen-only hits; land tables are unmarked waters; void is ignored", () => {
		const dace = inv.get(540)!;
		expect(dace.hits.map((h) => [h.zone, h.seenOnly])).toEqual([
			[2, true],
			[5, true],
		]);
		const reed = inv.get(520)!;
		expect(reed.hits.map((h) => [h.zone, h.seenOnly])).toEqual([
			[2, false],
			[5, true],
		]);
		expect(reed.unmarked).toEqual([6]);
		const mud = inv.get(510)!;
		expect(mud.hits.map((h) => h.zone)).toEqual([2, 3]); // not 0 (void) nor 1 (land)
		expect(mud.unmarked).toEqual([1]);
		expect(unmarkedRegions(mud, ZONES)).toEqual(["Westmarch"]);
		expect(unmarkedRegions(undefined, ZONES)).toEqual([]);
	});
});

describe("fishZoneRows", () => {
	const inv = invertFishZones(ZONES);
	it("orders rod rows by chance per cast, then harpoon-only, then zero-share, then seen", () => {
		const extra: FishingZone[] = [
			...ZONES,
			zone(7, "Brightwater", { groups: groups(0, 10, 0, 90, 0), catches: [rod(2, 501, 50)] }),
			zone(8, "Alder Pool", { catches: [harpoon(501, 30)] }),
			zone(9, "Cinder Lake", { seen: [501] }),
		];
		const rows = fishZoneRows(invertFishZones(extra).get(501), extra);
		expect(rows.map((r) => [r.name, r.kind, r.tier])).toEqual([
			["Brightwater", "rod", "rates"], // 10 % x 50 % = 5 %
			["Westmarch River - Upper", "rod", "rates"], // 4 % x 100 % = 4 %
			["Alder Pool", "harpoon", "rates"],
			["Saltgate Bay - Coast: Mudperch Default", "zero", "seen"],
			["Cinder Lake", "seen", "seen"],
		]);
		expect(rows[0].perCast).toBeCloseTo(5, 10);
	});

	it("sums a fish listed in two groups of one zone and breaks ties by zone name", () => {
		const z: FishingZone[] = [
			zone(0, "Bravo", { groups: groups(0, 10, 10, 80, 0), catches: [rod(2, 777, 50), rod(3, 777, 50)] }),
			zone(1, "Alpha", { groups: groups(0, 10, 0, 90, 0), catches: [rod(2, 777, 100)] }),
		];
		const rows = fishZoneRows(invertFishZones(z).get(777), z);
		expect(rows.map((r) => [r.name, r.perCast])).toEqual([
			["Alpha", 10],
			["Bravo", 10],
		]);
		expect(rows[1].rod).toHaveLength(2);
		expect(fishZoneRows(inv.get(999), ZONES)).toEqual([]);
	});
});

describe("zoneLootView", () => {
	it("labels missing coverage without hiding recorded rates on hover", () => {
		expect(zoneCoverage(zone(6, "Empty water"))).toBe("none");
		expect(zoneCoverage(ZONES[5])).toBe("seen");
		expect(zoneCoverage({ ...ZONES[2], seen: [540] })).toBe("rates");
		expect(zoneCoverage(ZONES[4])).toBe("rates");
		expect(zoneCoverage({ ...ZONES[3], catches: [], groups: [{ ...ZONES[3].groups[0], pct: 0 }] })).toBe("rates");
	});

	it("lists the groups in slot order with their rows; per-cast chances sum to 100", () => {
		const v = zoneLootView(ZONES[2]);
		expect(v.hasRates).toBe(true);
		expect(v.groups.map((g) => [g.group, g.pct, g.rowsPct])).toEqual([
			["prize", 0, 0],
			["rare", 4, 100],
			["hq", 16, 100],
			["general", 70, 100],
			["trash", 10, 100],
		]);
		expect(v.rodPerCast).toBeCloseTo(100, 10);
		expect(v.groups[4].rows.map((r) => [r.item, r.pct, r.perCast, r.fish, r.label])).toEqual([
			[502, 60, 6, false, "Twinfin"],
			[900, 30, 3, false, "Rusty Key"],
			[901, 10, 1, false, undefined],
		]);
		expect(v.seen).toEqual([540]);
		expect(v.harpoon).toEqual([]);
	});

	it("puts the harpoon apart without a per-cast figure, and keeps 0 % groups that have rows", () => {
		const v = zoneLootView(ZONES[3]);
		expect(v.harpoon.map((r) => [r.item, r.pct, r.perCast])).toEqual([
			[530, 80, null],
			[510, 20, null],
		]);
		expect(v.harpoonPct).toBe(100);
		expect(v.groups[0]).toMatchObject({ group: "prize", pct: 0 });
		expect(v.groups[0].rows[0]).toMatchObject({ item: 501, pct: 100, perCast: 0 });
		expect(v.rodPerCast).toBeCloseTo(75, 10);
	});

	it("keeps a zone without catch records distinct from a sighting or a measured zero", () => {
		const empty = zoneLootView(zone(6, "Empty water"));
		expect(empty).toMatchObject({ hasRates: false, groups: [], harpoon: [], seen: [] });
	});

	it("says when a zone has no rates, and drops sightings that already have a row", () => {
		expect(zoneLootView(ZONES[5])).toMatchObject({ hasRates: false, groups: [], harpoon: [], seen: [540, 520] });
		const both = zoneLootView({ ...ZONES[2], seen: [540, 501] });
		expect(both.seen).toEqual([540]);
		expect(zoneLootView(ZONES[4])).toMatchObject({ hasRates: true, groups: [] });
	});
});

describe("highlightLut", () => {
	const inv = invertFishZones(ZONES);
	const px = (lut: Uint8Array, row: number, i: number): number[] => Array.from(lut.subarray(4 * (row * LUT_WIDTH + i), 4 * (row * LUT_WIDTH + i) + 4));
	const c = DEFAULT_LUT_COLORS;

	it("is 256 x 2 RGBA and empty without a fish", () => {
		const lut = highlightLut(ZONES);
		expect(lut.length).toBe(LUT_WIDTH * 2 * 4);
		expect(lut.every((v) => v === 0)).toBe(true);
	});

	it("fills zones with rates, outlines seen-only zones, and never paints land or void", () => {
		const lut = highlightLut(ZONES, { hits: inv.get(501)!.hits });
		expect(px(lut, 0, 2)).toEqual([...c.fill, c.fillAlpha]);
		expect(px(lut, 1, 2)).toEqual([...c.outline, 255]);
		expect(px(lut, 0, 3)).toEqual([0, 0, 0, 0]); // zero-share: outline only
		expect(px(lut, 1, 3)).toEqual([...c.outline, 255]);
		const forged = highlightLut(ZONES, {
			hits: [{ zone: 1, rod: [], harpoon: 50, seenOnly: false }, { zone: 0, rod: [], harpoon: 50, seenOnly: false }],
			open: 1,
			hover: 0,
		});
		expect(forged.every((v) => v === 0)).toBe(true);
	});

	it("gives the open zone the open outline and the hovered row's zone the hover fill", () => {
		const lut = highlightLut(ZONES, { hits: inv.get(501)!.hits, open: 3, hover: 2 });
		expect(px(lut, 1, 3)).toEqual([...c.open, 255]);
		expect(px(lut, 0, 2)).toEqual([...c.fill, c.hoverFillAlpha]);
		// an open zone that the fish does not use: outline only
		const other = highlightLut(ZONES, { hits: inv.get(501)!.hits, open: 5 });
		expect(px(other, 0, 5)).toEqual([0, 0, 0, 0]);
		expect(px(other, 1, 5)).toEqual([...c.open, 255]);
		// out-of-range indices are ignored
		expect(() => highlightLut(ZONES, { open: 300, hover: -1 })).not.toThrow();
	});
});

describe("searchFish", () => {
	const inv = invertFishZones(ZONES);

	it("needs two characters and ignores case, accents and apostrophes", () => {
		expect(searchFish(FISH, "t", inv)).toEqual([]);
		expect(searchFish(FISH, "  ", inv)).toEqual([]);
		expect(searchFish(FISH, "TWÍN", inv).map((r) => r.fish.id)).toEqual([501]);
		expect(foldFishName("  Saltarín  Moteado's ")).toBe("saltarin moteados");
	});

	it("ranks name start, then word start, then anywhere; ties by zone count, then name", () => {
		const fish: FishingFish[] = [
			{ id: 1, en: "Dace Minnow", grade: "general", methods: ["rod"], icon: "" },
			{ id: 2, en: "Shoal Dace", grade: "general", methods: ["rod"], icon: "" },
			{ id: 3, en: "Barracudace", grade: "general", methods: ["rod"], icon: "" },
			{ id: 4, en: "Dacefin", grade: "general", methods: ["rod"], icon: "" },
			{ id: 5, en: "Blue Dace", grade: "general", methods: ["rod"], icon: "" },
		];
		const zonesOf = new Map([
			[4, { hits: [1, 2, 3].map((zone) => ({ zone, rod: [], harpoon: null, seenOnly: true })), unmarked: [] }],
			[5, { hits: [{ zone: 1, rod: [], harpoon: null, seenOnly: true }], unmarked: [] }],
		]);
		const rows = searchFish(fish, "dace", zonesOf);
		expect(rows.map((r) => [r.fish.id, r.rank, r.zones])).toEqual([
			[4, 0, 3],
			[1, 0, 0],
			[5, 1, 1],
			[2, 1, 0],
			[3, 2, 0],
		]);
		expect(searchFish(fish, "dace", zonesOf, { limit: 2 })).toHaveLength(2);
	});

	it("matches the Spanish name only when asked, and keeps the better of the two ranks", () => {
		expect(searchFish(FISH, "lanza", inv)).toEqual([]);
		const es = searchFish(FISH, "lanza", inv, { spanish: true });
		expect(es.map((r) => [r.fish.id, r.viaSpanish])).toEqual([[530, true]]);
		expect(searchFish(FISH, "artica", inv, { spanish: true }).map((r) => r.rank)).toEqual([1]);
		// "perca" starts the Spanish name of Mudperch, and is inside the English name only
		const mud = searchFish(FISH, "perc", inv, { spanish: true });
		expect(mud.map((r) => [r.fish.id, r.rank, r.viaSpanish])).toEqual([[510, 0, true]]);
		expect(searchFish(FISH, "perc", inv).map((r) => [r.fish.id, r.rank, r.viaSpanish])).toEqual([[510, 2, false]]);
		// the zone count comes from the inversion: Mudperch has two water zones
		expect(mud[0].zones).toBe(2);
	});

	it("ranks folded exact names before partial matches, even with a one-result limit", () => {
		const fish: FishingFish[] = [
			{ ...FISH[0], id: 1, en: "Salmon Trout", es: "Trucha salmonada" },
			{ ...FISH[0], id: 2, en: "Cherry Salmon", es: "Salmón cereza" },
			{ ...FISH[0], id: 3, en: "Sockeye", es: "Salmón" },
			{ ...FISH[0], id: 4, en: "Salmon", es: "Salmón común" },
		];
		const zonesOf = new Map([[1, inv.get(501)!], [2, inv.get(501)!]]);
		expect(searchFish(fish, " SÁLMON ", zonesOf, { limit: 1 }).map((row) => row.fish.id)).toEqual([4]);
		expect(searchFish(fish.slice(0, 3), " SALMÓN ", zonesOf, { spanish: true, limit: 1 }))
			.toMatchObject([{ fish: { id: 3 }, rank: 0, viaSpanish: true }]);
	});

	it("prefers exact Spanish over partial English and refreshes edited names", () => {
		const fish = { ...FISH[0], en: "Salmon Trout", es: "Salmón" };
		expect(searchFish([fish], "salmon", inv, { spanish: true }))
			.toMatchObject([{ rank: 0, viaSpanish: true }]);
		fish.es = "Trucha";
		expect(searchFish([fish], "salmon", inv, { spanish: true }))
			.toMatchObject([{ rank: 0, viaSpanish: false }]);
		fish.en = "Trout";
		expect(searchFish([fish], "salmon", inv, { spanish: true })).toEqual([]);
	});
});

describe("unionBox", () => {
	it("joins the boxes of the given zones and skips unknown indices", () => {
		expect(unionBox(ZONES, [2, 4])).toEqual([20, 0, 45, 5]);
		expect(unionBox(ZONES, [3, 99])).toEqual([30, 0, 35, 5]);
		expect(unionBox(ZONES, [])).toBeNull();
		const before = ZONES[2].bbox.slice();
		unionBox(ZONES, [2, 3]);
		expect(ZONES[2].bbox).toEqual(before);
	});
});
