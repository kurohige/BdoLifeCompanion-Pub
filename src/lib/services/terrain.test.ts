/**
 * The height mosaic helpers. Every fixture is synthetic: a tiny grid built here, never real data.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as zlibMod from "node:zlib";
import type { MapTerrainInfo } from "$lib/models/world-map";
import { parseMapManifest } from "./world-map";
import { decodeHeightsV2, encodeHeightsV2, heightOfSample, loadTerrain, sampleHeight, sha256Hex, terrainFromBytes, type Terrain } from "./terrain";

/** 4 x 3 samples, origin (100, 200) map px, 10 map px a sample, no phase, heights 0..65535 -> 0..65535. */
function info(over: Partial<MapTerrainInfo> = {}): MapTerrainInfo {
	return {
		file: "terrain/heights.v2.bin",
		width: 4,
		height: 3,
		originPx: [100, 200],
		pxPerSample: 10,
		phasePx: [0, 0],
		hMin: 0,
		hMax: 65535,
		seaLevel: -5,
		fill: [1, 2],
		bytes: 24,
		sha256: "0".repeat(64),
		...over,
	};
}

// row 0 (north): 0 100 200 300; row 1: 1000 1100 1200 1300; row 2: 2000 2100 2200 2300
const GRID = Uint16Array.from([0, 100, 200, 300, 1000, 1100, 1200, 1300, 2000, 2100, 2200, 2300]);

function terrain(over: Partial<MapTerrainInfo> = {}): Terrain {
	const i = info(over);
	return { width: i.width, height: i.height, data: GRID, info: i };
}

describe("sampleHeight", () => {
	it("returns the sample at a grid point", () => {
		const t = terrain();
		expect(sampleHeight(t, 100, 200)).toBe(0);
		expect(sampleHeight(t, 120, 210)).toBe(1200);
		expect(sampleHeight(t, 130, 220)).toBe(2300);
	});

	it("interpolates bilinearly", () => {
		const t = terrain();
		expect(sampleHeight(t, 105, 200)).toBeCloseTo(50, 9);
		expect(sampleHeight(t, 100, 205)).toBeCloseTo(500, 9);
		expect(sampleHeight(t, 105, 205)).toBeCloseTo(550, 9);
		expect(sampleHeight(t, 125, 215)).toBeCloseTo(1750, 9);
	});

	it("applies the phase shift to the point before the lookup", () => {
		// phase (0, -10): the point at y 210 is looked up at y 200 (one sample north).
		const t = terrain({ phasePx: [0, -10] });
		expect(sampleHeight(t, 100, 210)).toBe(0);
		expect(sampleHeight(t, 100, 220)).toBe(1000);
		expect(sampleHeight(t, 100, 215)).toBeCloseTo(500, 9);
		// and the edge of the mosaic moves with it
		expect(sampleHeight(t, 100, 200)).toBe(-5);
	});

	it("scales through hMin and hMax", () => {
		const t = terrain({ hMin: -1000, hMax: 64535 });
		expect(sampleHeight(t, 100, 200)).toBeCloseTo(-1000, 9);
		expect(heightOfSample(t.info, 65535)).toBeCloseTo(64535, 9);
	});

	it("is exact on the last row and column", () => {
		const t = terrain();
		expect(sampleHeight(t, 130, 200)).toBe(300);
		expect(sampleHeight(t, 100, 220)).toBe(2000);
		expect(sampleHeight(t, 125, 220)).toBeCloseTo(2250, 9);
	});

	it("returns the sea level outside the mosaic", () => {
		const t = terrain();
		for (const [x, y] of [[99.9, 200], [100, 199.9], [130.1, 200], [100, 220.1], [-1e9, 0], [Infinity, 0], [NaN, 0]]) {
			expect(sampleHeight(t, x, y)).toBe(-5);
		}
	});
});

