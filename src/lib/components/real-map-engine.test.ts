import { afterEach, expect, it, vi } from "vitest";
import { createRealMap, type RealMapOptions } from "./real-map-engine.svelte";

vi.mock("./IslandNode.svelte", () => ({ default: {} }));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("fits an enlarged world like a fresh mount without an animated minimum zoom overriding it", () => {
	vi.useFakeTimers();
	let resize!: () => void;
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: () => void) { resize = callback; }
		observe() {}
		disconnect() {}
	});
	const el = {
		clientWidth: 450, clientHeight: 500,
		classList: { add: vi.fn() }, style: { setProperty: vi.fn() },
		addEventListener: vi.fn(), removeEventListener: vi.fn(),
	};
	const fitted = () => el.clientWidth === 800 ? -3.75 : -4.75;
	let zoom = NaN;
	const map = {
		getZoom: () => zoom, getBoundsZoom: fitted,
		setZoom(value: number, options: { animate: boolean }) {
			expect(options.animate).toBe(false);
			zoom = value;
		},
		setMinZoom(value: number) {
			// Leaflet automatically starts a zoom here if the current view is below the floor.
			if (zoom < value) setTimeout(() => { zoom = value; }, 250);
		},
		fitBounds() { zoom = fitted(); },
		invalidateSize: vi.fn(), on: vi.fn(), remove: vi.fn(),
	};
	const L = { map: () => map, CRS: {}, point: vi.fn(), latLng: vi.fn(), latLngBounds: vi.fn() };
	const engine = createRealMap(L as unknown as typeof import("leaflet"), el as unknown as HTMLElement, {
		manifest: { sources: [{ levels: [] }] } as unknown as RealMapOptions["manifest"],
		devicePixelRatio: 1, tileUrl: () => "", onSelect: vi.fn(), onPaneClick: vi.fn(),
	});
	engine.setAllPoints([{ x: 0, y: 0 }, { x: 10000, y: 4000 }], true);
	el.clientWidth = 800;
	resize();
	vi.advanceTimersByTime(500);
	expect(zoom).toBe(fitted());
	engine.destroy();
});

it("removes a 2D map immediately without letting a pending zoom finish on the removed pane", () => {
	vi.useFakeTimers();
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
	const finishZoom = vi.fn();
	const map = {
		getZoom: () => 0,
		on: vi.fn(),
		remove: vi.fn(),
		_animatingZoom: false,
		fitBounds(_bounds: unknown, options: { animate: boolean }) {
			// Leaflet 1.9.4 schedules this fallback even when no transitionend arrives.
			this._animatingZoom = options.animate;
			setTimeout(() => {
				if (this._animatingZoom) finishZoom();
			}, 250);
		},
	};
	const L = { map: () => map, CRS: {}, latLng: vi.fn(), latLngBounds: vi.fn() };
	const el = {
		classList: { add: vi.fn() }, style: { setProperty: vi.fn() },
		addEventListener: vi.fn(), removeEventListener: vi.fn(),
	};
	const engine = createRealMap(L as unknown as typeof import("leaflet"), el as unknown as HTMLElement, {
		manifest: { sources: [{ levels: [] }] } as unknown as RealMapOptions["manifest"],
		devicePixelRatio: 1, tileUrl: () => "", onSelect: vi.fn(), onPaneClick: vi.fn(),
	});

	engine.fitRect([0, 0, 100, 100]);
	vi.advanceTimersByTime(80);
	expect(map._animatingZoom).toBe(true);
	engine.destroy();
	expect(map.remove).toHaveBeenCalledOnce();
	vi.advanceTimersByTime(250);
	expect(finishZoom).not.toHaveBeenCalled();
});
