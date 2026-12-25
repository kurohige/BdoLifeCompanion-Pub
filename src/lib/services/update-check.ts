/**
 * Rules of the update notice (docs/UPDATE_CHECK_DESIGN.md). Pure: no store, no request.
 */
import type { AppSettings } from "./persistence";

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RELEASE_PAGE = "https://github.com/kurohige/BdoLifeCompanion-Pub/releases/tag/v";

/** "2.12.0" as numbers; anything but a plain X.Y.Z is null. */
export function parseVersion(text: string): [number, number, number] | null {
	const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(text);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** False when either side is not a version. */
export function isNewerVersion(candidate: string, than: string): boolean {
	const a = parseVersion(candidate);
	const b = parseVersion(than);
	if (!a || !b) return false;
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
	return false;
}

/** At most once a day. A time in the future (the clock was set back) does not block the check. */
export function isUpdateCheckDue(checkedAt: number, now: number): boolean {
	return checkedAt > now || now - checkedAt >= UPDATE_CHECK_INTERVAL_MS;
}

/** The version the notice names, or null for no notice. */
export function updateToShow(
	settings: Pick<AppSettings, "update_check" | "update_latest" | "update_dismissed">,
	installed: string,
): string | null {
	const { update_check, update_latest, update_dismissed } = settings;
	if (!update_check || !isNewerVersion(update_latest, installed)) return null;
	if (parseVersion(update_dismissed) && !isNewerVersion(update_latest, update_dismissed)) return null;
	return update_latest;
}

/** Built from the numbers, so stored text can never pick another page. */
export function releasePageUrl(version: string): string | null {
	const parts = parseVersion(version);
	return parts ? RELEASE_PAGE + parts.join(".") : null;
}
