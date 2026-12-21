import { afterEach, expect, it, vi } from "vitest";
import { createRealMap, type RealMapOptions } from "./real-map-engine.svelte";

vi.mock("./IslandNode.svelte", () => ({ default: {} }));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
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
