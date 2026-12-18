/**
 * Whole-number quantity helpers.
 *
 * The Rust persistence structs declare trade quantities as whole numbers (i32 /
 * i64); a decimal or NaN that reaches a save makes serde reject the WHOLE file.
 * Clamp where a quantity is entered and again where it is applied.
 */

/** Largest quantity the Rust side stores (`i32`). */
export const MAX_WHOLE_QTY = 2_147_483_647;

/**
 * Coerce any input to an integer in [1, MAX_WHOLE_QTY]. Decimals are truncated
 * (2.9 -> 2), non-finite values and anything below 1 become 1. Strings are
 * parsed, so a raw input value can be passed directly.
 */
export function toPositiveInt(value: unknown): number {
	const n = typeof value === "string" ? Number(value) : (value as number);
	if (typeof n !== "number" || !Number.isFinite(n)) return 1;
	const whole = Math.trunc(n);
	if (whole < 1) return 1;
	return Math.min(whole, MAX_WHOLE_QTY);
}

/** Coerce to a whole number >= 0 (silver amounts: rounded, not truncated). */
export function toWholeNonNegative(value: unknown): number {
	const n = typeof value === "string" ? Number(value) : (value as number);
	if (typeof n !== "number" || !Number.isFinite(n)) return 0;
	return Math.min(Math.max(0, Math.round(n)), Number.MAX_SAFE_INTEGER);
}

/**
 * Coerce to a whole number in [0, MAX_WHOLE_QTY] for a counter or value that is
 * saved as an i32 (loot count, loot value, inventory quantity). Decimals are
 * truncated, NaN and negatives become 0, anything above the i32 limit is capped.
 */
export function clampSavedInt(value: unknown): number {
	const n = typeof value === "string" ? Number(value) : (value as number);
	if (typeof n !== "number" || !Number.isFinite(n)) return n === Infinity ? MAX_WHOLE_QTY : 0;
	return Math.min(Math.max(0, Math.trunc(n)), MAX_WHOLE_QTY);
}
