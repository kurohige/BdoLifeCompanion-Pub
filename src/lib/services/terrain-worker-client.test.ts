import { afterEach, describe, expect, it, vi } from "vitest";
import { deflateSync } from "node:zlib";
import type { MapManifest, MapTerrainInfo } from "$lib/models/world-map";
import { encodeHeightsV2, sha256Hex } from "./terrain";
import type { PreparedTerrain } from "./terrain-prep";
import { loadPreparedTerrain, type TerrainWorkerRequest } from "./terrain-worker-client";

class FakeWorker {
	static instances: FakeWorker[] = [];
	onmessage: ((ev: { data: PreparedTerrain | null }) => void) | null = null;
	onerror: ((ev: { message: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminate = vi.fn();
	postMessage = vi.fn<Worker["postMessage"]>();
	constructor() {
		FakeWorker.instances.push(this);
	}
}

const grid = Uint16Array.from([500, 300, 500, 500, 100, 500, 500, 500, 500]);
const info: MapTerrainInfo = {
	file: "terrain/heights.v2.bin", width: 3, height: 3, originPx: [0, 0], phasePx: [0, 0],
	pxPerSample: 4, hMin: 0, hMax: 65535, seaLevel: 100, fill: [5, 100],
	bytes: grid.byteLength, sha256: "",
};
const manifest: MapManifest = {
	schema: "bdolc.map", version: 1, revision: "r", attribution: [], terrain: info,
	sources: [{
		id: "world", bounds: null, terrain: true, levels: [],
		transform: { left: 0, right: 1, bottom: 0, top: 1, worldPerSector: 100, pxPerSector: 50, imageWidth: 50, imageHeight: 50 },
	}],
};
const packed = encodeHeightsV2(grid, 3, 3, deflateSync).buffer as ArrayBuffer;

afterEach(() => {
	FakeWorker.instances.length = 0;
	vi.unstubAllGlobals();
});

async function start(source = manifest) {
	vi.stubGlobal("Worker", FakeWorker);
	const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => packed }));
	vi.stubGlobal("fetch", fetch);
	const controller = new AbortController();
	const result = loadPreparedTerrain(source, (file, rev) => `${file}?r=${rev}`, controller.signal);
	await vi.waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
	return { controller, result, worker: FakeWorker.instances[0], fetch };
}

describe("terrain worker", () => {
	it("fetches with cancellation, transfers the packed heights and terminates on result", async () => {
		const reactiveInfo = new Proxy({ ...info, originPx: new Proxy(info.originPx, {}) }, {});
		const { controller, fetch, result, worker } = await start({ ...manifest, terrain: reactiveInfo });
		expect(fetch).toHaveBeenCalledWith(`${info.file}?r=r`, { signal: controller.signal });
		expect(worker.postMessage).toHaveBeenCalledWith({ info, packed, worldPerMapPx: 2 }, [packed]);
		expect(() => structuredClone(worker.postMessage.mock.calls[0][0])).not.toThrow();
		worker.onmessage!({ data: null });
		await expect(result).resolves.toBeNull();
		expect(worker.terminate).toHaveBeenCalledOnce();
		controller.abort();
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("terminates and settles on close before the heights are ready", async () => {
		const { controller, result, worker } = await start();
		controller.abort();
		await expect(result).resolves.toBeNull();
		expect(worker.onmessage).toBeNull();
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("terminates and rejects on a worker failure so the view can fall back to 2D", async () => {
		const { result, worker } = await start();
		const failure = expect(result).rejects.toThrow("Terrain worker failed");
		worker.onerror!({ message: "" });
		await failure;
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("decodes, prepares and transfers the resulting grid from the worker", async () => {
		const scope = { onmessage: (_: { data: TerrainWorkerRequest }) => {}, postMessage: vi.fn() };
		vi.stubGlobal("self", scope);
		await import("./terrain-prep.worker");
		const checkedInfo = { ...info, sha256: await sha256Hex(grid.buffer) };
		scope.onmessage({ data: { info: checkedInfo, packed, worldPerMapPx: 2 } });
		await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalledOnce());
		const [prepared, transfer] = scope.postMessage.mock.calls[0];
		expect(prepared).toMatchObject({ holes: 1, holeSamples: 1, lowered: 0, maxSample: 500 });
		expect(prepared.terrain.data[4]).toBe(300);
		expect(transfer).toEqual([prepared.terrain.data.buffer]);
	});
});
