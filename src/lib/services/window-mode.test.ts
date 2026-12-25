import { afterEach, describe, expect, it, vi } from "vitest";
import { LogicalSize, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import type { getCurrentWindow, Monitor } from "@tauri-apps/api/window";

const state = vi.hoisted(() => ({ textScale: 1, onScreen: true, monitor: null as Monitor | null }));
vi.mock("@tauri-apps/api/window", async (original) => ({
	...await original<typeof import("@tauri-apps/api/window")>(),
	currentMonitor: async () => state.monitor,
}));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (command: string) => {
		if (command === "get_text_scale_factor") return state.textScale;
		throw new Error(`Unexpected command ${command}`);
	},
}));
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en", setCurrentLocale: () => undefined }));
vi.mock("./window-bounds", async (original) => ({
	...await original<typeof import("./window-bounds")>(),
	positionIsOnScreen: async () => state.onScreen,
}));
vi.mock("./app-exit", () => ({ shutdownApp: async () => undefined }));

import { restoreWindow } from "./window-mode";

type Win = ReturnType<typeof getCurrentWindow>;

/**
 * Windows creates the window with the main monitor's scaling and changes its
 * physical size by the ratio of the two scalings when it lands on another one.
 */
class FakeWindow {
	position = new PhysicalPosition(78, 78);
	physical = { width: 0, height: 0 };
	constructor(public scale: number, private readonly monitorAt: number) {}
	async setMinSize() {}
	async outerPosition() {
		return this.position;
	}
	async setSize(size: LogicalSize | PhysicalSize) {
		const { width, height } = size instanceof LogicalSize ? size.toPhysical(this.scale) : size;
		this.physical = { width, height };
	}
	async setPosition(position: PhysicalPosition) {
		this.position = position;
		this.land();
	}
	/** The window reaches its monitor. */
	land() {
		const ratio = this.monitorAt / this.scale;
		this.scale = this.monitorAt;
		this.physical = { width: this.physical.width * ratio, height: this.physical.height * ratio };
	}
	get logical() {
		return {
			width: Math.round(this.physical.width / this.scale),
			height: Math.round(this.physical.height / this.scale),
		};
	}
}
const restore = (win: FakeWindow, saved: Parameters<typeof restoreWindow>[1]) => restoreWindow(win as unknown as Win, saved);
// DEFAULT_SETTINGS.window_state: what a first start reads.
const firstRun = { width: 560, height: 620, x: null, y: null, view_mode: "full" };

afterEach(() => {
	state.textScale = 1;
	state.onScreen = true;
	state.monitor = null;
});

describe("restoreWindow", () => {
	it.each([[1, 1], [1.25, 1.25], [1.25, 1], [1, 1.5]])(
		"opens the first time at the design size (main monitor %d, own monitor %d)", async (main, own) => {
			const win = new FakeWindow(main, own);
			await restore(win, firstRun);
			win.land();
			expect(win.logical).toEqual({ width: 560, height: 680 });
		},
	);

	it("makes room for Windows text scaling the first time", async () => {
		state.textScale = 1.27;
		const win = new FakeWindow(1.25, 1);
		await restore(win, firstRun);
		win.land();
		expect(win.logical).toEqual({ width: 711, height: 864 });
	});

	it("keeps the first window above the taskbar of a small laptop screen", async () => {
		// 1920 x 1080 at 150 % with a 72 px taskbar: the design size would be 1020 px tall.
		state.monitor = {
			name: null, scaleFactor: 1.5, position: new PhysicalPosition(0, 0), size: new PhysicalSize(1920, 1080),
			workArea: { position: new PhysicalPosition(0, 0), size: new PhysicalSize(1920, 1008) },
		};
		const win = new FakeWindow(1.5, 1.5);
		await restore(win, firstRun);
		expect(win.physical).toEqual({ width: 840, height: 1008 });
		expect(win.position).toEqual(new PhysicalPosition(78, 0));
	});

	it("leaves the first window where Windows put it when it fits", async () => {
		// A 100 % monitor left of a 125 % main one, both with room to spare.
		state.monitor = {
			name: null, scaleFactor: 1, position: new PhysicalPosition(-1350, -600), size: new PhysicalSize(1350, 2400),
			workArea: { position: new PhysicalPosition(-1350, -600), size: new PhysicalSize(1350, 2340) },
		};
		const win = new FakeWindow(1.25, 1);
		win.position = new PhysicalPosition(-1272, -522);
		await restore(win, firstRun);
		win.land();
		expect(win.logical).toEqual({ width: 560, height: 680 });
		expect(win.position).toEqual(new PhysicalPosition(-1272, -522));
	});

	it("restores a saved window in the same physical pixels on a monitor with another scaling", async () => {
		state.textScale = 1.27;
		const win = new FakeWindow(1.25, 1);
		await restore(win, { width: 900, height: 1000, x: -1500, y: 40, view_mode: "full" });
		expect(win.physical).toEqual({ width: 900, height: 1000 });
		expect(win.position).toEqual(new PhysicalPosition(-1500, 40));
	});
});
