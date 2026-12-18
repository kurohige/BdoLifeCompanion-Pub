import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
	registerPendingSave,
	clearPendingSave,
	flushPendingSaves,
	pendingSaveKeys,
	debouncedPendingSave,
	discardPendingSaves,
	ORDER_DRAFTS,
	holdWrites,
	lastWriteFailed,
	releaseWrites,
} from "./pending-saves";

beforeEach(async () => {
	await flushPendingSaves();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("pending-saves", () => {
	it("flushes every pending write once and empties the registry", async () => {
		const a = vi.fn();
		const b = vi.fn();
		registerPendingSave("a", a);
		registerPendingSave("b", b);
		await flushPendingSaves();
		expect(a).toHaveBeenCalledOnce();
		expect(b).toHaveBeenCalledOnce();
		expect(pendingSaveKeys()).toEqual([]);
		await flushPendingSaves();
		expect(a).toHaveBeenCalledOnce();
	});

	it("a cleared key is not flushed", async () => {
		const a = vi.fn();
		registerPendingSave("a", a);
		clearPendingSave("a");
		await flushPendingSaves();
		expect(a).not.toHaveBeenCalled();
	});

	it("drafts run before stores, and a store write a draft schedules still runs", async () => {
		const calls: string[] = [];
		registerPendingSave("store-x", () => {
			calls.push("store-x");
		});
		registerPendingSave(
			"draft",
			() => {
				calls.push("draft");
				registerPendingSave("store-notes", () => {
					calls.push("store-notes");
				});
			},
			ORDER_DRAFTS,
		);
		await flushPendingSaves();
		expect(calls[0]).toBe("draft");
		expect(calls).toContain("store-notes");
		expect(calls).toContain("store-x");
	});

	it("one failing flusher does not stop the others, and is tried again by the next flush only", async () => {
		const ok = vi.fn();
		const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const bad = vi.fn().mockRejectedValueOnce(new Error("disk")).mockResolvedValue(undefined);
		registerPendingSave("bad", bad);
		registerPendingSave("ok", ok);
		await flushPendingSaves();
		expect(ok).toHaveBeenCalledOnce();
		expect(bad).toHaveBeenCalledOnce();
		expect(pendingSaveKeys()).toEqual(["bad"]);
		await flushPendingSaves();
		expect(bad).toHaveBeenCalledTimes(2);
		expect(pendingSaveKeys()).toEqual([]);
		spy.mockRestore();
	});

	it("debouncedPendingSave registers while waiting and writes once on flush", async () => {
		vi.useFakeTimers();
		const save = vi.fn().mockResolvedValue(undefined);
		const trigger = debouncedPendingSave("inv", save, 500, () => undefined);
		trigger();
		trigger();
		expect(pendingSaveKeys()).toEqual(["inv"]);
		await flushPendingSaves();
		expect(save).toHaveBeenCalledOnce();
		// The timer was cancelled by the flush: no second write.
		await vi.advanceTimersByTimeAsync(1000);
		expect(save).toHaveBeenCalledOnce();
	});

	it("debouncedPendingSave clears itself when the timer fires", async () => {
		vi.useFakeTimers();
		const save = vi.fn().mockResolvedValue(undefined);
		const trigger = debouncedPendingSave("q", save, 300, () => undefined);
		trigger();
		await vi.advanceTimersByTimeAsync(300);
		expect(save).toHaveBeenCalledOnce();
		expect(pendingSaveKeys()).toEqual([]);
	});

	it("discardPendingSaves cancels the timer and never writes", async () => {
		vi.useFakeTimers();
		const save = vi.fn().mockResolvedValue(undefined);
		const trigger = debouncedPendingSave("inv", save, 500, () => undefined);
		trigger();
		discardPendingSaves();
		expect(pendingSaveKeys()).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		await flushPendingSaves();
		expect(save).not.toHaveBeenCalled();
	});

	it("discardPendingSaves keeps the keys the predicate refuses", async () => {
		const keep = vi.fn();
		const drop = vi.fn();
		registerPendingSave("settings", keep);
		registerPendingSave("planner", drop);
		discardPendingSaves((k) => k !== "settings");
		await flushPendingSaves();
		expect(keep).toHaveBeenCalledOnce();
		expect(drop).not.toHaveBeenCalled();
	});
});

describe("flushPendingSaves reports failures (backup)", () => {
	it("returns the key of a flusher that throws, and keeps it for the next flush", async () => {
		let fail = true;
		const flush = vi.fn(async () => {
			if (fail) throw new Error("disk");
		});
		registerPendingSave("store", flush);
		expect(await flushPendingSaves()).toEqual(["store"]);
		expect(pendingSaveKeys()).toEqual(["store"]);
		fail = false;
		expect(await flushPendingSaves()).toEqual([]); // success after a retry
		expect(pendingSaveKeys()).toEqual([]);
	});

	it("a debounced store that toasts its failure still reports it to the flush", async () => {
		const onError = vi.fn();
		let fail = true;
		const trigger = debouncedPendingSave("toasting", async () => {
			if (fail) throw new Error("disk");
		}, 500, onError);
		trigger();
		expect(await flushPendingSaves()).toEqual(["toasting"]);
		expect(onError).toHaveBeenCalledOnce();
		fail = false;
		expect(await flushPendingSaves()).toEqual([]);
		expect(pendingSaveKeys()).toEqual([]);
	});

	it("a timer save that failed is still owed to the next flush", async () => {
		vi.useFakeTimers();
		let fail = true;
		const save = vi.fn(async () => {
			if (fail) throw new Error("disk");
		});
		debouncedPendingSave("timer", save, 100, () => undefined)();
		await vi.advanceTimersByTimeAsync(150);
		expect(save).toHaveBeenCalledOnce();
		fail = false;
		expect(await flushPendingSaves()).toEqual([]);
		expect(save).toHaveBeenCalledTimes(2);
	});

	it("exit path: a failure never throws and does not loop", async () => {
		const bad = vi.fn(async () => {
			throw new Error("x");
		});
		const good = vi.fn();
		registerPendingSave("bad", bad);
		registerPendingSave("good", good);
		await expect(flushPendingSaves()).resolves.toEqual(["bad"]);
		expect(bad).toHaveBeenCalledOnce();
		expect(good).toHaveBeenCalledOnce();
		clearPendingSave("bad");
	});
});

describe("a write in progress", () => {
	/** A debounced store whose write takes `ms` and then works or fails. */
	function slowStore(key: string, ms: number) {
		const s = { value: "", disk: "", fail: false, writes: 0, running: 0, most: 0, onError: vi.fn() };
		const trigger = debouncedPendingSave(key, async () => {
			const sent = s.value;
			const fail = s.fail;
			s.writes++;
			s.most = Math.max(s.most, ++s.running);
			await new Promise((r) => setTimeout(r, ms));
			s.running--;
			if (fail) throw new Error("disk");
			s.disk = sent;
		}, 500, s.onError);
		const edit = (value: string) => {
			s.value = value;
			trigger();
		};
		return Object.assign(s, { edit });
	}
	const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});
	afterEach(() => {
		discardPendingSaves();
		vi.restoreAllMocks();
	});

	it("started by the timer: the flush waits for it and reports it when it fails, with one message", async () => {
		const s = slowStore("inv", 1000);
		s.fail = true;
		s.edit("a");
		await run(600);
		expect(s.running).toBe(1);
		const flush = flushPendingSaves();
		await run(1000);
		expect(await flush).toEqual(["inv"]);
		expect(s.writes).toBe(1);
		expect(s.onError).toHaveBeenCalledOnce();
		// Still owed: the next flush tries again.
		s.fail = false;
		const next = flushPendingSaves();
		await run(1000);
		expect(await next).toEqual([]);
		expect(s.disk).toBe("a");
	});

	it("started by the timer: no failure when it works, and the flush is over only then", async () => {
		const s = slowStore("inv", 1000);
		s.edit("a");
		await run(600);
		const done = vi.fn();
		const flush = flushPendingSaves().finally(done);
		await run(800);
		expect(done).not.toHaveBeenCalled();
		await run(200);
		expect(await flush).toEqual([]);
		expect(s.disk).toBe("a");
		expect(s.writes).toBe(1);
	});

	it("started by another flush: the second flush reports the same failure without a second write", async () => {
		const s = slowStore("inv", 1000);
		s.fail = true;
		s.edit("a");
		const first = flushPendingSaves();
		await run(100);
		const second = flushPendingSaves();
		await run(1000);
		expect(await first).toEqual(["inv"]);
		expect(await second).toEqual(["inv"]);
		expect(s.writes).toBe(1);
		expect(s.onError).toHaveBeenCalledOnce();
		expect(pendingSaveKeys()).toEqual(["inv"]);
	});

	it("a failure the first flush already had is seen by a second flush that starts before the first ends", async () => {
		const bad = vi.fn(async () => {
			throw new Error("disk");
		});
		registerPendingSave("bad", bad);
		const s = slowStore("slow", 1000);
		s.edit("a");
		const first = flushPendingSaves();
		await run(100);
		const second = flushPendingSaves();
		await run(1000);
		expect(await first).toEqual(["bad"]);
		expect(await second).toEqual(["bad"]);
		expect(bad).toHaveBeenCalledTimes(2); // once per flush
	});

	it("an edit made meanwhile is written after it, never beside it", async () => {
		const s = slowStore("inv", 2000);
		s.edit("a");
		await run(600);
		s.edit("b");
		await run(600); // the second timer fires while the first write still runs
		expect(s.writes).toBe(1);
		await run(5000);
		expect(s.disk).toBe("b");
		expect(s.writes).toBe(2);
		expect(s.most).toBe(1);
		expect(pendingSaveKeys()).toEqual([]);
	});

	it("a flush still writes the edit made meanwhile, also when the write before it fails", async () => {
		const s = slowStore("inv", 1000);
		s.fail = true;
		s.edit("a");
		await run(600);
		s.fail = false;
		s.edit("b");
		const flush = flushPendingSaves();
		await run(3000);
		expect(await flush).toEqual([]);
		expect(s.disk).toBe("b");
		expect(s.most).toBe(1);
	});

	it("a flush and a timer waiting for the same write try the newer edit once between them", async () => {
		const s = slowStore("inv", 2000);
		s.edit("a");
		await run(600);
		s.edit("b");
		const flush = flushPendingSaves();
		await run(600); // now the timer of "b" waits too, behind the flush
		s.fail = true;
		await run(6000);
		expect(await flush).toEqual(["inv"]);
		expect(s.writes).toBe(2);
		expect(s.onError).toHaveBeenCalledOnce();
	});

	it("a write waiting its turn is dropped by a discard", async () => {
		const s = slowStore("inv", 2000);
		s.edit("a");
		await run(600);
		s.edit("b");
		await run(600);
		discardPendingSaves();
		await run(5000);
		expect(s.writes).toBe(1);
		expect(s.disk).toBe("a");
	});

	it("one that hangs does not keep the other data from being written", async () => {
		const stuck = slowStore("stuck", 60_000);
		stuck.edit("a");
		await run(600);
		const other = vi.fn();
		registerPendingSave("other", other);
		const flush = flushPendingSaves(); // the exit path stops waiting by its own limit
		await run(0);
		expect(other).toHaveBeenCalledOnce();
		await run(60_000);
		expect(await flush).toEqual([]);
	});

	it("the timer still writes when another write of the same data cleared the entry", async () => {
		const s = slowStore("inv", 10);
		s.edit("a");
		clearPendingSave("inv");
		await run(600);
		expect(s.disk).toBe("a");
	});
});

