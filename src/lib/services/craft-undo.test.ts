import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("$lib/stores/settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});

import { getCraftLogConflict, logCraft, undoLoggedCraft } from "./craft-undo";
import { selectCraftResult } from "./craft-session-result";
import { craftSilver } from "./market-prices";
import { inventoryStore } from "$lib/stores/inventory";
import {
	craftingLogStore, clearCraftingLog, deleteCraftingSession, pendingCraftSharingStore, retryCraftingLogSave,
} from "$lib/stores/crafting-log";
import {
	craftingSessionStore, discardStoppedRecipeCraftingSession, pauseCraftingSession, resumeCraftingSession,
	startCraftingSession, startRecipeCraftingSession, stopCraftingSession, stoppedRecipeCraftingSessionStore,
} from "$lib/stores/crafting-session";
import { flushPendingSaves } from "$lib/services/pending-saves";
import type { Recipe } from "$lib/models/recipe";
import type { RecipeKey } from "$lib/models/session-sharing";

const recipe = (name: string, ingredients: Array<{ itemId: string; amount: number }>): Recipe =>
	({ id: name.toLowerCase(), name, category: "cooking", ingredients }) as unknown as Recipe;

const BEER = recipe("Beer", [
	{ itemId: "Barley", amount: 2 },
	{ itemId: "Sugar", amount: 1 },
]);

function stock(o: Record<string, number>) {
	inventoryStore.set(new Map(Object.entries(o)));
}
const inv = () => Object.fromEntries(get(inventoryStore));
const input = (r: Recipe, crafted: number, yielded = crafted) => ({
	recipe: r,
	category: "cooking",
	mastery: 1000,
	crafted,
	yielded,
	canCraft: 0,
});

beforeEach(() => {
	invoke.mockReset();
	invoke.mockResolvedValue(undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	craftingLogStore.set([]);
	stopCraftingSession();
	stock({});
});
afterEach(async () => {
	await flushPendingSaves();
	stopCraftingSession();
	const stopped = get(stoppedRecipeCraftingSessionStore);
	if (stopped) discardStoppedRecipeCraftingSession(stopped.clock.timerId);
	vi.restoreAllMocks();
});

describe("logCraft", () => {
	it("logs, takes ingredients and adds the product", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3, 4));
		expect(inv()).toEqual({ barley: 4, sugar: 2, beer: 4 });
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(get(craftingLogStore)[0].id).toBe(h.logId);
		expect(h.productAdded).toBe(4);
		expect(Object.fromEntries(h.taken)).toEqual({ barley: 6, sugar: 3 });
	});

	it("records only what a short slot really took", () => {
		stock({ barley: 3, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		expect(Object.fromEntries(h.taken)).toEqual({ barley: 3, sugar: 3 });
		expect(inv()).toEqual({ sugar: 2, beer: 3 });
	});
});

describe("undoLoggedCraft", () => {
	it("gives back the exact stock from before", () => {
		stock({ barley: 10, sugar: 5, rock: 7 });
		const before = inv();
		const h = logCraft(input(BEER, 3, 4));
		expect(undoLoggedCraft(h)).toEqual({ status: "undone" });
		expect(inv()).toEqual(before);
		expect(get(craftingLogStore)).toHaveLength(0);
	});

	it("short stock: gives back only what was taken", () => {
		stock({ barley: 3 });
		const h = logCraft(input(BEER, 3));
		undoLoggedCraft(h);
		expect(inv()).toEqual({ barley: 3 });
	});

	it("applies deltas to the current stock, not a snapshot", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 2)); // barley 6, sugar 3, beer 2
		stock({ ...inv(), barley: 100, gold: 9 }); // owner edits stock afterwards
		undoLoggedCraft(h);
		expect(inv()).toEqual({ barley: 104, sugar: 5, gold: 9 });
	});

	it("refuses when part of the product is gone, and changes nothing", () => {
		stock({ barley: 10, sugar: 5 });
		startCraftingSession("cooking");
		const h = logCraft(input(BEER, 3)); // beer 3
		stock({ ...inv(), beer: 2 });
		const before = inv();
		expect(undoLoggedCraft(h)).toEqual({ status: "product-used" });
		expect(inv()).toEqual(before);
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(get(craftingSessionStore)).toMatchObject({ crafted: 3, yielded: 3 });
	});

	it("exactly productAdded left still undoes", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		expect(undoLoggedCraft(h).status).toBe("undone");
		expect(inv()).toEqual({ barley: 10, sugar: 5 });
	});

	it("Beer then Soup: undoing Beer first is refused, then Soup then Beer restores all", () => {
		const SOUP = recipe("Soup", [{ itemId: "Beer", amount: 1 }]);
		stock({ barley: 50 });
		const beerH = logCraft(input({ ...BEER, ingredients: [{ itemId: "Barley", amount: 1 }] } as Recipe, 10));
		const soupH = logCraft(input(SOUP, 10)); // beer 0, soup 10
		const before = inv();
		expect(undoLoggedCraft(beerH).status).toBe("product-used");
		expect(inv()).toEqual(before);
		expect(undoLoggedCraft(soupH).status).toBe("undone");
		expect(undoLoggedCraft(beerH).status).toBe("undone");
		expect(inv()).toEqual({ barley: 50 });
		expect(get(craftingLogStore)).toHaveLength(0);
	});

	it("Beer undone alone after it was used: nothing appears from nowhere", () => {
		const SOUP = recipe("Soup", [{ itemId: "Beer", amount: 1 }]);
		stock({ barley: 50 });
		const beerH = logCraft(input(recipe("Beer", [{ itemId: "Barley", amount: 1 }]), 10));
		logCraft(input(SOUP, 10));
		undoLoggedCraft(beerH);
		expect(inv()).toEqual({ barley: 40, soup: 10 }); // refused: no Barley appears
	});

	it("inventory cleared, then undo: refused, nothing returns", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		stock({});
		expect(undoLoggedCraft(h).status).toBe("product-used");
		expect(inv()).toEqual({});
		expect(get(craftingLogStore)).toHaveLength(1);
	});

	it("one product used out of several: that craft is refused, the other undoes", () => {
		stock({ barley: 20, sugar: 10 });
		const a = logCraft(input(BEER, 2));
		const b = logCraft(input(BEER, 3)); // beer 5
		stock({ ...inv(), beer: 2 }); // 3 used
		expect(undoLoggedCraft(b).status).toBe("product-used");
		expect(undoLoggedCraft(a).status).toBe("undone"); // 2 >= 2
		expect(inv().beer).toBeUndefined();
	});

	it("product that is also an ingredient: enough stock undoes, not enough refuses", () => {
		const loop = recipe("Loop", [{ itemId: "Loop", amount: 1 }]);
		stock({ loop: 2 });
		const h = logCraft(input(loop, 2, 1)); // loop 0 -> 1
		stock({ loop: 0 });
		expect(undoLoggedCraft(h).status).toBe("product-used");
		expect(inv()).toEqual({ loop: 0 });
		stock({ loop: 1 });
		expect(undoLoggedCraft(h).status).toBe("undone");
		expect(inv()).toEqual({ loop: 2 });
	});

	it("productAdded of 0 (stock at the cap) undoes without taking product", () => {
		stock({ barley: 10, sugar: 5, beer: 2147483647 });
		const h = logCraft(input(BEER, 1, 5));
		expect(h.productAdded).toBe(0);
		expect(undoLoggedCraft(h).status).toBe("undone");
		expect(inv()).toEqual({ barley: 10, sugar: 5, beer: 2147483647 });
	});

	it("an item that is both product and ingredient", () => {
		const loop = recipe("Loop", [{ itemId: "Loop", amount: 1 }, { itemId: "Salt", amount: 1 }]);
		stock({ loop: 5, salt: 5 });
		const before = inv();
		const h = logCraft(input(loop, 2, 3)); // loop 5-2+3 = 6
		expect(inv()).toEqual({ loop: 6, salt: 3 });
		undoLoggedCraft(h);
		expect(inv()).toEqual(before);
	});

	it("changes nothing when the log row is gone", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		clearCraftingLog();
		const after = inv();
		expect(undoLoggedCraft(h)).toEqual({ status: "nothing" });
		expect(inv()).toEqual(after);
	});

	it("a second undo of the same craft does nothing", () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		undoLoggedCraft(h);
		const after = inv();
		expect(undoLoggedCraft(h).status).toBe("nothing");
		expect(inv()).toEqual(after);
	});

	it("two crafts undo in any order, each its own", () => {
		stock({ barley: 20, sugar: 10 });
		const before = inv();
		const a = logCraft(input(BEER, 2));
		const b = logCraft(input(BEER, 3));
		undoLoggedCraft(a);
		expect(get(craftingLogStore).map((s) => s.id)).toEqual([b.logId]);
		undoLoggedCraft(b);
		expect(inv()).toEqual(before);
	});

	it("reverses the counters of the same running session only", () => {
		stock({ barley: 20, sugar: 10 });
		startCraftingSession("cooking");
		const h = logCraft(input(BEER, 3, 4));
		expect(get(craftingSessionStore)).toMatchObject({ crafted: 3, yielded: 4 });
		undoLoggedCraft(h);
		expect(get(craftingSessionStore)).toMatchObject({ crafted: 0, yielded: 0 });
	});

	it("leaves a different running session alone and never goes below 0", () => {
		stock({ barley: 20, sugar: 10 });
		startCraftingSession("cooking");
		const h = logCraft(input(BEER, 3));
		startCraftingSession("cooking"); // a new run replaced it
		logCraft(input(BEER, 1));
		undoLoggedCraft(h);
		expect(get(craftingSessionStore)).toMatchObject({ crafted: 1, yielded: 1 });
	});

	it("with no run at log time, a later run is untouched", () => {
		stock({ barley: 20, sugar: 10 });
		const h = logCraft(input(BEER, 3));
		startCraftingSession("cooking");
		undoLoggedCraft(h);
		expect(get(craftingSessionStore)).toMatchObject({ crafted: 0, yielded: 0 });
	});

	it("the counter floors at 0", () => {
		stock({ barley: 20, sugar: 10 });
		startCraftingSession("cooking");
		const h = logCraft(input(BEER, 3));
		craftingSessionStore.update((s) => (s ? { ...s, crafted: 1 } : s));
		undoLoggedCraft(h);
		expect(get(craftingSessionStore)?.crafted).toBe(0);
	});

	it("saves the inventory once per step", async () => {
		stock({ barley: 10, sugar: 5 });
		const h = logCraft(input(BEER, 3));
		await flushPendingSaves();
		undoLoggedCraft(h);
		await flushPendingSaves();
		expect(invoke.mock.calls.filter((c) => c[0] === "save_inventory").length).toBeGreaterThanOrEqual(2);
	});
});

