/**
 * Thousands separators for whole-number quantity inputs. Pure: the locale is a
 * parameter (do not import the locale rune here, it breaks vitest).
 *
 * Idle inputs show 12,000 (en) or 12.000 (es); focused inputs show plain digits.
 * The stored value is always the integer.
 */

import { MAX_WHOLE_QTY } from "./quantity";

export type QuantityLocale = "en" | "es";

/** "," for English, "." for Spanish. */
export function groupSeparator(locale: QuantityLocale): string {
	return locale === "es" ? "." : ",";
}

/** 12000 -> "12,000" / "12.000". Every group is separated, even 1,000 (es-ES would not). */
export function formatQuantity(value: number | string | null | undefined, locale: QuantityLocale): string {
	// A stored decimal (old data) is cut to its whole part, never read digit by digit (2.5 is not 25).
	let text = String(value ?? "");
	if (typeof value === "number") text = !Number.isFinite(value) ? "" : value > MAX_WHOLE_QTY ? String(MAX_WHOLE_QTY) : String(Math.trunc(value));
	const digits = sanitizeQuantityText(text);
	if (digits === "") return "";
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator(locale));
}

/** The digits of the whole-number part of typed text; the decimal part is cut off, not rounded. */
function wholeDigits(text: string): string {
	// Spaces group thousands too (" 12 000 "); anything else that is not a digit or a separator is noise.
	const t = text.replace(/[^\d.,]/g, "");
	const parts = t.split(/[.,]/);
	if (parts.length === 1) return parts[0];
	const threeDigits = (x: string) => x.length === 3;
	const kinds = new Set(t.replace(/\d/g, ""));
	if (kinds.size > 1) {
		// Both kinds: the last separator is the decimal one, the earlier ones group thousands.
		const whole = parts.slice(0, -1);
		return whole.slice(1).every(threeDigits) && !/^0*$/.test(whole[0]) ? whole.join("") : parts[0];
	}
	// One kind: thousands only when every group after the first has exactly three digits
	// and the first is not just zeros ("0.500" is a half, not five hundred).
	const grouped = parts.slice(1).every(threeDigits) && !/^0*$/.test(parts[0]);
	return grouped ? parts.join("") : parts[0];
}

/**
 * Whatever the user typed or pasted ("12,000", "12.000", " 12 000 ", "2.5") -> plain
 * whole-number digits, no leading zeros (a lone "0" stays), capped at the saved-int limit.
 * A separator followed by exactly three digits groups thousands; any other starts a
 * decimal part, which is cut off (2.5 -> 2, 1,234.5 -> 1234, 0.500 -> 0).
 */
export function sanitizeQuantityText(text: string): string {
	let digits = wholeDigits(text);
	if (digits === "") return "";
	digits = digits.replace(/^0+(?=\d)/, "");
	if (digits.length > 10 || Number(digits) > MAX_WHOLE_QTY) return String(MAX_WHOLE_QTY);
	return digits;
}

/**
 * What a focused box shows while the user edits it. Leading zeros stay ("00"
 * after deleting the 1 of 100, so a 5 typed in front makes 500) and so do
 * separators ("2." then "2.5" must not join into 25), but the caller is given
 * `clean` whole digits. The cap applies as in sanitizeQuantityText.
 */
export function keepTypedText(text: string): { shown: string; clean: string } {
	const clean = sanitizeQuantityText(text);
	const stripped = wholeDigits(text).replace(/^0+(?=\d)/, "");
	// Capped or empty: the clean form is the only honest text.
	if (clean === "" || clean !== stripped) return { shown: clean, clean };
	return { shown: text.replace(/[^\d.,]/g, ""), clean };
}

/** Typed text -> integer, or null when there is nothing to parse. */
export function parseQuantityText(text: string): number | null {
	const digits = sanitizeQuantityText(text);
	return digits === "" ? null : Number(digits);
}

/** -83995 -> "-83,995": the sign is kept, the digits are grouped. Zero has no sign. */
export function formatSignedQuantity(value: number, locale: QuantityLocale): string {
	if (!Number.isFinite(value) || value === 0) return "0";
	const abs = formatQuantity(Math.abs(Math.trunc(value)), locale);
	return value < 0 ? `-${abs}` : abs;
}
