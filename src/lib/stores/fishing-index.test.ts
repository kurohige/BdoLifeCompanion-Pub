/**
 * The 3D zone index in the fishing store (docs/FISHING_ZONES_TODO.md 4.2): loaded only when asked
 * for, once per session; a bad index gives one toast a session and `null`. The loader is mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
	convertFileSrc: (path: string, scheme: string) => `http://${scheme}.localhost/${path}`,
}));
const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const diagLog = vi.fn();
vi.mock("$lib/services/loot-diagnostic", () => ({ diagLog: (...a: unknown[]) => diagLog(...a) }));
vi.mock("$lib/paraglide/messages", () => ({
	m: { fishing_index_damaged_toast: () => "index damaged", fishing_damaged_toast: () => "damaged" },
}));
const loadFishingIndex = vi.fn();
vi.mock("$lib/services/fishing-load", () => ({
	loadFishingFiles: vi.fn(),
	loadFishingIndex: (...a: unknown[]) => loadFishingIndex(...a),
}));

import type { FishingData } from "$lib/services/fishing-load";
import { failZoneIndex, fishingDataStore, loadZoneIndex, resetFishingForTests } from "./fishing";

const INDEX = { width: 1, height: 1, pxPerTexel: 4, data: new Uint8Array([3]) };

beforeEach(() => {
	resetFishingForTests();
	showToast.mockReset();
	diagLog.mockReset();
	loadFishingIndex.mockReset();
});

describe("loadZoneIndex", () => {
	it("does nothing before the fishing data is loaded", async () => {
		expect(await loadZoneIndex()).toBeNull();
		expect(loadFishingIndex).not.toHaveBeenCalled();
		expect(showToast).not.toHaveBeenCalled();
	});

	it("loads once a session and gives the same index again", async () => {
		fishingDataStore.set({ block: { revision: "r" } } as unknown as FishingData);
		loadFishingIndex.mockResolvedValue({ ok: true, index: INDEX });
		expect(await loadZoneIndex()).toBe(INDEX);
		expect(await loadZoneIndex()).toBe(INDEX);
		expect(loadFishingIndex).toHaveBeenCalledTimes(1);
		expect(showToast).not.toHaveBeenCalled();
	});

	it("a bad index gives null and one toast, however often 3D starts or the GPU refuses it", async () => {
		fishingDataStore.set({ block: { revision: "r" } } as unknown as FishingData);
		loadFishingIndex.mockResolvedValue({ ok: false, reason: "zone-index.bin fails its SHA-256" });
		expect(await loadZoneIndex()).toBeNull();
		expect(await loadZoneIndex()).toBeNull();
		failZoneIndex("the GPU refused it");
		expect(showToast).toHaveBeenCalledTimes(1);
		expect(showToast.mock.calls[0][0]).toBe("index damaged");
		expect(diagLog).toHaveBeenCalledTimes(2);
		expect(String(diagLog.mock.calls[0][1])).toContain("SHA-256");
	});
});