describe("silver of a logged craft", () => {
	it("a priced craft saves silver: price of one product x amount yielded", () => {
		stock({ barley: 10, sugar: 5 });
		logCraft({ ...input(BEER, 3, 4), silver: craftSilver(1_500_000, 4) });
		expect(get(craftingLogStore)[0].silverEarned).toBe(6_000_000);
	});

	it("an unpriced craft has no silverEarned field at all, never 0", () => {
		stock({ barley: 10, sugar: 5 });
		logCraft({ ...input(BEER, 3, 4), silver: craftSilver(null, 4) });
		const row = get(craftingLogStore)[0];
		expect("silverEarned" in row).toBe(false);
	});

	it("undo removes the row and its silver; old rows keep what they have", () => {
		stock({ barley: 10, sugar: 5 });
		craftingLogStore.set([{ id: "old", timestamp: "2026-01-01T00:00:00Z", recipeId: "x", recipeName: "X", category: "cooking", mastery: 0, crafted: 1, yielded: 1, canCraft: 0 }]);
		const h = logCraft({ ...input(BEER, 3), silver: 900 });
		expect(get(craftingLogStore).map((s) => s.silverEarned)).toEqual([900, undefined]);
		expect(undoLoggedCraft(h).status).toBe("undone");
		expect(get(craftingLogStore).map((s) => s.id)).toEqual(["old"]);
		expect("silverEarned" in get(craftingLogStore)[0]).toBe(false);
	});
});

