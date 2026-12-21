import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "$lib/models/detached-map";
import { connectDetachedMap } from "./detached-map-child";
import type { MapTransfer } from "./detached-map-events";

const tauri = vi.hoisted(() => {
	let receive: (event: { payload: MapTransfer }) => void;
	const emitTo = vi.fn(async (_target, _event, _payload) => {});
	const unlisten = vi.fn();
	const listen = vi.fn(async (_event, handler) => {
		receive = handler;
		return unlisten;
	});
	const onCloseRequested = vi.fn(async (_handler) => unlisten);
	return { emitTo, listen, onCloseRequested, unlisten, transfer: (payload: MapTransfer) => receive({ payload }) };
});
vi.mock("@tauri-apps/api/event", () => ({ emitTo: tauri.emitTo, listen: tauri.listen }));
vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({ label: "map", onCloseRequested: tauri.onCloseRequested }),
}));

describe("detached map child", () => {
	it("installs listeners before ready, suppresses replay, and reports final camera before stopped", async () => {
		const child = connectDetachedMap("1");
		await child.start();
		expect(tauri.listen.mock.invocationCallOrder[0]).toBeLessThan(tauri.emitTo.mock.invocationCallOrder[0]);
		expect(tauri.onCloseRequested.mock.invocationCallOrder[0]).toBeLessThan(tauri.emitTo.mock.invocationCallOrder[0]);
		const snapshot: Snapshot = {
			session: "1", revision: 1, mode: "2d", camera: null,
			scene: { kind: "routes", route: [], draft: [], routeMode: "trade", markers: [], command: { kind: "all", seq: 3 } },
		};
		tauri.transfer({ type: "snapshot", snapshot, consumedCommand: 3 });
		expect(get(child.scene)?.scene).toMatchObject({ command: null });
		void child.ordered({ type: "route-mode", mode: "plan" });
		await child.ordered({ type: "island", id: "A", intent: child.routeIntent() });
		expect(tauri.emitTo.mock.calls.slice(-2).map((call) => call[2])).toEqual([
			{ type: "reply", reply: { session: "1", action: { type: "route-mode", mode: "plan", sequence: 1 } } },
			{ type: "reply", reply: { session: "1", action: { type: "island", id: "A", intent: "plan", sequence: 2 } } },
		]);
		const camera = { kind: "2d", x: 1, y: 2, zoom: 3 } as const;
		child.setCameraReader(() => camera);
		tauri.transfer({ type: "stop", session: "1" });
		expect(get(child.scene)).toBeNull();
		await vi.waitFor(() => {
			expect(tauri.emitTo.mock.calls.slice(-2).map((call) => call[2])).toEqual([
				{ type: "reply", reply: { session: "1", action: { type: "camera", camera, sequence: 1, revision: 1 } } },
				{ type: "stopped", session: "1" },
			]);
		});
		tauri.transfer({ type: "snapshot", snapshot: { ...snapshot, revision: 2 }, consumedCommand: 3 });
		expect(get(child.scene)).toBeNull();
		tauri.transfer({ type: "snapshot", snapshot: { ...snapshot, session: "2" }, consumedCommand: 3 });
		tauri.transfer({ type: "stop", session: "2" });
		await vi.waitFor(() => {
			expect(tauri.emitTo.mock.calls.at(-2)?.[2]).toMatchObject({
				reply: { session: "2", action: { type: "camera", camera } },
			});
		});
		child.dispose();
		expect(tauri.unlisten).toHaveBeenCalledTimes(2);
	});

	it("ignores stale appearance changes and never replaces an idle scene to apply a theme", async () => {
		const apply = vi.fn();
		const child = connectDetachedMap("1", undefined, apply);
		await child.start();
		const snapshot: Snapshot = {
			session: "1", revision: 1, mode: "2d", camera: { kind: "2d", x: 2, y: 3, zoom: 4 },
			scene: { kind: "routes", route: [], draft: ["A", "B"], routeMode: "plan", markers: [], command: null },
		};
		const initial = { type: "snapshot", snapshot, consumedCommand: 0, appearance: { preference: "dark", sequence: 1 } } as const;
		tauri.transfer(initial);
		const routes = get(child.scene);
		const change = { type: "theme", session: "1", appearance: { preference: "system", sequence: 2 } } as const;
		tauri.transfer(change);
		tauri.transfer({ ...change, appearance: initial.appearance });
		expect(get(child.scene)).toBe(routes);
		tauri.transfer({ ...initial, snapshot: { ...snapshot, revision: 2 } });
		expect(apply.mock.calls).toEqual([["dark"], ["system"]]);
		tauri.transfer({ type: "stop", session: "1" });
		tauri.transfer({ ...change, appearance: { preference: "dark", sequence: 3 } });
		tauri.transfer({ ...initial, snapshot: {
			...snapshot, session: "2", mode: "3d", camera: null,
			scene: { kind: "fishing", fishId: 8202, zoneKey: "zone", hoverZone: null },
		} });
		const fishing = get(child.scene);
		tauri.transfer(change);
		tauri.transfer({ ...change, session: "2" });
		expect(get(child.scene)).toBe(fishing);
		child.dispose();
		tauri.transfer({ type: "theme", session: "2", appearance: { preference: "dark", sequence: 3 } });
		expect(apply.mock.calls).toEqual([["dark"], ["system"], ["dark"], ["system"]]);
	});
});
