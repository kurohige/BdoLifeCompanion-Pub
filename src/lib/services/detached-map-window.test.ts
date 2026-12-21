import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import type { Monitor } from "@tauri-apps/api/window";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Snapshot } from "$lib/models/detached-map";
import { createDetachedMapWindow } from "./detached-map-window";
import type { ChildMapMessage, MapTransfer } from "./detached-map-events";

const tauri = vi.hoisted(() => {
	let reply: ((e: { payload: ChildMapMessage }) => void) | undefined;
	const unlisten = vi.fn();
	const listen = vi.fn(async (_event, handler) => {
		reply = handler;
		return () => { reply = undefined; unlisten(); };
	});
	const windows: FakeWindow[] = [];
	const monitors = vi.fn<() => Promise<Monitor[]>>();

	class FakeWindow {
		events = new Map<string, () => void>();
		removed = vi.fn();
		emitTo = vi.fn(async (_target, _event, _transfer: MapTransfer) => {});
		destroy = vi.fn(async () => {});
		isMinimized = vi.fn(async () => false);
		isMaximized = vi.fn(async () => false);
		outerPosition = vi.fn(async () => ({ x: 0, y: 0 }));
		innerSize = vi.fn(async () => ({ width: 900, height: 640 }));
		onMoved = vi.fn((handler: () => void) => this.once("moved", handler));
		onResized = vi.fn((handler: () => void) => this.once("resized", handler));
		setPosition = vi.fn(async (_position: PhysicalPosition) => {});
		setSize = vi.fn(async (_size: PhysicalSize) => {});
		unminimize = vi.fn(async () => {});
		setFocus = vi.fn(async () => {});

		constructor() {
			expect(reply).toBeTypeOf("function");
			windows.push(this);
		}

		async once(event: string, handler: () => void) {
			this.events.set(event, handler);
			return () => { this.events.delete(event); this.removed(); };
		}
	}

	return { listen, unlisten, windows, monitors, FakeWindow, receive: (payload: ChildMapMessage) => reply?.({ payload }) };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ WebviewWindow: tauri.FakeWindow }));
vi.mock("@tauri-apps/api/window", () => ({ availableMonitors: tauri.monitors }));

function monitor(x: number, y: number, width: number, height: number, scaleFactor: number): Monitor {
	return {
		name: null,
		position: new PhysicalPosition(x, y),
		size: new PhysicalSize(width, height),
		scaleFactor,
		workArea: { position: new PhysicalPosition(x, y), size: new PhysicalSize(width, height - 48) },
	};
}

const primary = monitor(0, 0, 1920, 1080, 1);
const portrait = monitor(-1080, -180, 1080, 1920, 1.5);
const above = monitor(0, -1440, 2560, 1440, 1.25);

function fixture() {
	const hooks = {
		scene: (kind: Snapshot["scene"]["kind"]): Snapshot["scene"] => kind === "routes"
			? {
					kind, route: [], draft: [], routeMode: "trade", command: null,
					markers: [{ id: "A", name: "A", x: 0, y: 0, tier: 1, region: "inner", count: 0, isLast: false, isOpen: false, isCustom: false }],
				}
			: { kind, fishId: null, zoneKey: null, hoverZone: null },
		can3d: () => true,
		zoneKeys: () => new Set(["zone"]),
		selection: vi.fn(),
		mode: vi.fn(),
		consumedCommand: () => 0,
		commandHandled: vi.fn(),
		error: vi.fn(),
		title: () => "Map",
	};
	return { ...createDetachedMapWindow(hooks), hooks };
}

async function settle() {
	// Flush tick, queued events and lifetime finalizers without advancing the timeouts.
	await vi.advanceTimersByTimeAsync(0);
}

async function openReady(map: ReturnType<typeof fixture>, boot = "1") {
	await map.open("routes", "2d");
	const win = tauri.windows.at(-1)!;
	win.events.get("tauri://created")?.();
	tauri.receive({ type: "ready", boot });
	await settle();
	return win;
}

