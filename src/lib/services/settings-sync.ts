/**
 * Cross-window settings sync — the pure rules (no Tauri, no stores).
 *
 * Three webviews (main, detached scratchpad, note editor) each run their own
 * settings store over one settings.json. Saving a whole snapshot let any of
 * them put back an older value of a key another window had changed, and no
 * window ever heard about the others' changes. The fix has two halves:
 *
 *   1. A window saves ONLY the keys it changed (`update_settings` in Rust
 *      merges them into the file under a lock and counts a revision).
 *   2. Rust then emits `settings-changed {source, revision, patch}`; every
 *      other window folds the patch into its store WITHOUT marking anything
 *      dirty — so a received change is never saved again (no save loop).
 *
 * Conflict rule, per key: the newest revision wins, and a key this window has
 * changed but not saved yet is left alone (its own save will land later, get
 * a newer revision, and reach the other windows the same way).
 *
 * While this window has a save in flight it does not yet know that save's
 * revision, so remote changes are held and replayed when the save returns.
 * The same holding covers the start-up gap between subscribing to the event
 * and loading the file.
 */

export type SettingsRecord = Record<string, unknown>;

export interface RemoteChange {
	revision: number;
	patch: SettingsRecord;
}

export interface SyncState {
	/** Keys changed here and not yet handed to a save. */
	dirty: Set<string>;
	/** Keys of the save currently awaiting Rust; null when none is running. */
	inFlight: Set<string> | null;
	/** Newest revision known per key (from our own saves or applied remotes). */
	keyRev: Map<string, number>;
	/** Revision the loaded file reflected; the floor for every key. -1 before load. */
	baseRev: number;
	/** False until the initial load is folded in. */
	loaded: boolean;
	/** Remote changes received while holding (not loaded, or save in flight). */
	stash: RemoteChange[];
	/** The patch of the save in flight (values as sent); null when none runs. */
	inFlightPatch: SettingsRecord | null;
	/** Last value known to be on disk, per key (load, our saves, applied remotes). */
	saved: SettingsRecord;
}

export function createSyncState(): SyncState {
	return {
		dirty: new Set(),
		inFlight: null,
		keyRev: new Map(),
		baseRev: -1,
		loaded: false,
		stash: [],
		inFlightPatch: null,
		saved: {},
	};
}

/**
 * The initial file has been read at `revision`; returns the held changes to
 * replay. `onDisk` is the file as read (before this window normalised it): the
 * starting point for "last value known saved".
 */
export function markLoaded(state: SyncState, revision: number, onDisk?: SettingsRecord): RemoteChange[] {
	state.baseRev = revision;
	state.loaded = true;
	if (onDisk) state.saved = { ...onDisk };
	return drainStash(state);
}

export function markDirty(state: SyncState, key: string): void {
	state.dirty.add(key);
}

/**
 * Start a save: returns the patch of dirty keys and moves them in flight, or
 * null when there is nothing to save or a save is already running (the caller
 * tries again when that one ends).
 */
export function beginSave(state: SyncState, settings: SettingsRecord): SettingsRecord | null {
	if (state.inFlight || !state.loaded || state.dirty.size === 0) return null;
	const patch: SettingsRecord = {};
	for (const key of state.dirty) patch[key] = settings[key];
	state.inFlight = state.dirty;
	state.inFlightPatch = patch;
	state.dirty = new Set();
	return patch;
}

/**
 * A save returned. `revision` is the one Rust gave it, or null when it failed
 * (its keys go back to dirty so the next save retries them). Returns the held
 * remote changes, to be passed through `applyRemote` in order.
 */
export function endSave(state: SyncState, revision: number | null): RemoteChange[] {
	const keys = state.inFlight;
	const patch = state.inFlightPatch;
	state.inFlight = null;
	state.inFlightPatch = null;
	if (keys) {
		for (const key of keys) {
			if (revision === null) state.dirty.add(key);
			else {
				state.keyRev.set(key, Math.max(state.keyRev.get(key) ?? -1, revision));
				if (patch && key in patch) state.saved[key] = patch[key];
			}
		}
	}
	return drainStash(state);
}

/** What happened to one key when a rejected patch was retried key by key. */
export type KeyOutcome = number | "rejected" | "failed";

/**
 * Rust turns a patch it cannot read into this error (nothing is written). Any
 * other failure (disk, lock) is transient and its keys stay worth retrying.
 */
export function isRejection(error: unknown): boolean {
	const text = typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
	return text.startsWith("Invalid settings patch") || text.startsWith("Settings patch must be");
}

/** One single-key patch per key, in order (the retry after a rejected patch). */
export function splitPatch(patch: SettingsRecord): SettingsRecord[] {
	return Object.keys(patch).map((key) => ({ [key]: patch[key] }));
}

/**
 * Close a save that was retried key by key. A key with a revision is saved; a
 * "failed" key goes back to dirty (try again later); a "rejected" key is
 * dropped from the dirty set for good. Returns the held remote changes to
 * replay, the dropped keys, and the last-saved value for each dropped key the
 * state knows (the caller puts these back into its store).
 */
export function endSaveKeyed(
	state: SyncState,
	outcomes: Record<string, KeyOutcome>,
): { held: RemoteChange[]; rejected: string[]; revert: SettingsRecord } {
	const keys = state.inFlight;
	const patch = state.inFlightPatch;
	state.inFlight = null;
	state.inFlightPatch = null;
	const rejected: string[] = [];
	const revert: SettingsRecord = {};
	if (keys) {
		for (const key of keys) {
			const outcome = outcomes[key] ?? "failed";
			if (typeof outcome === "number") {
				state.keyRev.set(key, Math.max(state.keyRev.get(key) ?? -1, outcome));
				if (patch && key in patch) state.saved[key] = patch[key];
			} else if (outcome === "failed") {
				state.dirty.add(key);
			} else {
				rejected.push(key);
				if (key in state.saved) revert[key] = state.saved[key];
			}
		}
	}
	return { held: drainStash(state), rejected, revert };
}

function drainStash(state: SyncState): RemoteChange[] {
	const held = state.stash;
	state.stash = [];
	return held;
}

/**
 * Fold a change saved by another window into `current`. Returns the next
 * settings and whether anything changed. Never marks a key dirty: that is the
 * loop guard — an applied remote change is not saved back.
 */
export function applyRemote(
	state: SyncState,
	current: SettingsRecord,
	change: RemoteChange,
): { next: SettingsRecord; changed: boolean } {
	if (!state.loaded || state.inFlight) {
		state.stash.push(change);
		return { next: current, changed: false };
	}
	let next = current;
	let changed = false;
	for (const [key, value] of Object.entries(change.patch)) {
		if (state.dirty.has(key)) continue;
		const known = Math.max(state.keyRev.get(key) ?? -1, state.baseRev);
		if (change.revision <= known) continue;
		state.keyRev.set(key, change.revision);
		state.saved[key] = value;
		if (!changed) next = { ...current };
		next[key] = value;
		changed = true;
	}
	return { next, changed };
}

/** True when a save is running or keys are waiting for one. */
export function hasPending(state: SyncState): boolean {
	return state.inFlight !== null || state.dirty.size > 0;
}
