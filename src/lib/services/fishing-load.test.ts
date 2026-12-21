import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { FishingBlock, ZoneShape } from "$lib/models/fishing";
import { loadFishingFiles, loadFishingIndex } from "./fishing-load";
import { zoneAt } from "./fishing-zones";
import { encodePolygons } from "./zone-trace";

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** 4 x 1 px: zone 0 for x < 2, zone 1 for x >= 2. */
function spansBytes(): Uint8Array {
	const out: number[] = [];
	for (const c of "BLFZSP01") out.push(c.charCodeAt(0));
	out.push(4, 0, 1, 0, 2, 0, 0, 0); // w, h, n
	out.push(0, 0, 0, 0, 2, 0, 0, 0); // rowStart
	out.push(2, 0, 4, 0); // ends
	out.push(0, 1); // zones
	return Uint8Array.from(out);
}

const zoneJson = (i: number, name: string) => ({
	key: `#00000${i}`,
	i,
	name,
	kind: name.endsWith("Default") ? "land" : "water",
	bbox: [0, 0, 2, 1],
	label: [1, 0],
	area: 2,
	groups: i === 0 ? [{ slot: 4, group: "general", pct: 100 }] : [],
	catches: i === 0 ? [{ method: "rod", slot: 4, item: 7, pct: 100, fish: true }] : [],
	seen: [],
});

function fixture() {
	const zones = enc({
		schema: "bdolc.fishing-zones",
		version: 1,
		extent: [0, 0, 4, 1],
		zones: [zoneJson(0, "Pond"), zoneJson(1, "Balenos - Terrain Default")],
	});
	const fish = enc({
		schema: "bdolc.fishing-fish",
		version: 1,
		fish: [{ id: 7, en: "Carp", grade: "general", methods: ["rod"], icon: "" }],
	});
	const shapes: ZoneShape[] = [[[Uint16Array.from([0, 0, 2, 0, 2, 1, 0, 1])]], []];
	const files: Record<string, Uint8Array> = {
		"fishing/fishing-zones.json": zones,
		"fishing/fishing-fish.json": fish,
		"fishing/zone-polygons.bin": deflateSync(encodePolygons(shapes)),
		"fishing/zone-spans.bin": deflateSync(spansBytes()),
	};
	const inflated = { "fishing/zone-polygons.bin": encodePolygons(shapes).length, "fishing/zone-spans.bin": spansBytes().length };
	const ref = (file: string) => ({
		file,
		bytes: files[file].length,
		sha256: sha(files[file]),
		...(file in inflated ? { inflated: inflated[file as keyof typeof inflated] } : {}),
	});
	const block = {
		schema: "bdolc.fishing",
		version: 1,
		revision: "r1",
		source: { facts: "f", mask: "m", maskSha256: "s" },
		zoneCount: 2,
		files: {
			zones: ref("fishing/fishing-zones.json"),
			fish: ref("fishing/fishing-fish.json"),
			polygons: ref("fishing/zone-polygons.bin"),
			spans: ref("fishing/zone-spans.bin"),
			index: { ...ref("fishing/fishing-zones.json"), file: "fishing/zone-index.bin", inflated: 20, width: 1, height: 1, pxPerTexel: 4 },
		},
		attribution: ["FishyStuff"],
	} as unknown as FishingBlock;
	const fetchFn = (async (u: string) => {
		const name = u.split("?")[0].replace(/^x:\/\//, "");
		const body = files[name];
		return body ? new Response(new Uint8Array(body)) : new Response("no", { status: 404 });
	}) as unknown as typeof fetch;
	return { block, files, fetchFn };
}

const urlFor = (p: string, r: string) => `x://${p}?r=${r}`;

describe("loadFishingFiles", () => {
	it("loads, checks and inverts a good set", async () => {
		const { block, fetchFn } = fixture();
		const res = await loadFishingFiles(block, urlFor, fetchFn);
		expect(res.ok ? "" : res.reason).toBe("");
		if (!res.ok) return;
		expect(res.data.zones.zones).toHaveLength(2);
		expect(res.data.fishById.get(7)?.en).toBe("Carp");
		expect(res.data.byFish.get(7)?.hits.map((h) => h.zone)).toEqual([0]);
		expect(zoneAt(res.data.spans, 3, 0)).toBe(1);
		expect(res.data.shapes[0]).toHaveLength(1);
	});

	it("refuses a file whose hash is wrong", async () => {
		const { block, fetchFn } = fixture();
		block.files.fish.sha256 = "0".repeat(64);
		const res = await loadFishingFiles(block, urlFor, fetchFn);
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.reason).toContain("SHA-256");
	});

	it("refuses a missing file and a wrong zone count", async () => {
		const a = fixture();
		const missing = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
		expect((await loadFishingFiles(a.block, urlFor, missing)).ok).toBe(false);
		const b = fixture();
		b.block.zoneCount = 3;
		expect((await loadFishingFiles(b.block, urlFor, b.fetchFn)).ok).toBe(false);
	});
});

