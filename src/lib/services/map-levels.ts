/**
 * Tile level choice and zoom limits for the real map (RealMapView). Pure, so it is tested
 * without Leaflet.
 *
 * Leaflet zoom here is log2 of CSS px per map px (zoom 0 = one map px per CSS px). A level's
 * image has `imagePx / mapPxPerTile` image px per map px, so it is sharp (one image px per
 * device px) up to its ceiling zoom.
 */
import type { MapLevel } from "$lib/models/world-map";

/** A level still counts as sharp down to this share of one image px per device px (z3 at the world view). */
export const QUALITY_TOLERANCE = 0.8;
/** Leaflet `zoomSnap`: every fitted or clamped zoom is a multiple of this. */
export const ZOOM_SNAP = 0.25;
/** Past z0's native sharpness (1.24 at 127 %); with `ZOOM_SNAP` 0.25, 1.6 would be unreachable. */
export const MAX_ZOOM = 1.5;
/**
 * Highest zoom a user may reach: `MAX_ZOOM` when the finest level present is sharp up to it (the
 * full set with z0), otherwise the finest present level's ceiling snapped down (a ZIP without z0).
 * Same quality rule and dpr as the level choice, so the two cannot disagree. Never below the
 * coarsest level's ceiling, so a one-level set still has a range.
 */
export function maxZoomFor(levels: MapLevel[], dpr: number, tolerance = QUALITY_TOLERANCE): number {
	if (!levels.length) return MAX_ZOOM;
	const finest = levels.reduce((a, b) => (a.imagePx / a.mapPxPerTile >= b.imagePx / b.mapPxPerTile ? a : b));
	return Math.min(MAX_ZOOM, snapDown(levelCeiling(finest, dpr, tolerance)));
}

/** Lower bound before the box-fitted floor is known. */
export const ABSOLUTE_MIN_ZOOM = -8;

/** Highest zoom at which `level` is still sharp enough on a display with `dpr` device px per CSS px. */
export function levelCeiling(level: MapLevel, dpr: number, tolerance = QUALITY_TOLERANCE): number {
	return Math.log2(level.imagePx / level.mapPxPerTile / dpr / tolerance);
}

export interface LevelRange {
	id: string;
	/** Layer shows from this zoom (the next coarser level's ceiling) ... */
	minZoom: number;
	/** ... up to the next finer level's ceiling (below its own ceiling it is the sharp one). */
	maxZoom: number;
	/** Finer levels get the higher value, so a finer level draws over the coarser one under it. */
	zIndex: number;
}

/** Zoom range per level; `levels` is finest first (as the manifest lists them). */
export function levelRanges(levels: MapLevel[], dpr: number): LevelRange[] {
	const maxZoom = maxZoomFor(levels, dpr);
	const ceil = levels.map((l) => levelCeiling(l, dpr));
	return levels.map((l, i) => ({
		id: l.id,
		minZoom: i === levels.length - 1 ? ABSOLUTE_MIN_ZOOM - 1 : ceil[i + 1],
		maxZoom: i === 0 ? maxZoom + 1 : ceil[i - 1],
		zIndex: levels.length - i,
	}));
}

/**
 * The map-pixel area a level's grid covers and its tile index range: every column and row, the
 * partly covered last ones included (an image rarely ends on a tile edge).
 * The engine hands this to Leaflet as the layer's bounds (latlng = (-mapY, mapX)).
 */
export function levelExtent(level: MapLevel) {
	return {
		minX: 0,
		maxX: level.cols - 1,
		minY: 0,
		maxY: level.rows - 1,
		west: 0,
		east: level.cols * level.mapPxPerTile,
		north: 0,
		south: level.rows * level.mapPxPerTile,
	};
}

/** The level that is the sharp one at `zoom`: the coarsest whose ceiling reaches it. */
export function levelAt(levels: MapLevel[], dpr: number, zoom: number): MapLevel {
	for (let i = levels.length - 1; i >= 0; i--) {
		if (zoom <= levelCeiling(levels[i], dpr)) return levels[i];
	}
	return levels[0];
}

/** Round down to a multiple of `snap` (0.25 steps), with a tiny epsilon so a snapped value stays put. */
export function snapDown(zoom: number, snap = ZOOM_SNAP): number {
	return Math.floor(zoom / snap + 1e-9) * snap;
}

/**
 * The lowest zoom a user may reach: the zoom that fits the markers into the box (already a
 * snapped value, as Leaflet snaps its fits), one more `slack` out, and a snapped value itself.
 */
export function zoomFloor(fitAllZoom: number, slack = 2 * ZOOM_SNAP, maxZoom = MAX_ZOOM): number {
	return snapDown(Math.min(fitAllZoom - slack, maxZoom));
}
