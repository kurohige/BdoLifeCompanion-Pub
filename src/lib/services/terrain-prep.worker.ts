import { terrainFromPacked } from "./terrain";
import { prepareTerrain, type PreparedTerrain } from "./terrain-prep";
import type { TerrainWorkerRequest } from "./terrain-worker-client";

const worker = self as unknown as {
	onmessage: (event: MessageEvent<TerrainWorkerRequest>) => void;
	postMessage: (result: PreparedTerrain | null, transfer?: Transferable[]) => void;
};

worker.onmessage = ({ data: { info, packed, worldPerMapPx } }) => {
	void (async () => {
		try {
			const terrain = await terrainFromPacked(info, packed);
			if (!terrain) return worker.postMessage(null);
			const prepared = prepareTerrain(terrain, worldPerMapPx);
			worker.postMessage(prepared, [prepared.terrain.data.buffer]);
		} catch {
			worker.postMessage(null);
		}
	})();
};