describe("a flush limited to some keys", () => {
	const wanted = (k: string) => k.startsWith("note");
	/** Writes that do not return until the test is over. */
	let end: (() => void)[] = [];
	const never = () => new Promise<void>((r) => end.push(r));
	const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});
	afterEach(() => {
		releaseWrites();
		discardPendingSaves();
		end.forEach((e) => e());
		end = [];
		vi.restoreAllMocks();
	});

	it("does not start, wait for or name the others", async () => {
		const settings = vi.fn(never);
		const notes = vi.fn();
		registerPendingSave("settings-a", settings);
		registerPendingSave("notes-a", notes);
		expect(await flushPendingSaves({ wanted })).toEqual([]);
		expect(notes).toHaveBeenCalledOnce();
		expect(settings).not.toHaveBeenCalled();
		// Running already, or failed before: the same.
		registerPendingSave("other-a", async () => {
			throw new Error("disk");
		});
		void flushPendingSaves();
		await run(0);
		expect(settings).toHaveBeenCalledOnce();
		expect(lastWriteFailed("other-a")).toBe(true);
		expect(await flushPendingSaves({ wanted })).toEqual([]);
	});

	it("names only its own at the limit", async () => {
		registerPendingSave("settings-b", never);
		registerPendingSave("notes-b", never);
		void flushPendingSaves();
		const flush = flushPendingSaves({ wanted, limitMs: 100 });
		await run(100);
		expect(await flush).toEqual(["notes-b"]);
	});

	it("while writes are held: waits for and names only its own", async () => {
		holdWrites();
		registerPendingSave("settings-c", never);
		expect(await flushPendingSaves({ wanted })).toEqual([]);
		const write = vi.fn();
		registerPendingSave("notes-c", write);
		const flush = flushPendingSaves({ wanted, limitMs: 100 });
		await run(100);
		expect(await flush).toEqual(["notes-c"]);
		const later = flushPendingSaves({ wanted, limitMs: 100 });
		releaseWrites();
		expect(await later).toEqual([]);
		expect(write).toHaveBeenCalledOnce();
	});
});

describe("a write that is running when its change is discarded", () => {
	it("is not owed, not a failure and not started again when it fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let fail: () => void = () => undefined;
		const cancel = vi.fn();
		const write = vi.fn(() => new Promise<void>((_, reject) => (fail = () => reject(new Error("disk")))));
		registerPendingSave("notes-d", write, undefined, cancel);
		const flush = flushPendingSaves();
		discardPendingSaves();
		expect(cancel).toHaveBeenCalledOnce();
		fail();
		expect(await flush).toEqual([]);
		expect(pendingSaveKeys()).toEqual([]);
		expect(lastWriteFailed("notes-d")).toBe(false);
		expect(write).toHaveBeenCalledOnce();
		vi.restoreAllMocks();
	});
});

it("a draft that takes its time still reaches the store's write", async () => {
	let text = "";
	const disk: string[] = [];
	const store = async () => void disk.push(text);
	registerPendingSave("store-e", store);
	registerPendingSave("draft-e", async () => {
		await new Promise((r) => setTimeout(r, 5));
		text = "draft";
		registerPendingSave("store-e", store);
	}, ORDER_DRAFTS);
	expect(await flushPendingSaves()).toEqual([]);
	expect(disk.at(-1)).toBe("draft");
});
