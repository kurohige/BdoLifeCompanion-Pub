import { m } from "$lib/paraglide/messages";
import { formatNumber } from "$lib/utils/format";

/** "1 craft without silver, not counted" / "3 crafts without silver, not counted" */
export function craftsWithoutSilverText(count: number): string {
	return count === 1 ? m.dashboard_crafts_without_silver_one() : m.dashboard_crafts_without_silver_many({ count: formatNumber(count) });
}

/** "1 session" / "14 sessions" */
export function sessionsText(count: number): string {
	return count === 1 ? m.dashboard_sessions_one() : m.dashboard_sessions_many({ count: formatNumber(count) });
}