describe("loadTerrain", () => {
	const deflate = (b: Uint8Array) => new Uint8Array(zlibMod.deflateSync(b));
	const bytes = new Uint8Array(new Uint16Array(GRID).buffer);
	const packed = encodeHeightsV2(GRID, 4, 3, deflate);
	const good = (): MapTerrainInfo =>
		info({ sha256: createHash("sha256").update(bytes).digest("hex") });
	const manifest = (terrain?: MapTerrainInfo) => ({ revision: "r1", ...(terrain ? { terrain } : {}) });
	const reply = (body: Uint8Array, ok = true) => (async () => ({ ok, arrayBuffer: async () => body.slice().buffer })) as unknown as typeof fetch;
	const urlFor = (p: string, r: string) => `bdomap://${p}?r=${r}`;

	it("hashes like Node does", async () => {
		expect(await sha256Hex(bytes.slice().buffer)).toBe(good().sha256);
	});

	it("loads a file whose size and hash match", async () => {
		let asked = "";
		const f = (async (u: string) => ((asked = u), { ok: true, arrayBuffer: async () => packed.slice().buffer })) as unknown as typeof fetch;
		const t = await loadTerrain(manifest(good()), urlFor, f);
		expect(asked).toBe("bdomap://terrain/heights.v2.bin?r=r1");
		expect(t?.width).toBe(4);
		expect(Array.from(t!.data)).toEqual(Array.from(GRID));
		expect(sampleHeight(t!, 120, 210)).toBe(1200);
	});

	it("rejects a hash mismatch", async () => {
		const other = Uint16Array.from(GRID);
		other[0] ^= 1;
		expect(await loadTerrain(manifest(good()), urlFor, reply(encodeHeightsV2(other, 4, 3, deflate)))).toBeNull();
	});

	it("rejects a wrong length", async () => {
		expect(await loadTerrain(manifest(good()), urlFor, reply(packed.slice(0, 22)))).toBeNull();
		expect(await terrainFromBytes(good(), new ArrayBuffer(26))).toBeNull();
	});

	it("returns null for no block, a failed request or a thrown fetch", async () => {
		expect(await loadTerrain(manifest(), urlFor, reply(packed))).toBeNull();
		expect(await loadTerrain(manifest(good()), urlFor, reply(packed, false))).toBeNull();
		const boom = (async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		expect(await loadTerrain(manifest(good()), urlFor, boom)).toBeNull();
	});
});

describe("manifest terrain block", () => {
	const base = {
		schema: "bdolc.map",
		version: 1,
		revision: "r1",
		attribution: ["x"],
		sources: [
			{
				id: "fs",
				transform: { left: -1, right: 1, bottom: -1, top: 1, worldPerSector: 10, pxPerSector: 5, imageWidth: 10, imageHeight: 10 },
				bounds: null,
				terrain: false,
				levels: [{ id: "1", mapPxPerTile: 10, imagePx: 10, cols: 1, rows: 1 }],
			},
		],
	};

	it("is valid without the block", () => {
		const m = parseMapManifest(base);
		expect(m).not.toBeNull();
		expect(m?.terrain).toBeUndefined();
	});

	it("accepts a well-formed block", () => {
		const block = info({ sha256: "AB".repeat(32) });
		const m = parseMapManifest({ ...base, terrain: block });
		expect(m?.terrain?.width).toBe(4);
		expect(m?.terrain?.sha256).toBe("ab".repeat(32));
	});

	it("rejects every malformed field", () => {
		const bad: Array<Partial<Record<keyof MapTerrainInfo, unknown>>> = [
			{ file: "terrain/other.bin" },
			{ file: "../heights.bin" },
			{ width: 1.5 },
			{ width: 1 },
			{ height: "3" },
			{ originPx: [1] },
			{ originPx: [1, "2"] },
			{ pxPerSample: 0 },
			{ phasePx: null },
			{ hMin: "0" },
			{ hMax: -1 },
			{ seaLevel: NaN },
			{ fill: [1] },
			{ fill: [1, 70000] },
			{ bytes: 25 },
			{ sha256: "abc" },
			{ sha256: 5 },
		];
		for (const over of bad) {
			expect(parseMapManifest({ ...base, terrain: { ...info(), ...over } }), JSON.stringify(over)).toBeNull();
		}
		expect(parseMapManifest({ ...base, terrain: "yes" })).toBeNull();
		expect(parseMapManifest({ ...base, terrain: null })).toBeNull();
	});
});

describe("packed heights (heights.v2.bin)", () => {
	const deflate = (b: Uint8Array) => new Uint8Array(zlibMod.deflateSync(b));
	const roundTrip = async (data: Uint16Array, w: number, h: number) => {
		const packed = encodeHeightsV2(data, w, h, deflate);
		const out = await decodeHeightsV2(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength) as ArrayBuffer, w, h);
		expect(out).not.toBeNull();
		expect(Array.from(out!)).toEqual(Array.from(data));
		return packed;
	};
	const pseudo = (n: number) => {
		let s = 12345;
		return Uint16Array.from({ length: n }, () => ((s = (s * 1103515245 + 12345) >>> 0), s >>> 16));
	};

	it("round-trips edges and wrap-around values", async () => {
		await roundTrip(Uint16Array.from([0, 65535, 0, 65535, 1, 65534, 32768, 32767, 0, 0, 65535, 65535]), 4, 3);
		await roundTrip(pseudo(7 * 5), 7, 5);
		await roundTrip(pseudo(2561 * 3), 2561, 3);
	});

	it("round-trips 1 x N, N x 1 and 1 x 1 grids", async () => {
		await roundTrip(pseudo(9), 1, 9);
		await roundTrip(pseudo(9), 9, 1);
		await roundTrip(Uint16Array.from([4242]), 1, 1);
	});

	it("refuses a bad magic, version, predictor, size or length", async () => {
		const data = pseudo(12);
		const good = encodeHeightsV2(data, 4, 3, deflate);
		const tryBytes = (mut: (b: Uint8Array, dv: DataView) => void, w = 4, h = 3) => {
			const b = good.slice();
			mut(b, new DataView(b.buffer));
			return decodeHeightsV2(b.buffer as ArrayBuffer, w, h);
		};
		expect(await tryBytes((b) => (b[0] ^= 1))).toBeNull();
		expect(await tryBytes((_, dv) => dv.setUint16(4, 1, true))).toBeNull();
		expect(await tryBytes((_, dv) => dv.setUint16(6, 9, true))).toBeNull();
		expect(await tryBytes((_, dv) => dv.setUint32(16, 99, true))).toBeNull();
		expect(await tryBytes(() => {}, 3, 4)).toBeNull();
		expect(await decodeHeightsV2(good.slice(0, 10).buffer as ArrayBuffer, 4, 3)).toBeNull();
		expect(await decodeHeightsV2(good.slice(0, good.length - 6).buffer as ArrayBuffer, 4, 3)).toBeNull();
	});

	it("loadTerrain unpacks a packed file and rejects a corrupt one", async () => {
		const packed = encodeHeightsV2(GRID, 4, 3, deflate);
		const sha = createHash("sha256").update(Buffer.from(GRID.buffer)).digest("hex");
		const i = info({ sha256: sha });
		const urlFor = (p: string, r: string) => `bdomap://${p}?r=${r}`;
		const reply = (b: Uint8Array) => (async () => ({ ok: true, arrayBuffer: async () => b.slice().buffer })) as unknown as typeof fetch;
		const t = await loadTerrain({ revision: "r1", terrain: i }, urlFor, reply(packed));
		expect(Array.from(t!.data)).toEqual(Array.from(GRID));
		const bad = packed.slice();
		bad[bad.length - 1] ^= 1;
		expect(await loadTerrain({ revision: "r1", terrain: i }, urlFor, reply(bad))).toBeNull();
		expect(await loadTerrain({ revision: "r1", terrain: { ...i, sha256: "0".repeat(64) } }, urlFor, reply(packed))).toBeNull();
	});

	// The real shipped file against the raw one (a gitignored build output; skipped when absent).
	const shipped = "../scripts/.cache/map-ship/terrain/heights.v2.bin";
	const rawFile = "../scripts/.cache/heights-raw-reference.bin";
	it.skipIf(!existsSync(shipped) || !existsSync(rawFile))("the real file decodes to the raw file's bytes", async () => {
		const p = readFileSync(shipped);
		const grid = await decodeHeightsV2(p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer, 2561, 2177);
		expect(grid).not.toBeNull();
		const sha = createHash("sha256").update(Buffer.from(grid!.buffer)).digest("hex");
		expect(sha).toBe(createHash("sha256").update(readFileSync(rawFile)).digest("hex"));
		expect(sha.startsWith("96b973244aa7c9ed")).toBe(true);
	});
});
