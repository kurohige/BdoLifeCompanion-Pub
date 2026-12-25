import { get } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import type { FishingFile, GatheringFile } from "$lib/models/session-sharing";
import { buildItemIndex } from "$lib/services/item-usage";
import { ORDER_DRAFTS, discardPendingSaves, flushPendingSaves, registerPendingSave } from "$lib/services/pending-saves";
import { createFishingSessionStore, createGatheringSessionStore } from "./manual-sessions";

vi.mock("./fishing", async () => ({ fishingDataStore: (await import("svelte/store")).writable(null) }));
vi.mock("./item-info", async () => ({ itemIndexStore: (await import("svelte/store")).writable(null) }));
vi.mock("./toast", () => ({ showToast: vi.fn() }));

afterEach(() => {
	discardPendingSaves();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function fakeClock() {
	let mono = 0;
	let wall = 10000;
	return {
		options: { monotonicNow: () => mono, wallNow: () => wall },
		advance: (ms: number) => { mono += ms; wall += ms; },
	};
}

it("freezes active fishing time, excludes pauses and permits a real zero-catch outing", async () => {
	const clock = fakeClock();
	const commit = vi.fn(async (_file: FishingFile) => {});
	const store = createFishingSessionStore({ ...clock.options, makeId: () => "fish", commit });
	expect(store.start()).toBe(true);
	clock.advance(1000);
	expect(store.pause()).toBe(true);
	clock.advance(10000);
	expect(store.elapsedMs()).toBe(1000);
	expect(store.resume()).toBe(true);
	clock.advance(400);
	expect(store.stop()).toBe(true);
	clock.advance(200);
	expect(store.stop()).toBe(false);
	expect(store.setSilverReceived(0)).toBe(true);
	expect(await store.save()).toBe(true);
	expect(await store.save()).toBe(false);
	expect(commit).toHaveBeenCalledOnce();
	expect(get(store)).toMatchObject({
		draft: null, write: "idle",
		history: [{ id: "fish", elapsedMs: 1400, endedAtMs: 21400, catches: [], silverReceived: 0 }],
	});
});

it("combines known catches and Other fish and allows saved-name quantities when catalogs are absent", () => {
	const store = createFishingSessionStore({ commit: async () => {}, fishById: () => undefined });
	expect(store.restore({
		version: 1, history: [],
		draft: {
			state: "review", id: "fish", checkpointAtMs: 11, startedAtMs: 1, elapsedMs: 10,
			catches: [{ fishId: 20, name: "Saved fish", count: 4 }],
		},
	})).toBe(true);
	expect(store.addCatch(20, 2)).toBe(true);
	expect(store.addCatch(999, 1)).toBe(false);
	expect(store.addCatch(null, 3)).toBe(true);
	expect(store.addCatch(null, 4)).toBe(true);
	expect(store.setCatchCount(20, 2.5)).toBe(false);
	expect(store.setCatchCount(20, 2)).toBe(true);
	expect(get(store).draft?.catches).toEqual([
		{ fishId: 20, name: "Saved fish", count: 2 }, { fishId: null, name: "Other fish", count: 7 },
	]);
	expect(store.removeCatch(null)).toBe(true);
	expect(store.discard(false)).toBe(false);
	expect(store.restore({ version: 1, draft: null, history: [] })).toBe(false);
	expect(store.discard(true)).toBe(true);
	expect(get(store).draft).toBeNull();
});

it("keeps activity clocks independent and resumes a recovered draft without downtime", () => {
	const clock = fakeClock();
	const fish = createFishingSessionStore({ ...clock.options, commit: async () => {} });
	const gather = createGatheringSessionStore({ ...clock.options, commit: async () => {} });
	fish.start();
	clock.advance(700);
	gather.start();
	clock.advance(800);
	const checkpoint = fish.checkpoint();
	expect(checkpoint.draft?.elapsedMs).toBe(1500);
	expect(gather.stop()).toBe(true);
	clock.advance(60000);
	const recovered = createFishingSessionStore({ ...clock.options, commit: async () => {} });
	expect(recovered.restore(checkpoint)).toBe(true);
	expect(get(recovered).draft?.state).toBe("paused");
	expect(recovered.elapsedMs()).toBe(1500);
	recovered.resume();
	clock.advance(200);
	expect(recovered.elapsedMs()).toBe(1700);
	expect(gather.elapsedMs()).toBe(800);
});

it("requires a real local item for untimed Gathering and retries the same atomic save", async () => {
	const index = buildItemIndex({
		catalogs: [], ids: {}, groups: { herb: { label: "Herb", members: [] } },
		gathering: { oak: { name: "Oak Timber" } },
	});
	const commit = vi.fn<(file: GatheringFile, id: string) => Promise<void>>()
		.mockRejectedValueOnce(new Error("fake disk")).mockResolvedValue(undefined);
	const store = createGatheringSessionStore({ itemIndex: () => index, makeId: () => "gather", commit });
	expect(store.start(false)).toBe(true);
	expect(store.resume()).toBe(false);
	expect(await store.save()).toBe(false);
	expect(store.addItem("missing", 1)).toBe(false);
	expect(store.addItem("herb", 1)).toBe(false);
	expect(store.addItem("oak timber", 1)).toBe(true);
	expect(store.addItem("oak timber", Number.MAX_SAFE_INTEGER)).toBe(false);
	expect(store.setItemCount("oak timber", 3)).toBe(true);
	const first = store.save();
	expect(store.save()).toBe(first);
	expect(await first).toBe(false);
	expect(get(store)).toMatchObject({ write: "failed", history: [], draft: { id: "gather" } });
	expect(await store.retry()).toBe(true);
	expect(commit.mock.calls[0]).toEqual(commit.mock.calls[1]);
	expect(commit.mock.calls[1]).toEqual([{
		version: 1, draft: null, history: [{ id: "gather", items: [{ itemId: "oak timber", name: "Oak Timber", count: 3 }] }],
	}, "gather"]);
	expect(await store.retry()).toBe(false);
	expect(get(store).history).toHaveLength(1);
});

it("captures live time once a minute and when flushing, with UI drafts captured first", async () => {
	vi.useFakeTimers();
	let elapsed = 0;
	const order: string[] = [];
	const commit = vi.fn(async (_file: FishingFile) => { order.push("session"); });
	const store = createFishingSessionStore({
		monotonicNow: () => elapsed,
		wallNow: () => 10_000 + elapsed,
		commit,
		persistence: { key: "fishing-sessions", load: async () => ({ version: 1, draft: null, history: [] }) },
	});
	await store.init();
	expect(vi.getTimerCount()).toBe(0);
	store.start();
	await vi.advanceTimersByTimeAsync(0);
	elapsed = 59_000;
	await vi.advanceTimersByTimeAsync(elapsed);
	expect(commit).toHaveBeenCalledTimes(1);
	await expect(flushPendingSaves({ wanted: () => false })).resolves.toEqual([]);
	expect(commit).toHaveBeenCalledTimes(1);
	order.length = 0;
	registerPendingSave("ui", () => { order.push("ui"); }, ORDER_DRAFTS);
	await expect(flushPendingSaves()).resolves.toEqual([]);
	expect(order).toEqual(["ui", "session"]);
	expect(commit.mock.lastCall?.[0].draft?.elapsedMs).toBe(59_000);
	elapsed = 60_000;
	await vi.advanceTimersByTimeAsync(1000);
	expect(commit).toHaveBeenCalledTimes(3);
	expect(commit.mock.lastCall?.[0].draft?.elapsedMs).toBe(60_000);
	store.pause();
	await flushPendingSaves();
	expect(vi.getTimerCount()).toBe(0);
	store.resume();
	await vi.advanceTimersByTimeAsync(0);
	store.cleanup();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(vi.getTimerCount()).toBe(0);
	expect(commit).toHaveBeenCalledTimes(5);
});

it("commits the final stable ID on a registry retry and deletes only confirmed history", async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const commit = vi.fn(async (_file: FishingFile, _id: string) => {});
	const store = createFishingSessionStore({
		makeId: () => "stable",
		commit,
		persistence: { key: "fishing-sessions", load: async () => ({ version: 1, draft: null, history: [] }) },
	});
	await store.init();
	store.start();
	store.stop();
	await flushPendingSaves();
	commit.mockRejectedValueOnce(new Error("fake disk"));
	await expect(store.save()).resolves.toBe(false);
	expect(get(store)).toMatchObject({ draft: { id: "stable", state: "review" }, history: [], write: "failed" });
	const failed = commit.mock.lastCall;
	await expect(flushPendingSaves()).resolves.toEqual([]);
	expect(commit.mock.lastCall).toEqual(failed);
	expect(get(store)).toMatchObject({ draft: null, history: [{ id: "stable" }], write: "idle" });
	await expect(store.deleteHistory("stable", false)).resolves.toBe(false);
	await expect(store.deleteHistory("stable", true)).resolves.toBe(true);
	expect(commit.mock.lastCall?.[0]).toEqual({ version: 1, draft: null, history: [] });
	expect(get(store).history).toEqual([]);
	store.cleanup();
});

it("allows an explicit load retry, preserves a recovered draft, and ignores a late load after clear", async () => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const late = Promise.withResolvers<GatheringFile>();
	const file: GatheringFile = {
		version: 1, history: [], draft: { id: "saved", state: "running", checkpointAtMs: 88, elapsedMs: 14, items: [] },
	};
	const commit = vi.fn(async (_file: GatheringFile) => {});
	const load = vi.fn<() => Promise<GatheringFile>>().mockRejectedValueOnce(new Error("unreadable"))
		.mockResolvedValueOnce(file).mockReturnValue(late.promise);
	const persistence = { key: "gathering-sessions", load };
	const store = createGatheringSessionStore({ commit, persistence });
	await store.init();
	expect(store.start(false)).toBe(false);
	expect(commit).not.toHaveBeenCalled();
	await expect(store.retry()).resolves.toBe(true);
	expect(get(store).draft).toMatchObject({ id: "saved", state: "paused", elapsedMs: 14 });
	expect(commit).not.toHaveBeenCalled();
	store.cleanup();
	const clearing = createGatheringSessionStore({ commit, persistence });
	const loading = clearing.init();
	clearing.resetAfterClear();
	late.resolve(file);
	await loading;
	expect(get(clearing).draft).toBeNull();
	expect(clearing.start(false)).toBe(true);
	await flushPendingSaves();
	expect(commit.mock.lastCall?.[0].draft?.id).not.toBe("saved");
	clearing.cleanup();
});
