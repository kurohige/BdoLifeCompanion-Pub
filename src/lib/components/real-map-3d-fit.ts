/**
 * The tilt of a 3D box fit (`fitRect`, the Fishing tab), apart from the engine so it is tested
 * without three.js. Owner, checkpoint 4 (2026-12-18): a compact group keeps the tilt; as the
 * zones spread wide the fit flattens toward top-down, so a fish in a hundred zones does not leave
 * a band of empty background above the far edge of a tilted world.
 *
 * The curve: the box's larger side in map px. Up to 2048 (a river system such as Snakehead's
 * Calpheon rivers, about 1800 px) the tilt is kept; from 8192 on (most of the world, Surfperch
 * about 11000 px) the fit looks straight down; between, a smoothstep on log2 of the side, so each
 * doubling of the spread takes off a similar share and the ends meet the flat parts without a
 * kink. The share is applied to the user's own tilt (the engine keeps the last tilt the user
 * dragged to, 40 degrees until then), so a user who flattened the map is never tilted back up, and
 * a wide fit's flat view is not carried into the next, compact fit.
 */

/** Boxes up to this wide (map px, larger side) keep the current tilt. */
export const FIT_TILT_KEEP_PX = 2048;
/** From this wide on, the fit looks straight down. */
export const FIT_TILT_FLAT_PX = 8192;

/** The polar angle (radians, 0 = straight down) for fitting a box `extentPx` wide at tilt `polar`. */
export function fitTilt(polar: number, extentPx: number): number {
	if (!(extentPx > FIT_TILT_KEEP_PX)) return polar;
	const t = Math.min(1, Math.log2(extentPx / FIT_TILT_KEEP_PX) / Math.log2(FIT_TILT_FLAT_PX / FIT_TILT_KEEP_PX));
	return polar * (1 - t * t * (3 - 2 * t));
}
