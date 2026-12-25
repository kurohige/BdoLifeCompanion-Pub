/**
 * The Dashboard's choices: activity, range and the chart's values. Kept in stores so they survive
 * leaving the screen. The numbers come from services/dashboard-data.ts.
 */

import { writable } from "svelte/store";
import type { DashboardTab, TimeRange } from "$lib/services/dashboard-data";

export type { ActivityType, DashboardTab, TimeRange } from "$lib/services/dashboard-data";

export type DashboardChartMode = "day" | "total";

export const dashboardTimeRangeStore = writable<TimeRange>("all");
export const dashboardTabStore = writable<DashboardTab>("all");
export const dashboardChartModeStore = writable<DashboardChartMode>("day");
/** Latest sessions: picking two to compare, the keys picked (services/session-compare.ts) and the items' unit. */
export const dashboardCompareStore = writable<boolean>(false);
export const dashboardComparePicksStore = writable<string[]>([]);
export const dashboardComparePerHourStore = writable<boolean>(false);