describe("recipe timer results", () => {
	const beer: RecipeKey = { category: "cooking", recipeId: BEER.id };
	let now = 0;
	const timed = (timerId: string, key = beer) => selectCraftResult(
		get(craftingLogStore), { kind: "timedRecipe", ...key, timerId }, get(pendingCraftSharingStore),
	);
	const entry = (entryId: string, key = beer) => selectCraftResult(
		get(craftingLogStore), { kind: "craft", ...key, entryId }, get(pendingCraftSharingStore),
	);
	const logSaves = () => invoke.mock.calls.filter(([cmd]) => cmd === "save_crafting_log");

	beforeEach(() => {
		now = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		stock({ barley: 200, sugar: 100 });
	});

	it("combines Beer rows from one timer, includes paused logs and measures active time once", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		expect(startRecipeCraftingSession({ ...beer, recipeId: "ignored" })).toBeNull();
		startCraftingSession("furniture");
		expect(get(craftingSessionStore)?.id).toBe(timerId);
		const first = logCraft(input(BEER, 20, 150));
		now = 20_000;
		pauseCraftingSession();
		now = 999_000;
		const second = logCraft(input(BEER, 15, 95));
		resumeCraftingSession();
		now += 10_000;
		await flushPendingSaves();
		const writesBeforeStop = logSaves().length;
		stopCraftingSession();
		expect(timed(timerId)).toBeNull();
		now += 50_000;
		stopCraftingSession();
		await flushPendingSaves();
		expect(logSaves()).toHaveLength(writesBeforeStop + 1);
		expect(timed(timerId)).toMatchObject({ yielded: 245, elapsedMs: 30_000, entryIds: [second.logId, first.logId] });
		expect(entry(first.logId)).toMatchObject({ yielded: 150 });
		expect(entry(first.logId)).not.toHaveProperty("elapsedMs");

		const laterId = startRecipeCraftingSession(beer)!;
		const third = logCraft(input(BEER, 10, 78));
		now += 5000;
		stopCraftingSession();
		await flushPendingSaves();
		expect(timed(timerId)?.yielded).toBe(245);
		expect(entry(third.logId)).toMatchObject({ yielded: 78, elapsedMs: 5000 });
		expect(inv()).toEqual({ barley: 110, sugar: 55, beer: 323 });

		expect(undoLoggedCraft(first)).toEqual({ status: "undone" });
		expect(undoLoggedCraft(first)).toEqual({ status: "nothing" });
		expect(timed(timerId)).toBeNull();
		await flushPendingSaves();
		expect(timed(timerId)).toMatchObject({ yielded: 95, entryIds: [second.logId] });
		expect(timed(timerId)).not.toHaveProperty("elapsedMs");
		expect(entry(second.logId)).not.toHaveProperty("elapsedMs");
		deleteCraftingSession(second.logId);
		await flushPendingSaves();
		expect(timed(timerId)).toBeNull();
		expect(timed(laterId)?.yielded).toBe(78);
	});

	it("keeps a frozen empty timer until explicitly linked or discarded", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		now = 5000;
		stopCraftingSession();
		now = 80_000;
		stopCraftingSession();
		expect(get(stoppedRecipeCraftingSessionStore)).toMatchObject({ clock: { timerId }, elapsedMs: 5000 });
		expect(logSaves()).toHaveLength(0);
		const separate = logCraft(input(BEER, 1, 2));
		expect(get(craftingLogStore)[0].timing).toBeUndefined();
		expect(() => logCraft(input(BEER, 1, 6), { stoppedTimerId: "old" })).toThrow();
		const linked = logCraft(input(BEER, 2, 6), { stoppedTimerId: timerId });
		expect(() => logCraft(input(BEER, 2, 6), { stoppedTimerId: timerId })).toThrow();
		await flushPendingSaves();
		expect(get(stoppedRecipeCraftingSessionStore)).toBeNull();
		expect(timed(timerId)).toMatchObject({ elapsedMs: 5000, yielded: 6, entryIds: [linked.logId] });
		expect(entry(separate.logId)).not.toHaveProperty("elapsedMs");

		const discard = startRecipeCraftingSession(beer)!;
		stopCraftingSession();
		expect(discardStoppedRecipeCraftingSession(timerId)).toBe(false);
		expect(discardStoppedRecipeCraftingSession(discard)).toBe(true);
		expect(timed(discard)).toBeNull();
		expect(get(craftingLogStore)).toHaveLength(2);
	});

	it("requires an explicit choice for a different craft and suppresses mixed time", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		const first = logCraft(input(BEER, 1, 2));
		const other = input(recipe("Tea", []), 1, 1);
		expect(getCraftLogConflict(other)).toMatchObject({ timerId });
		expect(() => logCraft(other)).toThrow();
		expect(inv()).not.toHaveProperty("tea");
		const separate = logCraft(other, { conflict: "log-separately" });
		expect(get(craftingSessionStore)?.recipeClock?.mixed).toBe(true);
		now = 10_000;
		stopCraftingSession();
		await flushPendingSaves();
		expect(timed(timerId)).toBeNull();
		expect(entry(first.logId)).toMatchObject({ yielded: 2 });
		expect(entry(first.logId)).not.toHaveProperty("elapsedMs");
		expect(get(craftingLogStore).find((row) => row.id === separate.logId)?.timing).toBeUndefined();
	});

	it("can finish the previous recipe and record the next one separately", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		logCraft(input(BEER, 1, 3));
		now = 8000;
		const other = logCraft(input(recipe("Tea", []), 1, 1), { conflict: "finish-first" });
		await flushPendingSaves();
		expect(get(craftingSessionStore)).toBeNull();
		expect(timed(timerId)).toMatchObject({ yielded: 3, elapsedMs: 8000 });
		expect(get(craftingLogStore).find((row) => row.id === other.logId)?.timing).toBeUndefined();
	});

	it("uses actual caller category and sums only explicitly recorded extra items", async () => {
		const draught = recipe("Test Draught", []);
		draught.category = "draught";
		const key: RecipeKey = { category: "draughts", recipeId: draught.id };
		const timerId = startRecipeCraftingSession(key)!;
		const actual = { ...input(draught, 1, 100), category: key.category };
		logCraft({
			...actual,
			additionalOutputs: [{ itemId: "secondary", name: "Secondary", count: 10 }],
		});
		logCraft({
			...actual, yielded: 86,
			additionalOutputs: [
				{ itemId: "secondary", name: "Secondary", count: 9 },
				{ itemId: "powder", name: "Powder", count: 6 },
			],
		});
		now = 1400;
		stopCraftingSession();
		await flushPendingSaves();
		expect(timed(timerId, key)).toMatchObject({
			yielded: 186, elapsedMs: 1400,
			additionalOutputs: [
				{ itemId: "secondary", name: "Secondary", count: 19 },
				{ itemId: "powder", name: "Powder", count: 6 },
			],
		});
		expect(inv()).not.toHaveProperty("secondary");
		expect(timed(timerId)).toBeNull();
	});

	it("keeps the queued elapsed time after a failed save and retries without another craft", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		const h = logCraft(input(BEER, 2, 8));
		await flushPendingSaves();
		invoke.mockImplementation((cmd) => cmd === "save_crafting_log"
			? Promise.reject(new Error("offline")) : Promise.resolve());
		now = 3500;
		stopCraftingSession();
		expect(await flushPendingSaves()).toContain("crafting-log");
		expect(timed(timerId)).toBeNull();
		expect(entry(h.logId)).toBeNull();
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(inv()).toEqual({ barley: 196, sugar: 98, beer: 8 });
		invoke.mockResolvedValue(undefined);
		expect(await retryCraftingLogSave()).toBe(true);
		expect(timed(timerId)).toMatchObject({ elapsedMs: 3500, yielded: 8 });
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(inv()).toEqual({ barley: 196, sugar: 98, beer: 8 });
	});

	it("keeps surviving yields without time after an undo before Stop", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		const first = logCraft(input(BEER, 1, 10));
		logCraft(input(BEER, 2, 31));
		undoLoggedCraft(first);
		now = 8700;
		stopCraftingSession();
		await flushPendingSaves();
		expect(timed(timerId)).toMatchObject({ yielded: 31 });
		expect(timed(timerId)).not.toHaveProperty("elapsedMs");
	});

	it("leaves an unfinished saved craft as an individual result on restart", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		const h = logCraft(input(BEER, 1, 10));
		await flushPendingSaves();
		const savedRows = structuredClone(get(craftingLogStore));
		craftingSessionStore.set(null);
		craftingLogStore.set(savedRows);
		expect(timed(timerId)).toBeNull();
		expect(entry(h.logId)).toMatchObject({ yielded: 10 });
		expect(entry(h.logId)).not.toHaveProperty("elapsedMs");
	});

	it("rejects ambiguous row IDs and refuses an overflow before writing stock or a row", async () => {
		const timerId = startRecipeCraftingSession(beer)!;
		const extra = { itemId: "secondary", name: "Secondary", count: Number.MAX_SAFE_INTEGER };
		const first = logCraft({ ...input(BEER, 1, 1), additionalOutputs: [extra] });
		expect(() => logCraft({ ...input(BEER, 1, 1), additionalOutputs: [{ ...extra, count: 1 }] })).toThrow(RangeError);
		expect(get(craftingLogStore)).toHaveLength(1);
		expect(inv()).toEqual({ barley: 198, sugar: 99, beer: 1 });
		stopCraftingSession();
		await flushPendingSaves();
		const rows = get(craftingLogStore);
		expect(selectCraftResult([...rows, { ...rows[0], category: "alchemy" }], {
			kind: "craft", ...beer, entryId: first.logId,
		})).toBeNull();
		expect(selectCraftResult([...rows, { ...rows[0], id: "another" }], {
			kind: "timedRecipe", ...beer, timerId,
		})).toBeNull();
	});
});
