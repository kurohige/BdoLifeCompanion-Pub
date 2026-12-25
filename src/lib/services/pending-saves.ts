/**
 * Registry of debounced work that must run before the app exits.
 *
 * Stores debounce their disk writes (300-700 ms). Exiting inside that window
 * killed the timer and lost the edit: log a craft, quit, the inventory change
 * was gone. A store that debounces registers a flusher here while a write is
 * pending (and clears it when the write runs); the exit path calls
 * `flushPendingSaves()` once and every pending write happens.
 *
 * `order` sorts the flushers: UI drafts that feed a store (the note editor's
 * field drafts) go first, store writes after them.
 *
 * A flusher must never call or wait for `flushPendingSaves`: that call waits for
 * the flusher, so neither would end.
 */

import { tellWhenSlow } from "./save-failure";

export { SAVE_WAIT_MS } from "./save-failure";

export const ORDER_DRAFTS = 0;
export const ORDER_STORES = 10;

interface Entry {
	order: number;
	flush: () => Promise<void> | void;
	/** Cancel the underlying timer without writing. */
	discard?: () => void;
}

const pending = new Map<string, Entry>();
const beforeFlush = new Map<string, () => void>();

/** Register work that must be captured at flush time even between timer ticks. */
export function captureBeforePendingSaveFlush(key: string, capture: () => void): () => void {
	beforeFlush.set(key, capture);
	return () => {
		if (beforeFlush.get(key) === capture) beforeFlush.delete(key);
	};
}

interface Running {
	entry: Entry;
	/** Resolves when it is over: true when it worked, or failed with nothing owed any more. */
	done: Promise<boolean>;
	/** Its change was discarded meanwhile: a failure is not owed and not reported. */
	dropped: boolean;
}

/**
 * Writes that have started and not returned yet, by key. Their entry has left
 * `pending`, so without this a flush would take a change that is not on disk yet
 * for saved.
 */
const running = new Map<string, Running>();

/** Keys whose last write failed: a save in a run of failures tells the user once. */
const failing = new Set<string>();

/** Set while "Clear All Data" deletes the files; resolves when it is over. */
let hold: { over: Promise<void>; release: () => void } | null = null;

/**
 * Start the write owed for `key`, after the one in progress for it (if any):
 * two writes of one file never run beside each other. The entry stays in
 * `pending` until the write starts, so a discard can still drop it, and goes
 * back there when it fails, unless a newer one took its place or it was discarded.
 *
 * Resolves to whether a write that started after this call worked (false: it was
 * dropped, or written by someone else who failed and was told); throws when the
 * write it ran itself fails.
 */
async function runOwed(key: string): Promise<boolean> {
	if (running.has(key) || hold) {
		await running.get(key)?.done;
		await hold?.over;
		// Someone else who waited started the newer write already.
		const newer = running.get(key);
		if (newer) return newer.done;
	}
	const entry = pending.get(key);
	if (!entry) return false; // dropped while it waited
	pending.delete(key);
	let settle: (worked: boolean) => void = () => undefined;
	const write: Running = { entry, done: new Promise((r) => (settle = r)), dropped: false };
	running.set(key, write);
	let worked = false;
	try {
		await tellWhenSlow(key, async () => entry.flush());
		worked = true;
		failing.delete(key);
		return true;
	} catch (e) {
		if (write.dropped) return false;
		failing.add(key);
		if (!pending.has(key)) pending.set(key, entry);
		throw e;
	} finally {
		running.delete(key);
		settle(worked || write.dropped);
	}
}

/** Mark `key` as having a write pending; `flush` performs it now. */
export function registerPendingSave(
	key: string,
	flush: () => Promise<void> | void,
	order: number = ORDER_STORES,
	discard?: () => void,
): void {
	pending.set(key, { order, flush, discard });
}

/** The pending write for `key` ran (or was dropped): nothing to flush. */
export function clearPendingSave(key: string): void {
	pending.delete(key);
	failing.delete(key);
}

/**
 * Drop pending writes WITHOUT running them: cancels their timers and empties
 * their entries. "Clear All Data" calls this right after deleting the files, so
 * a debounce armed before the delete cannot write the old data back. A write that
 * is running cannot be stopped, but it is not owed any more when it fails.
 * `shouldDiscard` picks which keys go (default: all); settings, which survive a
 * clear, are kept by the caller.
 */
export function discardPendingSaves(shouldDiscard: (key: string) => boolean = () => true): void {
	for (const key of new Set([...pending.keys(), ...running.keys()])) {
		if (!shouldDiscard(key)) continue;
		const write = running.get(key);
		const entry = pending.get(key) ?? write?.entry;
		if (write) write.dropped = true;
		clearPendingSave(key);
		try {
			entry?.discard?.();
		} catch (e) {
			console.error(`Failed to discard pending save "${key}":`, e);
		}
	}
}

/** Did the last write of `key` fail, with nothing dropped or written since? */
export function lastWriteFailed(key: string): boolean {
	return failing.has(key);
}

/** Keys whose write has started and not returned yet. */
export function runningSaveKeys(): string[] {
	return [...running.keys()];
}

/**
 * From now on no write of this registry starts, until `releaseWrites`. "Clear
 * All Data" deletes the files in between, so a save the user starts meanwhile
 * cannot put one back: it waits in `pending`, where the clear drops it.
 */
