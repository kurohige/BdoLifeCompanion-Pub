import { writable, get, readonly } from "svelte/store";
import { invoke } from "@tauri-apps/api/core";
import { loadFile } from "$lib/services/disk-wait";
import { generateId } from "$lib/utils/id";
import { showToast } from "$lib/stores/toast";
import { m } from "$lib/paraglide/messages";
import { showSaveFailure } from "$lib/services/save-failure";
import { debouncedPendingSave, lastWriteFailed } from "$lib/services/pending-saves";
import { createOwedWrite } from "$lib/services/owed-write";
import { invalidateSessionPictures } from "$lib/services/session-picture-invalidation";
import { toPositiveInt, toWholeNonNegative, clampSavedInt } from "$lib/utils/quantity";
import { blockSaves, allowSaves, savesBlocked } from "$lib/services/load-guard";
import {
	barterInventoryStore,
	barterItemsStore,
	parleyMasteryStore,
	saveBarterInventoryNow,
} from "./bartering";

// Load-guard keys: a file that failed to load is never overwritten by the fallback.
const MAP_LAYOUT_GUARD = "barter-map-layout";
const CURRENT_ROUTE_GUARD = "barter-route-current";
const ROUTE_LOG_GUARD = "barter-route-log";
import { settingsStore } from "./settings";
import {
	BARTER_MAP_LAYOUT_SCHEMA_VERSION,
	type IslandsData,
	type IslandNode,
	type BarterMapLayout,
	type CustomNode,
	type RouteSession,
	type RouteLog,
	type Trade,
	type IslandRegion,
	type BarterTier,
	type BarterItemDef,
	type ParleyMasteryData,
	type BarterSession,
	type ParleyCostKey,
} from "$lib/models/bartering";

// ============== Debounce Utility ==============

// A pending write is registered with services/pending-saves, so quitting
// inside the debounce still writes it.
/** The internal save id as the user reads it (resolved at failure time, so it follows the app language). */
function saveLabel(id: string): string {
	switch (id) {
		case "map layout": return m.recovered_label_map_layout();
		case "current route": return m.recovered_label_current_route();
		default: return id;
	}
}

function createDebouncedSave(label: string, saveFn: () => Promise<void>, delay = 500): () => void {
	return debouncedPendingSave(`bartering-routes:${label}`, saveFn, delay, (e) => {
		console.error(`Failed to save ${label}:`, e);
		showSaveFailure(m.toast_save_failed({ label: saveLabel(label) }), `bartering-routes:${label}`);
	});
}

// ============== Constants ==============

export const PARLEY_MAX_DEFAULT = 1_000_000;

/** Items that get the gold "SP" badge instead of their numeric tier */
const SP_ITEM_IDS = new Set([
	"mysterious_rock",
	"elixir_of_youth",
	"golden_herb_102",
	"statues_tear",
]);

// ============== Static Islands Data ==============

export const islandsDataStore = writable<IslandsData | null>(null);
export const islandsDataLoadingStore = writable<boolean>(true);

export async function loadIslandsData(): Promise<void> {
	islandsDataLoadingStore.set(true);
	try {
		const res = await fetch("/data/bartering/islands.json");
		if (!res.ok) throw new Error(`HTTP ${res.status} loading islands`);
		const data: IslandsData = await res.json();
		islandsDataStore.set(data);
	} catch (error) {
		console.error("Failed to load islands data:", error);
		islandsDataStore.set({ version: 0, nodes: [] });
	} finally {
		islandsDataLoadingStore.set(false);
	}
}

// ============== Map Layout (position overrides + custom nodes) ==============

const DEFAULT_LAYOUT: BarterMapLayout = {
	schemaVersion: BARTER_MAP_LAYOUT_SCHEMA_VERSION,
	positionOverrides: {},
	customNodes: [],
};

export const barterMapLayoutStore = writable<BarterMapLayout>(DEFAULT_LAYOUT);
export const barterMapLayoutLoadingStore = writable<boolean>(true);

