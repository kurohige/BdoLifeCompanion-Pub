/**
 * Live crafting session — the status strip's running timer (spec 5a).
 *
 * The session is a stopwatch + counters, not a second log: every craft is
 * still written into the crafting log by the existing "Log a craft" flow
 * (addCraftingSession); a running session just accumulates what was logged
 * while it ran so the strip can show `elapsed · N crafted · rate/hr`.
 * A recipe-specific clock can also attach elapsed time to its log entries.
 */

import { writable, derived, get } from "svelte/store";
import { tickStore } from "./boss-timer";
import { finalizeCraftingTimer } from "./crafting-log";
import { generateId } from "$lib/utils/id";
import type { RecipeCategory } from "$lib/models/recipe";
import { isRecipeClock, type RecipeClock, type RecipeKey } from "$lib/models/session-sharing";

type TimedCraftMember = { logId: string; yielded: number };
type StoppedRecipeCraft = { clock: RecipeClock; elapsedMs: number };

export interface LiveCraftingSession {
	/** Identity of this run: an undo only touches the run it was logged in. */
	id: string;
	isPaused: boolean;
	category: RecipeCategory;
	/** Active ms accumulated across pauses. */
	accumulatedMs: number;
	/** Start of the current interval in this clock's time base. */
	resumedAtMs: number;
	/** Items crafted (inputs consumed) while the session ran. */
	crafted: number;
	/** Items yielded while the session ran. */
	yielded: number;
	recipeClock?: RecipeClock;
	members?: readonly TimedCraftMember[];
}

export const craftingSessionStore = writable<LiveCraftingSession | null>(null);
const stoppedRecipe = writable<StoppedRecipeCraft | null>(null);
export const stoppedRecipeCraftingSessionStore = { subscribe: stoppedRecipe.subscribe };
/** Status-strip shortcut only. History remains the source of the saved result. */
export const completedRecipeCraftingSessionStore = writable<RecipeClock | null>(null);
export const reviewRecipeCraftingSessionStore = writable<string | null>(null);

export function resetCraftingSessionsAfterClear(): void {
	craftingSessionStore.set(null);
	stoppedRecipe.set(null);
	completedRecipeCraftingSessionStore.set(null);
	reviewRecipeCraftingSessionStore.set(null);
}

function startSession(id: string, category: RecipeCategory, recipeClock?: RecipeClock): void {
	completedRecipeCraftingSessionStore.set(null);
	craftingSessionStore.set({
		id,
		isPaused: false,
		category,
		accumulatedMs: 0,
		resumedAtMs: recipeClock ? performance.now() : Date.now(),
		crafted: 0,
		yielded: 0,
		recipeClock,
	});
}

export function startCraftingSession(category: RecipeCategory): void {
	if (get(craftingSessionStore)?.recipeClock || get(stoppedRecipe)) return;
	startSession(generateId(), category);
}

/** Bind the actual selected category and recipe to the single crafting clock. */
export function startRecipeCraftingSession(key: RecipeKey): string | null {
	if (get(craftingSessionStore) || get(stoppedRecipe)) return null;
	const clock: RecipeClock = {
		category: key.category, recipeId: key.recipeId, timerId: generateId(), mixed: false,
	};
	if (!isRecipeClock(clock)) throw new TypeError("Invalid craft timer");
	startSession(clock.timerId, clock.category, clock);
	return clock.timerId;
}

function clockNow(session: LiveCraftingSession, wallNow = Date.now()): number {
	return session.recipeClock ? performance.now() : wallNow;
}

export function pauseCraftingSession(): void {
	craftingSessionStore.update((s) => {
		if (!s || s.isPaused) return s;
		return { ...s, isPaused: true, accumulatedMs: craftingSessionElapsedMs(s, clockNow(s)) };
	});
}

export function resumeCraftingSession(): void {
	craftingSessionStore.update((s) => {
		if (!s || !s.isPaused) return s;
		return { ...s, isPaused: false, resumedAtMs: clockNow(s) };
	});
}

