/**
 * Routes tab: the split between the map and the trade ledger under it.
 *
 * The ledger's height is a persisted setting (`barter_ledger_px`, null = the
 * default). The view clamps it again to the space the window has; this file
 * only keeps a stored value sane, whatever the file holds.
 */

/** The ledger's height when the user has not chosen one, px. */
export const BARTER_LEDGER_DEFAULT_PX = 180;
export const BARTER_LEDGER_MIN_PX = 80;
export const BARTER_MAP_MIN_PX = 200;
/** No window is this tall; a larger stored value is a broken file, not a choice. */
export const BARTER_LEDGER_MAX_STORED_PX = 4000;

/**
 * A stored ledger height made safe to use: a whole number of px within
 * [MIN, MAX_STORED], or null (the default) for anything that is not a number.
 */
export function normalizeLedgerPx(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.round(Math.min(Math.max(value, BARTER_LEDGER_MIN_PX), BARTER_LEDGER_MAX_STORED_PX));
}
