import type { MapManifest, MapTerrainInfo } from "$lib/models/world-map";
import type { PreparedTerrain } from "./terrain-prep";

export interface TerrainWorkerRequest {
	info: MapTerrainInfo;
	packed: ArrayBuffer;
	worldPerMapPx: number;
}

/** Fetch at the view's asset URL, then transfer the packed file for decoding and preparation. */
export async function loadPreparedTerrain(
	manifest: MapManifest,
	fileUrl: (path: string, revision: string) => string,
	signal: AbortSignal,
): Promise<PreparedTerrain | null> {
	const info = manifest.terrain;
	if (!info || signal.aborted) return null;
	const response = await fetch(fileUrl(info.file, manifest.revision), { signal });
	if (!response.ok) return null;
	const packed = await response.arrayBuffer();
	if (signal.aborted) return null;
	const { worldPerSector, pxPerSector } = manifest.sources[0].transform;
	// Props may come from Svelte state. Copy the nested tuples before structured cloning.
	const terrainInfo: MapTerrainInfo = { ...info, originPx: [...info.originPx], phasePx: [...info.phasePx], fill: [...info.fill] };
	const request: TerrainWorkerRequest = { info: terrainInfo, packed, worldPerMapPx: worldPerSector / pxPerSector };
	const worker = new Worker(new URL("./terrain-prep.worker.ts", import.meta.url), { type: "module" });
	return new Promise((resolve, reject) => {
		const cleanup = () => {
			signal.removeEventListener("abort", cancel);
			worker.onmessage = worker.onerror = worker.onmessageerror = null;
			worker.terminate();
		};
		const cancel = () => {
			cleanup();
			resolve(null);
		};
		worker.onmessage = ({ data }: MessageEvent<PreparedTerrain | null>) => {
			cleanup();
			resolve(data);
		};
		worker.onerror = (error) => {
			cleanup();
			reject(new Error(error.message || "Terrain worker failed"));
		};
		worker.onmessageerror = () => {
			cleanup();
			reject(new Error("Terrain worker returned an unreadable result"));
		};
		signal.addEventListener("abort", cancel, { once: true });
		try {
			worker.postMessage(request, [packed]);
		} catch (error) {
			cleanup();
			reject(error);
		}
	});
}
