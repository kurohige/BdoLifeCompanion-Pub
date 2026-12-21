/**
 * The 2D highlight of the Fishing tab (docs/FISHING_ZONES_DESIGN.md section 3): the highlighted
 * zones drawn as polygons on one canvas renderer, in a pane between the tiles and the markers.
 * Attached to the Leaflet map of the real-map engine. `L` is passed in (loaded with `import`
 * in the component's onMount), so nothing here touches `window` at import time.
 *
 * Only the highlighted zones, the open zone and the hovered one are drawn. A zone's polygon is
 * built on first use and cached. Every layer is `interactive: false`: clicks and hover go through
 * the engine's `onMapClick` / `onMapHover` and `zoneAt`, which read the exact spans, never these
 * simplified outlines.
 *
 * Styles by tier: "rates" = translucent fill + solid outline; "seen" = dashed outline, no fill.
 * A light casing under each outline keeps it readable on any ground. A highlighted zone that is
 * under about 8 screen px also gets a constant-size ring at its label point, so it never vanishes.
 */
import type * as Leaflet from "leaflet";
import type { FishingZone, FishZoneHit, ZoneShape } from "$lib/models/fishing";
import { hitTier } from "$lib/services/fishing-zones";

type LeafletNS = typeof Leaflet;

export interface FishingPalette {
	/** Fill and outline of a highlighted zone. */
	zone: string;
	/** Outline of the open zone. */
	open: string;
}

/** Owner decision 2026-12-18, question 8 option A: teal zones, amber open zone (to confirm at checkpoint 2). */
export const PALETTE_TEAL: FishingPalette = { zone: "#16706a", open: "#c07c2c" };
/** Option B: amber zones, teal open zone. */
export const PALETTE_AMBER: FishingPalette = { zone: "#c07c2c", open: "#16706a" };

export const FILL_OPACITY = 0.35;
export const HOVER_FILL_OPACITY = 0.55;
/** A zone whose box is under this many screen px gets a ring. */
export const RING_BELOW_PX = 8;

const PANE = "fishing-zones";

export interface FishingLayerState {
	hits: readonly FishZoneHit[];
	open: number | null;
	hover: number | null;
}

export function createFishingLayer(
	L: LeafletNS,
	map: Leaflet.Map,
	zones: readonly FishingZone[],
	shapes: readonly ZoneShape[],
	opts: { palette?: FishingPalette } = {},
) {
	let palette = opts.palette ?? PALETTE_TEAL;
	let state: FishingLayerState = { hits: [], open: null, hover: null };

	const pane = map.createPane(PANE);
	pane.style.zIndex = "450";
	pane.style.pointerEvents = "none";
	const renderer = L.canvas({ pane: PANE, padding: 0.3 });

	const root = getComputedStyle(map.getContainer());
	const casingColor = root.getPropertyValue("--surface-lowest").trim() || "#ffffff";

	const ll = (x: number, y: number) => L.latLng(-y, x);

	// ---- cached geometry, built on first use
	const geometry = new Map<number, Leaflet.LatLng[][][]>();
	function latlngsOf(i: number): Leaflet.LatLng[][][] {
		let g = geometry.get(i);
		if (!g) {
			g = (shapes[i] ?? []).map((poly) =>
				poly.map((ring) => {
					const pts: Leaflet.LatLng[] = [];
					for (let k = 0; k < ring.length; k += 2) pts.push(ll(ring[k], ring[k + 1]));
					return pts;
				}),
			);
			geometry.set(i, g);
		}
		return g;
	}

	let layers: Leaflet.Layer[] = [];
	let rings: { zone: number; layer: Leaflet.CircleMarker }[] = [];

	function clear() {
		for (const l of layers) l.remove();
		for (const r of rings) r.layer.remove();
		layers = [];
		rings = [];
	}

	/** What each zone to draw looks like: `rates`/`seen` from the fish, plus the open and hovered zones. */
	function plan(): { zone: number; tier: "rates" | "seen" | "none"; open: boolean; hover: boolean }[] {
		const out = new Map<number, { zone: number; tier: "rates" | "seen" | "none"; open: boolean; hover: boolean }>();
		const entry = (zone: number) => {
			let e = out.get(zone);
			if (!e) {
				e = { zone, tier: "none", open: false, hover: false };
				out.set(zone, e);
			}
			return e;
		};
		for (const h of state.hits) {
			if (zones[h.zone]?.kind === "water") entry(h.zone).tier = hitTier(h);
		}
		if (state.open !== null && zones[state.open]?.kind === "water") entry(state.open).open = true;
		if (state.hover !== null && zones[state.hover]?.kind === "water") entry(state.hover).hover = true;
		return [...out.values()].sort((a, b) => a.zone - b.zone);
	}

	function ringFor(i: number): Leaflet.CircleMarker | null {
		const z = zones[i];
		if (!z) return null;
		const scale = Math.pow(2, map.getZoom());
		const w = (z.bbox[2] - z.bbox[0]) * scale;
		const h = (z.bbox[3] - z.bbox[1]) * scale;
		if (Math.max(w, h) >= RING_BELOW_PX) return null;
		return L.circleMarker(ll(z.label[0], z.label[1]), {
			renderer,
			radius: 9,
			color: palette.zone,
			weight: 2,
			fill: false,
			interactive: false,
		});
	}

	function redraw() {
		clear();
		const items = plan();
		// Casings first, so no zone's casing paints over a neighbour's outline.
		for (const it of items) {
			const g = latlngsOf(it.zone);
			if (!g.length) continue;
			layers.push(
				L.polygon(g, {
					renderer,
					color: casingColor,
					weight: it.open || it.hover ? 6 : 4,
					opacity: 0.9,
					fill: false,
					interactive: false,
					smoothFactor: 0,
				}).addTo(map),
			);
		}
		for (const it of items) {
			const g = latlngsOf(it.zone);
			if (!g.length) continue;
			const color = it.open ? palette.open : palette.zone;
			const filled = it.tier === "rates" || it.hover;
			layers.push(
				L.polygon(g, {
					renderer,
					color,
					weight: it.open || it.hover ? 3 : 2,
					opacity: 1,
					dashArray: it.tier === "seen" && !it.open ? "6 4" : undefined,
					fill: filled,
					fillColor: palette.zone,
					fillOpacity: it.hover ? HOVER_FILL_OPACITY : filled ? FILL_OPACITY : 0,
					interactive: false,
					smoothFactor: 0,
				}).addTo(map),
			);
		}
		for (const it of items) {
			if (it.tier === "none" && !it.open) continue;
			const r = ringFor(it.zone);
			if (!r) continue;
			if (it.open) r.setStyle({ color: palette.open });
			r.addTo(map);
			rings.push({ zone: it.zone, layer: r });
		}
	}

	// The rings depend on the zoom: recompute when it settles.
	const onZoom = () => redraw();
	map.on("zoomend", onZoom);

	return {
		/** Replace what is highlighted; one call per change, a new fish draws in one frame. */
		set(next: Partial<FishingLayerState>) {
			state = { ...state, ...next };
			redraw();
		},
		setPalette(p: FishingPalette) {
			palette = p;
			redraw();
		},
		destroy() {
			// The map may already be gone (its view unmounted first): nothing here may throw.
			try {
				map.off("zoomend", onZoom);
				clear();
				pane.remove();
			} catch {
				/* the map was removed with its layers */
			}
			geometry.clear();
		},
	};
}

export type FishingLayer = ReturnType<typeof createFishingLayer>;
