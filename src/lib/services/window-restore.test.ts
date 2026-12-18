/** The main window comes back at the size and place it was saved with. */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/window", () => {
	class Size { constructor(public width: number, public height: number) {} }
	class PhysicalPosition { constructor(public x: number, public y: number) {} }
	return {
		getCurrentWindow: vi.fn(),
		LogicalSize: class LogicalSize extends Size { logical = true; },
		PhysicalSize: class PhysicalSize extends Size {},
		PhysicalPosition,
		// The main monitor at 125 %, a second one above it at 100 %.
		availableMonitors: async () => [
			{ scaleFactor: 1.25, position: { x: 0, y: 0 }, size: { width: 3440, height: 1440 } },
			{ scaleFactor: 1, position: { x: 327, y: -1440 }, size: { width: 2560, height: 1440 } },
		],
	};
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => 1 }));
vi.mock("$lib/stores/settings", () => ({ settingsStore: { subscribe: () => () => undefined } }));
vi.mock("./app-exit", () => ({ shutdownApp: vi.fn() }));

import { restoreWindow } from "./window-mode";
import { viewModeStore } from "$lib/stores/view-mode";
import { get } from "svelte/store";

/** A window that does what Windows does: moving to a monitor with another scaling keeps the logical size. */
function fakeWindow() {
	const w = { width: 700, height: 850, x: 100, y: 100, scale: 1.25 };
	const win = {
		setMinSize: async () => undefined,
		setSize: async (s: { width: number; height: number; logical?: boolean }) => {
			const f = s.logical ? w.scale : 1;
			w.width = Math.round(s.width * f);
			w.height = Math.round(s.height * f);
		},
		setPosition: async (p: { x: number; y: number }) => {
			const scale = p.y < 0 ? 1 : 1.25;
			w.width = Math.round((w.width / w.scale) * scale);
			w.height = Math.round((w.height / w.scale) * scale);
			Object.assign(w, p, { scale });
		},
	};
	return { w, win: win as unknown as Parameters<typeof restoreWindow>[0] };
}

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));

describe("restoreWindow", () => {
	it("keeps the size on a monitor with another scaling", async () => {
		const { w, win } = fakeWindow();
		await restoreWindow(win, { width: 1195, height: 952, x: 1441, y: -1202, view_mode: "full" });
		expect(w).toMatchObject({ width: 1195, height: 952, x: 1441, y: -1202 });
		expect(get(viewModeStore)).toBe("full");
	});

	it("keeps the size on the main monitor", async () => {
		const { w, win } = fakeWindow();
		await restoreWindow(win, { width: 1195, height: 952, x: 200, y: 50, view_mode: "full" });
		expect(w).toMatchObject({ width: 1195, height: 952, x: 200, y: 50 });
	});

	it("keeps the size, not the place, when that monitor is gone", async () => {
		const { w, win } = fakeWindow();
		await restoreWindow(win, { width: 1195, height: 952, x: 9000, y: 50, view_mode: "full" });
		expect(w).toMatchObject({ width: 1195, height: 952, x: 100, y: 100 });
	});

	it("gives a widget its own size for the monitor it lands on", async () => {
		const { w, win } = fakeWindow();
		await restoreWindow(win, { width: 1195, height: 952, x: 1441, y: -1202, view_mode: "mini" });
		const onSecond = { width: w.width, height: w.height };
		await restoreWindow(win, { width: 1195, height: 952, x: 200, y: 50, view_mode: "mini" });
		expect(w.width / onSecond.width).toBeCloseTo(1.25, 1);
		expect(get(viewModeStore)).toBe("mini");
	});
});