export async function loadBarterMapLayout(): Promise<void> {
	barterMapLayoutLoadingStore.set(true);
	try {
		const data = await loadFile<BarterMapLayout>("bartering-routes:map layout", "load_barter_map_layout");
		const savedVersion = data.schemaVersion ?? 1;
		// Stale overrides from before the canvas was reshaped — wipe and bump.
		const positionOverrides =
			savedVersion < BARTER_MAP_LAYOUT_SCHEMA_VERSION ? {} : (data.positionOverrides ?? {});
		const next: BarterMapLayout = {
			schemaVersion: BARTER_MAP_LAYOUT_SCHEMA_VERSION,
			positionOverrides,
			customNodes: data.customNodes ?? [],
		};
		barterMapLayoutStore.set(next);
		allowSaves(MAP_LAYOUT_GUARD);
		if (savedVersion < BARTER_MAP_LAYOUT_SCHEMA_VERSION) {
			// Persist the wipe + version bump so it doesn't repeat next launch.
			void saveLayoutNow();
		}
	} catch (error) {
		console.error("Failed to load barter map layout:", error);
		barterMapLayoutStore.set({ ...DEFAULT_LAYOUT });
		blockSaves(MAP_LAYOUT_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_map_layout() }), "error", 10000);
	} finally {
		barterMapLayoutLoadingStore.set(false);
	}
}

async function writeLayout(): Promise<void> {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(MAP_LAYOUT_GUARD)) return;
	const data = get(barterMapLayoutStore);
	await invoke("save_barter_map_layout", { data });
}
const debouncedSaveLayout = createDebouncedSave("map layout", writeLayout);
const saveLayoutNow = createOwedWrite("bartering-routes:map layout", writeLayout);

export function applyPositionOverride(nodeId: string, x: number, y: number): void {
	barterMapLayoutStore.update((l) => {
		// If this is a custom node, mutate its x/y in-place; else add an override.
		const customIdx = l.customNodes.findIndex((c) => c.id === nodeId);
		if (customIdx >= 0) {
			const updated = [...l.customNodes];
			updated[customIdx] = { ...updated[customIdx], x, y };
			return { ...l, customNodes: updated };
		}
		return { ...l, positionOverrides: { ...l.positionOverrides, [nodeId]: { x, y } } };
	});
	debouncedSaveLayout();
}

export function resetPositionOverrides(): void {
	barterMapLayoutStore.update((l) => ({ ...l, positionOverrides: {} }));
	debouncedSaveLayout();
}

export function addCustomNode(node: Omit<CustomNode, "custom">): void {
	barterMapLayoutStore.update((l) => ({
		...l,
		customNodes: [...l.customNodes, { ...node, custom: true }],
	}));
	debouncedSaveLayout();
}

export function removeCustomNode(id: string): void {
	barterMapLayoutStore.update((l) => ({
		...l,
		customNodes: l.customNodes.filter((c) => c.id !== id),
	}));
	debouncedSaveLayout();
}

/** Look up a node by id, considering shipped data + custom + overrides */
export function getEffectiveNode(id: string): IslandNode | null {
	const data = get(islandsDataStore);
	const layout = get(barterMapLayoutStore);
	const shipped = data?.nodes.find((n) => n.id === id);
	if (shipped) {
		const override = layout.positionOverrides[id];
		return override ? { ...shipped, x: override.x, y: override.y } : shipped;
	}
	const custom = layout.customNodes.find((c) => c.id === id);
	return custom ?? null;
}

// ============== Current Route Session ==============

export const currentRouteStore = writable<RouteSession | null>(null);
const routeFinalizing = writable(false);
export const routeFinalizingStore = readonly(routeFinalizing);
export const currentRouteLoadingStore = writable<boolean>(true);

/** Local timer tick — drives the elapsed display in RoutesView */
export const routeTickStore = writable<number>(Date.now());
let tickInterval: ReturnType<typeof setInterval> | null = null;

export function startRouteTicker(): void {
	if (tickInterval) return;
	tickInterval = setInterval(() => routeTickStore.set(Date.now()), 1000);
}

export function stopRouteTicker(): void {
	if (tickInterval) {
		clearInterval(tickInterval);
		tickInterval = null;
	}
}