/** A 3 x 2 index, 4 map px per texel: "BLFZIX01" u16 w  u16 h  u8 pxPerTexel  u8[3] 0, then the texels. */
function indexBytes(w = 3, h = 2, ppt = 4, extra = 0): Uint8Array {
	const out: number[] = [];
	for (const c of "BLFZIX01") out.push(c.charCodeAt(0));
	out.push(w, 0, h, 0, ppt, 0, 0, 0);
	for (let k = 0; k < w * h + extra; k++) out.push(k % 2);
	return Uint8Array.from(out);
}

function indexFixture(bytes = indexBytes()) {
	const { block, files } = fixture();
	const stored = deflateSync(bytes);
	files["fishing/zone-index.bin"] = stored;
	block.files.index = { file: "fishing/zone-index.bin", bytes: stored.length, sha256: sha(stored), inflated: bytes.length, width: 3, height: 2, pxPerTexel: 4 };
	const fetchFn = (async (u: string) => {
		const body = files[u.split("?")[0].replace(/^x:\/\//, "")];
		return body ? new Response(new Uint8Array(body)) : new Response("no", { status: 404 });
	}) as unknown as typeof fetch;
	return { block, files, fetchFn };
}

describe("loadFishingIndex", () => {
	it("loads and checks a good index", async () => {
		const { block, fetchFn } = indexFixture();
		const res = await loadFishingIndex(block, urlFor, fetchFn);
		expect(res.ok ? "" : res.reason).toBe("");
		if (!res.ok) return;
		expect([res.index.width, res.index.height, res.index.pxPerTexel]).toEqual([3, 2, 4]);
		expect(Array.from(res.index.data)).toEqual([0, 1, 0, 1, 0, 1]);
	});

	it("refuses a wrong hash, a missing file and a size the manifest does not state", async () => {
		const a = indexFixture();
		a.block.files.index.sha256 = "0".repeat(64);
		const ra = await loadFishingIndex(a.block, urlFor, a.fetchFn);
		expect(ra.ok).toBe(false);
		if (!ra.ok) expect(ra.reason).toContain("SHA-256");

		const b = indexFixture();
		const missing = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
		expect((await loadFishingIndex(b.block, urlFor, missing)).ok).toBe(false);

		const c = indexFixture();
		c.block.files.index.width = 4;
		const rc = await loadFishingIndex(c.block, urlFor, c.fetchFn);
		expect(rc.ok).toBe(false);
		if (!rc.ok) expect(rc.reason).toContain("size");

		const d = indexFixture();
		d.block.files.index.inflated += 1;
		expect((await loadFishingIndex(d.block, urlFor, d.fetchFn)).ok).toBe(false);
	});

	it("refuses a header that fails validation", async () => {
		const { block, fetchFn } = indexFixture(indexBytes(3, 2, 4, 1));
		const res = await loadFishingIndex(block, urlFor, fetchFn);
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.reason).toContain("validation");
	});
});
