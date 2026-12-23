/**
 * The Leaflet side of RealMapView (docs/BARTER_REAL_MAP_DESIGN.md section 3). `L` is passed in
 * (loaded with `await import("leaflet")` in onMount) so nothing here touches `window` at import
 * time. Positions are map pixels; Leaflet's flat CRS gets latlng = (-mapY, mapX).
 */
import { mount, unmount } from "svelte";
import type * as Leaflet from "leaflet";
import IslandNode from "./IslandNode.svelte";
import type { MapCommand, MapLevel, MapMarker, MapManifest, SavedView } from "$lib/models/world-map";
import { ABSOLUTE_MIN_ZOOM, ZOOM_SNAP, levelExtent, levelRanges, maxZoomFor, zoomFloor } from "$lib/services/map-levels";

type LeafletNS = typeof Leaflet;
type Pt = { x: number; y: number };

export interface RealMapOptions {
	manifest: MapManifest;
	tileUrl: (levelId: string, x: number, y: number) => string;
	onSelect: (id: string) => void;
	onPaneClick: () => void;
	/** A click that did not drag, in map px (the Fishing tab). `onPaneClick` still fires first. */
	onMapClick?: (pt: Pt) => void;
	/** The pointer over the map in map px, `null` when it leaves. */
	onMapHover?: (pt: Pt | null) => void;
	/** Device px per CSS px; defaults to the window's. */
	devicePixelRatio?: number;
}

/** Zoom of an island jump when the user is further out: readable tiles, the island's name legible. */
const ISLAND_JUMP_MIN_ZOOM = -1;
/** A region fit never closes in past this (one island must not fill the box). */
const REGION_MAX_ZOOM = -1;

/** Marker size multiplier on the real map (1 = the sketch map's dot). Owner picked 2x on 2026-12-18. */
export const MARKER_SCALE = 2;
const Z_BASE = 100000; // zIndexOffset steps: Leaflet adds the marker's pixel y to it
const Z_OPEN = 4 * Z_BASE;
const Z_LAST = 3 * Z_BASE;
const Z_VISITED = 2 * Z_BASE;
const Z_HOVER = 5 * Z_BASE;

interface Entry {
	marker: Leaflet.Marker;
	comp: ReturnType<typeof mount>;
	data: Record<string, unknown>;
	base: number;
}

/**
 * One GridLayer per level. A tile's CSS size is its map-px size at zoom 0 (512, 1024, ...), so
 * the uneven image sizes (1542 / 771 / 386 / 193) never reach Leaflet: it only sees tile
 * coordinates, all at native zoom 0.
 */
function makeLevelLayer(
	L: LeafletNS,
	level: MapLevel,
	range: { minZoom: number; maxZoom: number; zIndex: number },
	tileUrl: RealMapOptions["tileUrl"],
	counters: { requested: number; failed: number },
) {
	const Layer = (L.GridLayer as unknown as { extend(o: object): new (o: object) => Leaflet.GridLayer }).extend({
		createTile(coords: Leaflet.Coords, done: (err: Error | null, tile: HTMLElement) => void) {
			const img = document.createElement("img");
			img.style.setProperty("--bdo-tile", `${level.mapPxPerTile}px`);
			img.alt = "";
			img.decoding = "async";
			counters.requested++;
			img.onload = () => done(null, img);
			// A missing tile stays empty: the coarser level underneath shows through.
			img.onerror = () => {
				counters.failed++;
				done(new Error("tile"), img);
			};
			img.src = tileUrl(level.id, coords.x, coords.y);
			return img;
		},
	});
	const ext = levelExtent(level);
	return new Layer({
		tileSize: level.mapPxPerTile,
		minNativeZoom: 0,
		maxNativeZoom: 0,
		minZoom: range.minZoom,
		maxZoom: range.maxZoom,
		zIndex: range.zIndex,
		// Tile (x, y) covers map px [x*M, (x+1)*M] x [y*M, (y+1)*M]; latlng = (-mapY, mapX).
		bounds: L.latLngBounds([-ext.south, ext.west], [-ext.north, ext.east]),
		updateWhenZooming: false,
		updateWhenIdle: false,
		keepBuffer: 1, // tiles further out of view are released
		className: "bdo-tile-layer",
	});
}