export function holdWrites(): void {
	if (hold) return;
	let release: () => void = () => undefined;
	const over = new Promise<void>((r) => (release = r));
	hold = { over, release };
}

export function releaseWrites(): void {
	hold?.release();
	hold = null;
}

export function pendingSaveKeys(): string[] {
	return [...pending.keys()];
}

export interface FlushOptions {
	/**
	 * Limit the call to some keys: the others are not started, not waited for and
	 * not returned. Closing a window asks for its notes only, so a settings save
	 * that hangs does not count as an unsaved note.
	 */
	wanted?: (key: string) => boolean;
	/** Answer after this long at the latest, naming what is not on disk by then. */
	limitMs?: number;
}

/**
 * Run every pending flusher, drafts first. One failing flusher is logged and
 * does not stop the rest. Each entry is removed before it runs, so a flusher
 * that re-registers itself (a draft feeding a store) is picked up in the same
 * call, in order. A flusher that THROWS is not retried in this call but stays
 * registered: its write is still owed, so the next flush tries it again.
 *
 * Every write is started before any is waited for, so one that hangs holds up
 * nothing but the answer. A write already in progress (started by a timer, by
 * `writeNow` or by another flush) is waited for too, and if it fails it counts
 * as this call's failure.
 *
 * Returns the keys that are not on disk (empty when everything is). With
 * `limitMs` that includes the writes still running: the backup uses it to
 * refuse to report a copy that lacks the last change. The exit path ignores the
 * answer and has its own time limit, so a failed or hung save never blocks
 * quitting.
 */
export async function flushPendingSaves({ wanted = () => true, limitMs }: FlushOptions = {}): Promise<string[]> {
	const failed = new Set<string>();
	for (const [key, capture] of [...beforeFlush]) {
		if (!wanted(key) || beforeFlush.get(key) !== capture) continue;
		try {
			capture();
		} catch (error) {
			console.error(`Failed to capture pending save "${key}":`, error);
			failed.add(key);
		}
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<"late">((r) => {
		if (limitMs !== undefined) timer = setTimeout(r, limitMs, "late");
	});
	const unsaved = () => {
		const waiting = [...pending.keys()].filter((k) => hold || failing.has(k));
		return [...new Set([...failed, ...running.keys(), ...waiting])].filter(wanted);
	};
	try {
		// Loop rather than snapshot: flushing a draft schedules a store write,
		// which registers a new entry that must also run before exit.
		for (let guard = 0; guard < 100; guard++) {
			// A key that failed in this call is not tried again in it.
			const next = [...pending.entries()]
				.filter(([k]) => wanted(k) && !failed.has(k) && !running.has(k))
				.sort((a, b) => a[1].order - b[1].order)[0];
			if (next && hold) {
				if ((await Promise.race([hold.over, late])) === "late") return unsaved();
				continue;
			}
			if (next) {
				const key = next[0];
				const ended = runOwed(key).catch((e) => {
					console.error(`Failed to flush pending save "${key}":`, e);
					failed.add(key);
				});
				// A flusher that threw before it waited for anything is over already.
				if (!running.has(key)) await ended;
				continue;
			}
			const inProgress = [...running.entries()].find(([k]) => wanted(k) && !failed.has(k));
			if (!inProgress) break;
			const [key, write] = inProgress;
			// A change made since that write started has its own turn in this loop,
			// and its write covers the older one.
			const newerWaits = pending.has(key);
			const worked = await Promise.race([write.done, late]);
			if (worked === "late") return unsaved();
			if (!worked && !newerWaits) failed.add(key);
		}
		return [...failed];
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Write `key` now, without a debounce, after a write of it that is still
 * running. `write` must read the CURRENT data when it runs, never a copy taken
 * at the call. A flush waits for it like for any other write, and a failed one
 * stays owed. Resolves to whether the data as it was at the call is on disk.
 */
export function writeNow(key: string, write: () => Promise<void>): Promise<boolean> {
	// This write takes along a change whose own timer is still waiting.
	pending.get(key)?.discard?.();
	registerPendingSave(key, write);
	return runOwed(key).catch(() => false);
}

/** Run the write waiting for `key` now, if there is one. A failure is not thrown. */
export async function flushPendingSave(key: string): Promise<void> {
	await runOwed(key).catch(() => false);
}

/**
 * Wrap a save in a debounce that registers itself here while pending.
 * Returns the trigger; calling it (re)starts the timer.
 */
export function debouncedPendingSave(
	key: string,
	save: () => Promise<void>,
	delay: number,
	onError: (e: unknown) => void,
): () => void {
	let timeout: ReturnType<typeof setTimeout> | null = null;
	const discard = () => {
		if (timeout) {
			clearTimeout(timeout);
			timeout = null;
		}
	};
	// Only started through runOwed, which keeps a failed write registered: the
	// next flush retries it.
	const run = async () => {
		discard(); // a timer armed meanwhile: this write takes its change along
		try {
			await save();
		} catch (e) {
			onError(e);
			throw e;
		}
	};
	const register = () => registerPendingSave(key, run, ORDER_STORES, discard);
	return () => {
		discard();
		timeout = setTimeout(() => {
			timeout = null;
			// Another write of the same key may have cleared the entry.
			register();
			// onError already told the user; a flush sees the failure itself.
			void runOwed(key).catch(() => undefined);
		}, delay);
		register();
	};
}