export async function loadCurrentRoute(): Promise<void> {
	currentRouteLoadingStore.set(true);
	try {
		const data = await loadFile<RouteSession | null>("bartering-routes:current route", "load_barter_route_current");
		// On restart, force the timer to be paused even if it was running, so
		// closed-window time doesn't double-count toward the route duration.
		if (data && data.pausedAt === null) {
			data.pausedAt = Date.now();
		}
		currentRouteStore.set(data);
		allowSaves(CURRENT_ROUTE_GUARD);
	} catch (error) {
		console.error("Failed to load current route:", error);
		currentRouteStore.set(null);
		blockSaves(CURRENT_ROUTE_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_current_route() }), "error", 10000);
	} finally {
		currentRouteLoadingStore.set(false);
	}
}

async function writeCurrentRoute(): Promise<void> {
	// The file could not be read this session: never overwrite it with the fallback.
	if (savesBlocked(CURRENT_ROUTE_GUARD)) return;
	const data = get(currentRouteStore);
	await invoke("save_barter_route_current", { data });
}
const debouncedSaveCurrentRoute = createDebouncedSave("current route", writeCurrentRoute);
const saveCurrentRouteNow = createOwedWrite("bartering-routes:current route", writeCurrentRoute);

function startNewSession(): RouteSession {
	const settings = get(settingsStore);
	return {
		id: generateId(),
		startedAt: Date.now(),
		trades: [],
		parleyMax: PARLEY_MAX_DEFAULT,
		parleyRefilled: 0,
		barterLevelAtStart: settings.barter_level || "Beginner 1",
		hasValuePackAtStart: settings.has_value_pack ?? false,
		pausedMs: 0,
		pausedAt: null,
	};
}

export function pauseRoute(): void {
	if (get(routeFinalizing)) return;
	currentRouteStore.update((s) => {
		if (!s || s.pausedAt !== null) return s;
		return { ...s, pausedAt: Date.now() };
	});
	debouncedSaveCurrentRoute();
}

export function resumeRoute(): void {
	if (get(routeFinalizing)) return;
	currentRouteStore.update((s) => {
		if (!s || s.pausedAt === null) return s;
		const addedPause = Date.now() - s.pausedAt;
		return { ...s, pausedAt: null, pausedMs: s.pausedMs + addedPause };
	});
	debouncedSaveCurrentRoute();
}

/** Total elapsed seconds, accounting for pauses. Reactive via routeTickStore. */
export function elapsedSeconds(session: RouteSession, now: number): number {
	const total = now - session.startedAt;
	const ongoingPause = session.pausedAt !== null ? now - session.pausedAt : 0;
	const elapsedMs = total - session.pausedMs - ongoingPause;
	return Math.max(0, Math.floor(elapsedMs / 1000));
}

// ============== Trade mutations ==============

export interface AddTradePayload {
	nodeId: string;
	receiveName: string;
	receiveTier: BarterTier;
	qty: number;
	silverPerUnit: number;
	receiveSp?: boolean;
	giveText?: string;
	receiveItemId?: string;
}

export function addTrade(payload: AddTradePayload): void {
	if (get(routeFinalizing)) return;
	currentRouteStore.update((session) => {
		const s = session ?? startNewSession();
		const trade: Trade = {
			id: generateId(),
			ts: Date.now(),
			nodeId: payload.nodeId,
			receiveName: payload.receiveName,
			receiveTier: payload.receiveTier,
			receiveSp: payload.receiveSp,
			// Whole numbers only: the Rust side stores qty as i32 and rejects the
			// whole route file on a decimal, which broke every later save.
			qty: toPositiveInt(payload.qty),
			silverPerUnit: toWholeNonNegative(payload.silverPerUnit),
			giveText: payload.giveText,
			receiveItemId: payload.receiveItemId,
		};
		return { ...s, trades: [...s.trades, trade] };
	});
	debouncedSaveCurrentRoute();
}

export function removeTrade(tradeId: string): void {
	if (get(routeFinalizing)) return;
	currentRouteStore.update((s) => {
		if (!s) return s;
		return { ...s, trades: s.trades.filter((t) => t.id !== tradeId) };
	});
	debouncedSaveCurrentRoute();
}

/**
 * Change the amount of a trade already in the route (the - and + on a ledger row).
 * Whole numbers, minimum 1 (x removes a trade). Nothing else is stored per trade that depends
 * on the amount: silver, parley and the hourly rate are computed from qty, and the inventory
 * credit happens at finalizeRoute from the then-current qty.
 */