/** Freeze the active interval once. An empty recipe clock stays in review. */
export function stopCraftingSession(): void {
	const session = get(craftingSessionStore);
	if (!session) return;
	const clock = session.recipeClock;
	const elapsedMs = Math.floor(craftingSessionElapsedMs(session, clockNow(session)));
	const members = session.members ?? [];
	if (clock && !clock.mixed) {
		if (members.length) {
			finalizeCraftingTimer(clock, elapsedMs, members);
			completedRecipeCraftingSessionStore.set(clock);
		}
		else stoppedRecipe.set({ clock, elapsedMs });
	}
	craftingSessionStore.set(null);
}

export function discardStoppedRecipeCraftingSession(timerId: string): boolean {
	if (get(stoppedRecipe)?.clock.timerId !== timerId) return false;
	stoppedRecipe.set(null);
	if (get(reviewRecipeCraftingSessionStore) === timerId) reviewRecipeCraftingSessionStore.set(null);
	return true;
}

/** Associate the one explicitly logged craft, using the duration frozen at Stop. */
export function linkStoppedRecipeCraft(timerId: string, member: TimedCraftMember): void {
	const stopped = get(stoppedRecipe);
	if (!stopped || stopped.clock.timerId !== timerId) return;
	stoppedRecipe.set(null);
	finalizeCraftingTimer(stopped.clock, stopped.elapsedMs, [member]);
	completedRecipeCraftingSessionStore.set(stopped.clock);
}

export function markCraftingSessionMixed(timerId: string): void {
	craftingSessionStore.update((s) => {
		if (s?.recipeClock?.timerId !== timerId) return s;
		return { ...s, recipeClock: { ...s.recipeClock, mixed: true } };
	});
}

/** Called by the "Log a craft" flow so a running session counts it. */
export function recordCraftInSession(crafted: number, yielded: number, member?: TimedCraftMember): void {
	craftingSessionStore.update((s) => {
		if (!s) return s;
		return {
			...s, crafted: s.crafted + crafted, yielded: s.yielded + yielded,
			members: member ? [...(s.members ?? []), member] : s.members,
		};
	});
}

/** Take a logged craft back out of the run it was counted in. Floors at 0; a different run is left alone. */
export function reverseCraftInSession(sessionId: string, crafted: number, yielded: number): void {
	craftingSessionStore.update((s) =>
		s && s.id === sessionId
			? { ...s, crafted: Math.max(0, s.crafted - crafted), yielded: Math.max(0, s.yielded - yielded) }
			: s,
	);
}

export function craftingSessionElapsedMs(s: LiveCraftingSession, nowMs: number): number {
	// The last shared tick can predate Resume by almost a second.
	return s.accumulatedMs + (s.isPaused ? 0 : Math.max(0, nowMs - s.resumedAtMs));
}

/** `HH:MM:SS` elapsed display, ticking on the shared 1s tick. */
export const craftingSessionDisplay = derived(
	[craftingSessionStore, tickStore],
	([$s, $tick]) => {
		if (!$s) return "";
		const total = Math.max(0, Math.floor(craftingSessionElapsedMs($s, clockNow($s, $tick)) / 1000));
		const h = Math.floor(total / 3600);
		const min = Math.floor((total % 3600) / 60);
		const sec = total % 60;
		return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
	},
);

/** Crafts per hour, guarded below one minute of runtime (mirrors Silver/hr). */
export const craftingSessionRate = derived(
	[craftingSessionStore, tickStore],
	([$s, $tick]) => {
		if (!$s) return null;
		const ms = craftingSessionElapsedMs($s, clockNow($s, $tick));
		if (ms < 60_000 || $s.crafted === 0) return null;
		return Math.round(($s.crafted * 3_600_000) / ms);
	},
);

export function isCraftingSessionActive(): boolean {
	return get(craftingSessionStore) !== null;
}