async function dockReady(map: ReturnType<typeof fixture>, session = "1") {
	map.dock();
	await settle();
	tauri.receive({ type: "stopped", session });
	await settle();
	expect(get(map.session).active).toBeNull();
}

describe("detached map window", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		tauri.windows.length = 0;
		vi.clearAllMocks();
		tauri.monitors.mockResolvedValue([primary]);
	});

	afterEach(() => vi.useRealTimers());

	it("sends an idle preference independently of revisions and carries it through docking", async () => {
		const map = fixture();
		map.setTheme("dark");
		const win = await openReady(map);
		expect(win.emitTo.mock.calls[0][2]).toMatchObject({
			type: "snapshot", appearance: { preference: "dark", sequence: 1 },
		});
		const original = get(map.session);
		map.setTheme("system");
		map.setTheme("system");
		await settle();
		expect(win.emitTo).toHaveBeenCalledTimes(2);
		expect(win.emitTo.mock.calls[1][2]).toEqual({
			type: "theme", session: "1", appearance: { preference: "system", sequence: 2 },
		});
		expect(get(map.session)).toBe(original);
		const camera = { kind: "2d", x: 2, y: 3, zoom: 4 } as const;
		tauri.receive({ type: "reply", reply: { session: "1", action: { type: "camera", camera, sequence: 1, revision: 1 } } });
		await dockReady(map);
		expect(get(map.session).cameras.routes?.["2d"]).toEqual(camera);
		await map.open("fishing", "3d");
		const next = tauri.windows.at(-1)!;
		next.events.get("tauri://created")?.();
		tauri.receive({ type: "ready", boot: "2" });
		await settle();
		expect(next.emitTo.mock.calls[0][2]).toMatchObject({
			type: "snapshot", snapshot: { mode: "3d", scene: { kind: "fishing" } },
			appearance: { preference: "system", sequence: 2 },
		});
		map.setTheme("parchment");
		await settle();
		expect(next.emitTo.mock.calls[1][2]).toMatchObject({ type: "theme", session: "2" });
		await map.shutdown();
	});

	it("waits for ready and releases inline before sending the first snapshot", async () => {
		const map = fixture();
		await map.open("routes", "2d");
		const win = tauri.windows[0];
		win.events.get("tauri://created")?.();
		expect(get(map.released)).toBeNull();
		await map.open("routes", "2d");
		expect(tauri.windows).toHaveLength(1);
		expect(win.setFocus).not.toHaveBeenCalled();
		expect(win.emitTo).not.toHaveBeenCalled();
		win.emitTo.mockImplementation(async () => { expect(get(map.released)).toBe("routes"); });
		tauri.receive({ type: "ready", boot: "stale" });
		await settle();
		expect(win.emitTo).not.toHaveBeenCalled();
		tauri.receive({ type: "ready", boot: "1" });
		await settle();
		expect(win.emitTo).toHaveBeenCalledTimes(1);
		expect(win.emitTo.mock.calls[0][2]).toMatchObject({ type: "snapshot", snapshot: { session: "1", revision: 1 } });
		await map.shutdown();
	});

	it("orders intent captured by the child and ignores duplicate and stale clicks", async () => {
		const map = fixture();
		await openReady(map);
		const click = { type: "island", sequence: 2, id: "A", intent: "plan" } as const;
		const mode = { type: "route-mode", sequence: 1, mode: "plan" } as const;
		tauri.receive({ type: "reply", reply: { session: "1", action: click } });
		expect(map.hooks.selection).not.toHaveBeenCalled();
		tauri.receive({ type: "reply", reply: { session: "2", action: mode } });
		expect(map.hooks.selection).not.toHaveBeenCalled();
		tauri.receive({ type: "reply", reply: { session: "1", action: mode } });
		tauri.receive({ type: "reply", reply: { session: "1", action: click } });
		expect(map.hooks.selection.mock.calls).toEqual([[mode], [click]]);
		await map.shutdown();
	});

	it("reuses the window after stopping the old renderer and retains the final camera", async () => {
		const map = fixture();
		const win = await openReady(map);
		await map.open("routes", "2d");
		expect(win.setFocus).toHaveBeenCalledTimes(1);
		await map.open("fishing", "2d");
		await settle();
		expect(get(map.released)).toBe("routes");
		expect(win.emitTo.mock.calls.at(-1)?.[2]).toEqual({ type: "stop", session: "1" });
		tauri.receive({ type: "reply", reply: { session: "1", action: { type: "command-handled", sequence: 4 } } });
		expect(map.hooks.commandHandled).toHaveBeenCalledWith(4);
		const camera = { kind: "2d", x: 2, y: 3, zoom: 4 } as const;
		tauri.receive({ type: "reply", reply: { session: "1", action: { type: "camera", camera, sequence: 1, revision: 1 } } });
		tauri.receive({ type: "stopped", session: "1" });
		await settle();
		expect(get(map.released)).toBe("fishing");
		expect(get(map.session).cameras.routes?.["2d"]).toEqual(camera);
		expect(win.emitTo.mock.calls.at(-1)?.[2]).toMatchObject({ type: "snapshot", snapshot: { session: "2", revision: 1 } });
		expect(tauri.windows).toHaveLength(1);
		await map.shutdown();
	});

	it("switches the current child to 2D after a terrain failure", async () => {
		const map = fixture();
		await map.open("routes", "3d");
		const win = tauri.windows[0];
		win.events.get("tauri://created")?.();
		tauri.receive({ type: "ready", boot: "1" });
		await settle();
		tauri.receive({ type: "reply", reply: { session: "2", action: { type: "terrain-failed" } } });
		expect(map.hooks.mode).not.toHaveBeenCalled();
		tauri.receive({ type: "reply", reply: { session: "1", action: { type: "terrain-failed" } } });
		await settle();
		expect(map.hooks.mode).toHaveBeenCalledWith("routes", "2d");
		expect(win.emitTo.mock.calls.at(-1)?.[2]).toMatchObject({
			type: "snapshot", snapshot: { mode: "2d", session: "1", revision: 2 },
		});
		expect(get(map.released)).toBe("routes");
		await map.shutdown();
	});

	it("cancels while creating and destroys a window that finishes creating late", async () => {
		const map = fixture();
		await map.open("routes", "2d");
		const win = tauri.windows[0];
		map.dock();
		await settle();
		expect(get(map.session).active).toBeNull();
		expect(tauri.unlisten).toHaveBeenCalledTimes(1);
		win.events.get("tauri://created")?.();
		await settle();
		expect(win.destroy).toHaveBeenCalled();
		expect(win.events.size).toBe(0);
		expect(map.hooks.error).not.toHaveBeenCalled();
	});

	it("recovers on startup timeout or unexpected destruction, and cleans up on shutdown", async () => {
		const map = fixture();
		await map.open("routes", "2d");
		tauri.windows[0].events.get("tauri://created")?.();
		await vi.advanceTimersByTimeAsync(8000);
		expect(get(map.released)).toBeNull();
		expect(map.hooks.error).toHaveBeenCalledTimes(1);
		await map.open("routes", "2d");
		tauri.windows[1].events.get("tauri://created")?.();
		tauri.receive({ type: "ready", boot: "2" });
		await settle();
		tauri.windows[1].events.get("tauri://destroyed")?.();
		await settle();
		expect(get(map.released)).toBeNull();
		expect(map.hooks.error).toHaveBeenCalledTimes(2);
		await map.open("routes", "2d");
		tauri.windows[2].events.get("tauri://created")?.();
		await map.shutdown();
		expect(tauri.unlisten).toHaveBeenCalledTimes(3);
		expect(tauri.windows[2].destroy).toHaveBeenCalledTimes(1);
		expect(map.hooks.error).toHaveBeenCalledTimes(2);
	});
	it.each([
		{ name: "portrait monitor to the left", secondary: portrait, x: -950, y: 120, finalX: -950, finalY: 120 },
		{ name: "monitor above", secondary: above, x: 250, y: -640, finalX: 250, finalY: -788 },
	])("restores physical bounds on a $name after docking", async ({ secondary, x, y, finalX, finalY }) => {
		const map = fixture();
		tauri.monitors.mockResolvedValue([primary, secondary]);
		const first = await openReady(map);
		first.outerPosition.mockResolvedValue({ x, y });
		first.innerSize.mockResolvedValue({ width: 900, height: 740 });
		await dockReady(map);
		const second = await openReady(map, "2");
		expect(second.setPosition).toHaveBeenCalledExactlyOnceWith(new PhysicalPosition(finalX, finalY));
		expect(second.setSize).toHaveBeenCalledExactlyOnceWith(new PhysicalSize(900, 740));
		await map.shutdown();
	});

	it.each(["minimized", "maximized"] as const)("keeps the previous normal bounds while %s", async (visibility) => {
		const map = fixture();
		tauri.monitors.mockResolvedValue([primary, portrait]);
		const first = await openReady(map);
		first.outerPosition.mockResolvedValue({ x: -950, y: 120 });
		first.innerSize.mockResolvedValue({ width: 850, height: 900 });
		first.events.get("moved")?.();
		await settle();
		first.outerPosition.mockClear();
		first.innerSize.mockClear();

		if (visibility === "minimized") {
			first.isMinimized.mockResolvedValue(true);
			first.outerPosition.mockResolvedValue({ x: -32000, y: -32000 });
		} else {
			first.isMaximized.mockResolvedValue(true);
			first.outerPosition.mockResolvedValue({ x: -1080, y: -180 });
		}
		first.events.get("resized")?.();
		await dockReady(map);
		expect(first.outerPosition).not.toHaveBeenCalled();
		expect(first.innerSize).not.toHaveBeenCalled();

		const second = await openReady(map, "2");
		expect(second.setPosition).toHaveBeenCalledExactlyOnceWith(new PhysicalPosition(-950, 120));
		expect(second.setSize).toHaveBeenCalledExactlyOnceWith(new PhysicalSize(850, 900));
		await map.shutdown();
	});

	it("keeps the default centered bounds if the saved monitor was removed", async () => {
		const map = fixture();
		tauri.monitors.mockResolvedValue([primary, portrait]);
		const first = await openReady(map);
		first.outerPosition.mockResolvedValue({ x: -950, y: 120 });
		await dockReady(map);
		tauri.monitors.mockResolvedValue([primary]);
		const second = await openReady(map, "2");
		expect(tauri.monitors).toHaveBeenCalledTimes(1);
		expect(second.setPosition).not.toHaveBeenCalled();
		expect(second.setSize).not.toHaveBeenCalled();
		expect(get(map.released)).toBe("routes");
		await map.shutdown();
	});

	it("removes all native and reply listeners on shutdown and rejects reopening", async () => {
		const map = fixture();
		const win = await openReady(map);
		expect([...win.events.keys()]).toEqual(["tauri://destroyed", "moved", "resized"]);
		await map.shutdown();
		expect(win.events.size).toBe(0);
		expect(tauri.unlisten).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
		expect(get(map.session).active).toBeNull();
		expect(get(map.released)).toBeNull();

		tauri.receive({ type: "reply", reply: { session: "1", action: { type: "route-mode", sequence: 1, mode: "plan" } } });
		await map.open("routes", "2d");
		expect(map.hooks.selection).not.toHaveBeenCalled();
		expect(tauri.windows).toHaveLength(1);
	});

});