export function setTradeQty(tradeId: string, qty: number): void {
	if (get(routeFinalizing)) return;
	const next = toPositiveInt(qty);
	let changed = false;
	currentRouteStore.update((s) => {
		if (!s) return s;
		const idx = s.trades.findIndex((t) => t.id === tradeId);
		if (idx < 0 || s.trades[idx].qty === next) return s;
		changed = true;
		const trades = [...s.trades];
		trades[idx] = { ...trades[idx], qty: next };
		return { ...s, trades };
	});
	if (changed) debouncedSaveCurrentRoute();
}

export function clearRoute(): void {
	if (get(routeFinalizing)) return;
	clearCurrentRoute();
}

function clearCurrentRoute(): void {
	currentRouteStore.set(null);
	// Write the empty state immediately rather than waiting for the debounce.
	void saveCurrentRouteNow();
}

export function refillParley(amount: number): { applied: number; capped: number } {
	amount = toWholeNonNegative(amount); // parleyRefilled is saved as i64
	const session = get(currentRouteStore);
	if (!session || get(routeFinalizing)) return { applied: 0, capped: 0 };
	const totalCost = totalParleySpent(session);
	const currentRem = Math.max(0, session.parleyMax + session.parleyRefilled - totalCost);
	const headroom = session.parleyMax - currentRem;
	const applied = Math.min(amount, headroom);
	const capped = amount - applied;
	if (applied <= 0) return { applied: 0, capped: amount };
	currentRouteStore.update((s) => (s ? { ...s, parleyRefilled: s.parleyRefilled + applied } : s));
	debouncedSaveCurrentRoute();
	return { applied, capped };
}

// ============== Parley cost helpers (shared with ParleyCalculator) ==============

export function getMasteryReduction(level: string, mastery: ParleyMasteryData | null): number {
	if (!mastery) return 0;
	return mastery.levels.find((e) => e.level === level)?.reduction ?? 0;
}

function parleyCostPerUnit(base: number, reduction: number, vpMul: number): number {
	return Math.floor(base * (1 - reduction) * vpMul);
}

export function effectiveParleyCost(
	costKey: ParleyCostKey,
	mastery: ParleyMasteryData | null,
	barterLevel: string,
	hasValuePack: boolean,
): number {
	if (!mastery) return 0;
	const base = mastery.baseCosts[costKey] ?? mastery.baseCosts.regular;
	const reduction = getMasteryReduction(barterLevel, mastery);
	const vpMul = hasValuePack ? 0.9 : 1.0;
	return parleyCostPerUnit(base, reduction, vpMul);
}

/** Parley depends on the island's cost key, independent of its map position. */
export function indexParleyCostKeys(data: IslandsData | null, layout: BarterMapLayout): ReadonlyMap<string, ParleyCostKey> {
	const keys = new Map<string, ParleyCostKey>();
	for (const nodes of [data?.nodes ?? [], layout.customNodes]) {
		for (const node of nodes) {
			if (!keys.has(node.id)) keys.set(node.id, node.parleyCostKey);
		}
	}
	return keys;
}

/** Sum of effective parley spent across all trades in a session, using session-snapshot level/VP */
export function totalParleySpent(
	session: RouteSession,
	mastery = get(parleyMasteryStore),
	costKeys?: ReadonlyMap<string, ParleyCostKey>,
): number {
	if (!mastery || session.trades.length === 0) return 0;
	const keys = costKeys ?? indexParleyCostKeys(get(islandsDataStore), get(barterMapLayoutStore));
	const reduction = getMasteryReduction(session.barterLevelAtStart, mastery);
	const vpMul = session.hasValuePackAtStart ? 0.9 : 1.0;
	let total = 0;
	for (const trade of session.trades) {
		const key = keys.get(trade.nodeId);
		if (key === undefined) continue;
		const base = mastery.baseCosts[key] ?? mastery.baseCosts.regular;
		total += parleyCostPerUnit(base, reduction, vpMul) * trade.qty;
	}
	return total;
}

// ============== Item lookup / autocomplete ==============

export interface TradeDefaults {
	tier: BarterTier;
	silverPerUnit: number;
	sp: boolean;
	itemId?: string;
}

