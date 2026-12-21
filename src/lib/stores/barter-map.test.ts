/**
 * Map data store: absent, broken and valid cases, once per session. `fetch` is mocked and
 * the numbers are made up.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("@tauri-apps/api/core", () => ({
	convertFileSrc: (path: string, scheme: string) => `http://${scheme}.localhost/${path}`,
}));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const diagLog = vi.fn();
vi.mock("$lib/services/loot-diagnostic", () => ({ diagLog: (...a: unknown[]) => diagLog(...a) }));
vi.mock("$lib/paraglide/messages", () => ({
	m: { bartering_map_damaged_toast: () => "damaged" },
}));

import { loadMapData, mapDataStore, mapDataLoadingStore, resetMapDataForTests } from "./barter-map";

const MANIFEST = {
	schema: "bdolc.map",
	version: 1,
	revision: "r9",
	attribution: ["Alpha"],
	sources: [
		{
			id: "a",
			transform: { left: -1, right: 1, bottom: -1, top: 1, worldPerSector: 10, pxPerSector: 2, imageWidth: 4, imageHeight: 4 },
			bounds: null,
			terrain: false,
			levels: [
				{ id: "1", mapPxPerTile: 2, imagePx: 8, cols: 4, rows: 4 },
				{ id: "3", mapPxPerTile: 8, imagePx: 2, cols: 2, rows: 2 },
			],
		},
	],
};
const POSITIONS = {
	schema: "bdolc.barter-positions",
	version: 1,
	generatedAt: "t",
	islands: { one: { x: 1, z: 2, src: "a" } },
};

type Files = Record<string, unknown | "missing">;

function serve(files: Files) {
	const calls: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (target: string) => {
			calls.push(target);
			const path = target.replace("http://bdomap.localhost/", "").split("?")[0];
			const f = files[path];
			if (f === undefined || f === "missing") return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true,
				status: 200,
				json: async () => {
					if (f === "not-json") throw new SyntaxError("bad");
					return f;
				},
			};
		}),
	);
	return calls;
}

const TILES = { "tiles/3/0_0.webp": 1, "tiles/3/0_1.webp": 1, "tiles/3/1_0.webp": 1, "tiles/3/1_1.webp": 1 };

beforeEach(() => {
	showToast.mockReset();
	diagLog.mockReset();
	resetMapDataForTests();
});

describe("loadMapData", () => {
	it("loads a valid map and probes only the coarsest level", async () => {
		const calls = serve({ "manifest.json": MANIFEST, "barter-positions.json": POSITIONS, ...TILES });
		const r = await loadMapData();
		expect(r?.manifest.revision).toBe("r9");
		expect(get(mapDataStore)).toBe(r);
		expect(get(mapDataLoadingStore)).toBe(false);
		expect(calls.filter((c) => c.includes("/tiles/"))).toHaveLength(4);
		expect(calls.some((c) => c.includes("tiles/1/"))).toBe(false);
		expect(calls.find((c) => c.includes("barter-positions"))).toContain("?r=r9");
		expect(showToast).not.toHaveBeenCalled();
	});

	it("stays null with no toast and no log line when there is no map folder", async () => {
		serve({});
		expect(await loadMapData()).toBeNull();
		expect(get(mapDataStore)).toBeNull();
		expect(showToast).not.toHaveBeenCalled();
		expect(diagLog).not.toHaveBeenCalled();
	});

	it("treats a network failure on the manifest as absent", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
		expect(await loadMapData()).toBeNull();
		expect(showToast).not.toHaveBeenCalled();
	});

	const brokenCases: Array<[string, Files]> = [
		["manifest is not JSON", { "manifest.json": "not-json" }],
		["manifest fails validation", { "manifest.json": { ...MANIFEST, version: 2 } }],
		["positions missing", { "manifest.json": MANIFEST }],
		["positions fail validation", { "manifest.json": MANIFEST, "barter-positions.json": { ...POSITIONS, schema: "x" } }],
		["positions place nothing", { "manifest.json": MANIFEST, "barter-positions.json": { ...POSITIONS, islands: {} } }],
		["a coarse tile missing", { "manifest.json": MANIFEST, "barter-positions.json": POSITIONS, ...TILES, "tiles/3/1_1.webp": "missing" }],
	];
	for (const [label, files] of brokenCases) {
		it(`gives null, one toast and a log line when ${label}`, async () => {
			serve(files);
			expect(await loadMapData()).toBeNull();
			expect(get(mapDataStore)).toBeNull();
			expect(showToast).toHaveBeenCalledTimes(1);
			expect(showToast.mock.calls[0][0]).toBe("damaged");
			expect(diagLog).toHaveBeenCalledTimes(1);
			expect(get(mapDataLoadingStore)).toBe(false);
		});
	}

	it("loads once per session", async () => {
		const calls = serve({ "manifest.json": MANIFEST, "barter-positions.json": POSITIONS, ...TILES });
		const a = loadMapData();
		const b = loadMapData();
		expect(await a).toBe(await b);
		await loadMapData();
		expect(calls.filter((c) => c.includes("manifest.json"))).toHaveLength(1);
	});

	it("does not toast again for a broken map on a second call", async () => {
		serve({ "manifest.json": MANIFEST });
		await loadMapData();
		await loadMapData();
		expect(showToast).toHaveBeenCalledTimes(1);
	});
});