export function createRealMap(L: LeafletNS, el: HTMLElement, opts: RealMapOptions) {
	const dpr = opts.devicePixelRatio ?? window.devicePixelRatio ?? 1;
	const source = opts.manifest.sources[0];
	const counters = { requested: 0, failed: 0 };
	const maxZoom = maxZoomFor(source.levels, dpr);

	const map = L.map(el, {
		crs: L.CRS.Simple,
		minZoom: ABSOLUTE_MIN_ZOOM,
		maxZoom,
		zoomSnap: ZOOM_SNAP,
		zoomDelta: 0.5,
		wheelPxPerZoomLevel: 90,
		zoomControl: false,
		attributionControl: false,
		keyboard: false, // the map container is not a Tab stop (90 markers; the search box is the way in)
		inertia: true,
		fadeAnimation: false,
	});
	el.classList.add("bdo-map");

	// Hairline seam fix. Leaflet scales a level's whole tile container by 2^zoom, so a tile's edges
	// land between device pixels and the layer underneath shows through as a faint grid line.
	// Every tile is drawn a little larger (--bdo-tile-overlap, in tile px = about 1.5 device px) so
	// neighbours overlap; real-map.css applies it. Updated while the zoom changes.
	const setOverlap = () => {
		const scale = Math.pow(2, map.getZoom());
		el.style.setProperty("--bdo-tile-overlap", `${(1.5 / (scale * dpr)).toFixed(2)}px`);
	};
	setOverlap();
	map.on("zoom zoomend viewreset", setOverlap);

	const ranges = levelRanges(source.levels, dpr);
	const layers = source.levels.map((lv, i) => makeLevelLayer(L, lv, ranges[i], opts.tileUrl, counters).addTo(map));

	const ll = (x: number, y: number) => L.latLng(-y, x);

	// ---- markers
	const entries = new Map<string, Entry>();

	function baseOffset(m: MapMarker): number {
		return m.isOpen ? Z_OPEN : m.isLast ? Z_LAST : m.count > 0 ? Z_VISITED : 0;
	}

	function setMarkers(markers: MapMarker[]) {
		const seen = new Set<string>();
		for (const m of markers) {
			seen.add(m.id);
			const data = {
				name: m.name,
				tier: m.tier,
				region: m.region,
				count: m.count,
				isLast: m.isLast,
				isOpen: m.isOpen,
				isCustom: m.isCustom,
				planVisits: m.planVisits,
				onSelect: () => opts.onSelect(m.id),
				scale: MARKER_SCALE,
			};
			const e = entries.get(m.id);
			if (e) {
				Object.assign(e.data, data);
				e.base = baseOffset(m);
				e.marker.setLatLng(ll(m.x, m.y));
				e.marker.setZIndexOffset(e.base);
				continue;
			}
			const holder = document.createElement("div");
			holder.className = "bdo-marker-holder";
			const reactive = $state(data);
			const comp = mount(IslandNode, { target: holder, props: { data: reactive } });
			const marker = L.marker(ll(m.x, m.y), {
				icon: L.divIcon({ html: holder, className: "bdo-marker", iconSize: [0, 0] }),
				keyboard: false,
				zIndexOffset: baseOffset(m),
				bubblingMouseEvents: false,
			});
			const entry: Entry = { marker, comp, data: reactive, base: baseOffset(m) };
			// Claims the click: Leaflet only keeps a click off the map when the marker listens for it.
			marker.on("click", () => {});
			marker.on("mouseover", () => marker.setZIndexOffset(Z_HOVER));
			marker.on("mouseout", () => marker.setZIndexOffset(entry.base));
			marker.addTo(map);
			entries.set(m.id, entry);
		}
		for (const [id, e] of entries) {
			if (seen.has(id)) continue;
			unmount(e.comp);
			e.marker.remove();
			entries.delete(id);
		}
	}

	// ---- route lines: a light casing under a dark dashed line (styles in real-map.css)
	let routeLines: Leaflet.Polyline[] = [];

	function setRoute(ids: string[], positions: Map<string, Pt>, planned: readonly string[] = []) {
		for (const line of routeLines) line.remove();
		routeLines = [];
		const draw = (stops: readonly string[], classes: string[]) => {
			const latlngs = stops.flatMap((id) => {
				const point = positions.get(id);
				return point ? [ll(point.x, point.y)] : [];
			});
			if (latlngs.length < 2) return;
			for (const className of classes) {
				routeLines.push(L.polyline(latlngs, { className, interactive: false, smoothFactor: 0 }).addTo(map));
			}
		};
		draw(ids, ["bdo-route-casing", "bdo-route-line"]);
		draw(planned, ["bdo-plan-casing", "bdo-plan-line"]);
	}

	// ---- moves
	let jumped = false;
	let lastSeq = 0;
	let allPoints: Pt[] = [];
	const FIT_PADDING: [number, number] = [24, 24];

	function keepManualView() {
		jumped = true;
	}

	function onPinch(event: TouchEvent) {
		if (event.touches.length === 2) keepManualView();
	}

	// Input events distinguish user zoom from fits and zoom-floor changes.
	map.on("dragstart", keepManualView);
	el.addEventListener("wheel", keepManualView, { passive: true, capture: true });
	el.addEventListener("dblclick", keepManualView, true);
	el.addEventListener("touchmove", onPinch, { passive: true, capture: true });

	const boundsOf = (pts: Pt[]) => L.latLngBounds(pts.map((p) => ll(p.x, p.y)));

	/** The floor is the all-markers fit, a snapped value, and one step out; recomputed when the box or markers change. */
	function updateFloor() {
		if (!allPoints.length || !el.clientWidth || !el.clientHeight) return;
		map.setMinZoom(ABSOLUTE_MIN_ZOOM);
		const floor = zoomFloor(map.getBoundsZoom(boundsOf(allPoints), false, L.point(FIT_PADDING)), undefined, maxZoom);
		// Raising Leaflet's minimum starts an animated zoom if the old view is below it.
		// That animation swallows the resize fit. Clamp synchronously before setting the limit.
		if (map.getZoom() < floor) map.setZoom(floor, { animate: false });
		map.setMinZoom(floor);
	}

	function fitAll(animate: boolean) {
		if (!allPoints.length) return;
		map.fitBounds(boundsOf(allPoints), { padding: FIT_PADDING, animate });
	}

	function run(c: MapCommand, positions: (id: string) => Pt | undefined) {
		if (c.seq === lastSeq) return;
		lastSeq = c.seq;
		if (c.kind === "all") {
			jumped = false;
			fitAll(true);
		} else if (c.kind === "region") {
			jumped = true;
			const pts = c.ids.map(positions).filter((p): p is Pt => !!p);
			if (pts.length)
				map.fitBounds(boundsOf(pts), { padding: [60, 60], maxZoom: Math.min(REGION_MAX_ZOOM, maxZoom), animate: true });
		} else {
			jumped = true;
			// Keep a closer zoom the user already chose. The trade box covers the top right: put the
			// island shiftPx screen px left of the centre.
			const z = Math.min(Math.max(map.getZoom(), ISLAND_JUMP_MIN_ZOOM), maxZoom);
			const centre = map.project(ll(c.x, c.y), z).add([c.shiftPx, 0]);
			map.setView(map.unproject(centre, z), z, { animate: true, duration: 0.3 });
		}
	}

	// Refit on resize until the user jumped (the RouteMapFitter behaviour).
	let timer: ReturnType<typeof setTimeout> | undefined;
	const ro = new ResizeObserver(() => {
		map.invalidateSize({ animate: false });
		updateFloor();
		// The box can already have changed between the initial fit and first delivery.
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (!jumped) fitAll(false);
		}, 150);
	});
	ro.observe(el);

	map.on("click", (e: Leaflet.LeafletMouseEvent) => {
		opts.onPaneClick();
		opts.onMapClick?.({ x: e.latlng.lng, y: -e.latlng.lat });
	});
	if (opts.onMapHover) {
		const hover = opts.onMapHover;
		map.on("mousemove", (e: Leaflet.LeafletMouseEvent) => hover({ x: e.latlng.lng, y: -e.latlng.lat }));
		map.on("mouseout", () => hover(null));
	}

	return {
		map,
		layers,
		counters,
		entries,
		setMarkers,
		setRoute,
		run,
		/** Sets the points "All" and the resize refit use; `fit` also fits them now (the first time). */
		setAllPoints(pts: Pt[], fit = false) {
			allPoints = pts;
			updateFloor();
			if (fit) {
				jumped = false;
				fitAll(false);
			}
		},
		/**
		 * Fit a map px box (minX, minY, maxX, maxY), never closer than `maxPxPerMapPx` CSS px per map
		 * px (one pond must not fill the box). A jump: the resize refit stops.
		 */
		fitRect(rect: [number, number, number, number], o: { padPx?: number; maxPxPerMapPx?: number; animate?: boolean } = {}) {
			jumped = true;
			const pad = o.padPx ?? 40;
			const cap = o.maxPxPerMapPx ? Math.log2(o.maxPxPerMapPx) : maxZoom;
			map.fitBounds(L.latLngBounds([ll(rect[0], rect[1]), ll(rect[2], rect[3])]), {
				padding: [pad, pad],
				maxZoom: Math.min(cap, maxZoom),
				animate: o.animate ?? true,
			});
		},
		/** The camera, to restore when the user comes back. */
		getView(): SavedView {
			const c = map.getCenter();
			return { kind: "2d", x: c.lng, y: -c.lat, zoom: map.getZoom() };
		},
		/** Where a map point is in the container, CSS px (the 3D engine has the same). */
		containerPoint(pt: Pt): Pt {
			const c = map.latLngToContainerPoint(ll(pt.x, pt.y));
			return { x: c.x, y: c.y };
		},
		setView(v: SavedView) {
			if (v.kind !== "2d") return;
			jumped = true;
			map.setView(ll(v.x, v.y), Math.min(Math.max(v.zoom, map.getMinZoom()), maxZoom), { animate: false });
		},
		destroy() {
			clearTimeout(timer);
			ro.disconnect();
			el.removeEventListener("wheel", keepManualView, true);
			el.removeEventListener("dblclick", keepManualView, true);
			el.removeEventListener("touchmove", onPinch, true);
			for (const e of entries.values()) unmount(e.comp);
			entries.clear();
			// Leaflet 1.9.4 leaves a 250 ms zoom fallback queued across remove().
			// Its _onZoomTransitionEnd checks this flag before moving the deleted pane.
			// stop() only cancels pan/fly animations, so disarm the zoom at teardown.
			const zoom = map as Leaflet.Map & { _animatingZoom?: boolean };
			if (zoom._animatingZoom) zoom._animatingZoom = false;
			map.remove();
		},
	};
}

export type RealMapEngine = ReturnType<typeof createRealMap>;