/** Case-insensitive prefix-then-substring search, capped at `limit` */
export function findItemsByName(query: string, limit = 12): BarterItemDef[] {
	const data = get(barterItemsStore);
	if (!data || !query.trim()) return [];
	const q = query.trim().toLowerCase();
	const prefix: BarterItemDef[] = [];
	const sub: BarterItemDef[] = [];
	for (const item of data.items) {
		const lower = item.name.toLowerCase();
		if (lower.startsWith(q)) prefix.push(item);
		else if (lower.includes(q)) sub.push(item);
		if (prefix.length >= limit) break;
	}
	return [...prefix, ...sub].slice(0, limit);
}

/**
 * Resolve trade defaults from a known barter item id + the node's region.
 * Margoria-region nodes use the elevated great-ocean sell price for items flagged greatOcean.
 */
export function lookupTradeDefaults(itemId: string, nodeRegion: IslandRegion): TradeDefaults | null {
	const data = get(barterItemsStore);
	if (!data) return null;
	const item = data.items.find((i) => i.id === itemId);
	if (!item) return null;
	const tierProp = data.tierProperties[String(item.tier)];
	let silverPerUnit = tierProp?.npcSellPrice ?? 0;
	if (item.greatOcean && nodeRegion === "margoria") {
		silverPerUnit = data.t5GreatOceanNpcSellPrice ?? silverPerUnit;
	}
	return {
		tier: item.tier,
		silverPerUnit,
		sp: SP_ITEM_IDS.has(item.id),
		itemId: item.id,
	};
}

/** Default silver/unit for a tier when the user enters a freeform unknown item name */
export function tierDefaultSilver(tier: BarterTier): number {
	const data = get(barterItemsStore);
	if (!data) return 0;
	return data.tierProperties[String(tier)]?.npcSellPrice ?? 0;
}

// ============== Route Logs ==============

export const routeLogsStore = writable<RouteLog[]>([]);
export const routeLogsLoadingStore = writable<boolean>(true);

export async function loadRouteLogs(): Promise<void> {
	routeLogsLoadingStore.set(true);
	try {
		const logs = await loadFile<RouteLog[]>("bartering-routes:route log", "load_barter_route_log");
		routeLogsStore.set(logs);
		allowSaves(ROUTE_LOG_GUARD);
		// One-shot legacy migration: if there's a legacy barter_log.json file, fold it in.
		await migrateLegacyLog();
	} catch (error) {
		console.error("Failed to load route logs:", error);
		routeLogsStore.set([]);
		blockSaves(ROUTE_LOG_GUARD);
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_route_log() }), "error", 10000);
	} finally {
		routeLogsLoadingStore.set(false);
	}
}

export const ROUTE_LOG_PENDING_KEY = "bartering-routes:route log";

const saveRouteLogsNow = createOwedWrite(ROUTE_LOG_PENDING_KEY, async () => {
	if (savesBlocked(ROUTE_LOG_GUARD)) return;
	await invoke("save_barter_route_log", { logs: get(routeLogsStore) });
});

/** Save the route logs. Resolves false when the write fails or is blocked. */
async function saveRouteLogs(): Promise<boolean> {
	// The file could not be read this session: never overwrite it with the fallback.
	// False makes finalizeRoute keep the route open instead of crediting it.
	if (savesBlocked(ROUTE_LOG_GUARD)) {
		showToast(m.toast_load_failed_no_save({ label: m.recovered_label_route_log() }), "error", 10000);
		return false;
	}
	return saveRouteLogsNow();
}

export async function migrateLegacyLog(): Promise<void> {
	try {
		const legacy = await loadFile<BarterSession[] | null>("bartering:barter log", "migrate_legacy_barter_log");
		if (!legacy || legacy.length === 0) return;
		// Convert each old session into a no-trade RouteLog with legacy: true
		const converted: RouteLog[] = legacy.map((s) => {
			const startedAt = Date.parse(s.timestamp || s.date) || Date.now();
			return {
				id: s.id,
				date: s.date,
				startedAt,
				endedAt: startedAt,
				durationSeconds: 0,
				trades: [],
				totalSilver: s.silverEarned ?? 0,
				totalQty: s.totalBarters ?? 0,
				visitedNodeIds: [],
				label: undefined,
				parleyMax: s.parleyBudget || PARLEY_MAX_DEFAULT,
				parleySpent: s.parleySpent ?? 0,
				parleyRefilled: 0,
				barterLevelAtStart: s.barterLevel || "Beginner 1",
				hasValuePackAtStart: s.hasValuePack ?? false,
				legacy: true,
			};
		});
		routeLogsStore.update((logs) => [...converted, ...logs]);
		await saveRouteLogs();
		showToast(converted.length === 1 ? m.toast_legacy_migrated_one() : m.toast_legacy_migrated({ count: converted.length }), "success");
	} catch (error) {
		console.error("Legacy log migration failed:", error);
	}
}

export async function finalizeRoute(label?: string): Promise<RouteLog | null> {
	if (get(routeFinalizing)) return null;
	const session = get(currentRouteStore);
	if (!session || session.trades.length === 0) {
		showToast(m.toast_no_trades_to_log(), "error");
		return null;
	}
	routeFinalizing.set(true);
	try {
		const now = Date.now();
		const durationSeconds = elapsedSeconds(session, now);
		// totalQty is saved as i32, totalSilver as i64 (kept inside the safe integer range).
		const totalSilver = toWholeNonNegative(session.trades.reduce((a, t) => a + t.silverPerUnit * t.qty, 0));
		const totalQty = clampSavedInt(session.trades.reduce((a, t) => a + t.qty, 0));
		const parleySpent = totalParleySpent(session);
		const visitedNodeIds: string[] = [];
		for (const t of session.trades) {
			if (visitedNodeIds.at(-1) !== t.nodeId) visitedNodeIds.push(t.nodeId);
		}
		const log: RouteLog = {
			id: session.id,
			date: new Date(session.startedAt).toISOString().slice(0, 10),
			startedAt: session.startedAt,
			endedAt: now,
			durationSeconds,
			trades: session.trades,
			totalSilver,
			totalQty,
			visitedNodeIds,
			label: label?.trim() || undefined,
			parleyMax: session.parleyMax,
			parleySpent,
			parleyRefilled: session.parleyRefilled,
			barterLevelAtStart: session.barterLevelAtStart,
			hasValuePackAtStart: session.hasValuePackAtStart,
		};

		// Save the log FIRST. If it cannot be written the route stays open (nothing
		// is credited, nothing is cleared), so the user can retry without a double
		// credit and without losing the trades.
		routeLogsStore.update((logs) => [log, ...logs]);
		const toldBefore = lastWriteFailed(ROUTE_LOG_PENDING_KEY);
		if (!(await saveRouteLogs())) {
			// The save tells the user once per run of failures; a route that stays open
			// after the button was pressed needs its reason every time.
			if (toldBefore) showSaveFailure(m.toast_save_failed({ label: m.recovered_label_route_log() }), ROUTE_LOG_PENDING_KEY);
			routeLogsStore.update((logs) => logs.filter((l) => l.id !== log.id));
			return null;
		}

		// Only trades with a known item ID contribute to inventory.
		if (session.trades.some((trade) => trade.receiveItemId)) {
			barterInventoryStore.update((inv) => {
				const items = { ...inv.items };
				for (const { receiveItemId, qty } of session.trades) {
					if (receiveItemId) items[receiveItemId] = clampSavedInt((items[receiveItemId] ?? 0) + qty);
				}
				return { ...inv, items, lastUpdated: new Date().toISOString() };
			});
			// Persist inventory immediately after a route — bypasses the inventory store's debounce
			void saveBarterInventoryNow();
		}

		clearCurrentRoute();
		showToast(m.toast_route_logged(), "success");
		return log;
	} finally {
		routeFinalizing.set(false);
	}
}

export function deleteRouteLog(id: string): void {
	routeLogsStore.update((logs) => logs.filter((l) => l.id !== id));
	invalidateSessionPictures(["barter"], id);
	saveRouteLogs();
}

export function clearAllRouteLogs(): void {
	routeLogsStore.set([]);
	invalidateSessionPictures(["barter"]);
	saveRouteLogs();
}

// ============== UI state (session-only, not persisted) ==============

export const routeEditModeStore = writable<boolean>(false);
export const routeRegionFocusStore = writable<IslandRegion | null>(null);
export const routeOpenNodeStore = writable<string | null>(null);
