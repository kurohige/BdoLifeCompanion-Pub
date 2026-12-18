/**
 * Rows added or linked by hand, for the elixirs where "[Party] X" and "X" share one id in the
 * shipped data: the name the user picked is the one recorded, through the save, the log and the stock.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { get } from "svelte/store";

vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("$lib/services/loot-diagnostic", () => ({ isWindowBlurred: () => false, diagLog: vi.fn() }));

import type { CatalogEntry } from "$lib/services/ocr-matcher";
import { lootRowIcons, sharedLootIds } from "$lib/services/loot-shared-ids";
import { recipeRepository } from "$lib/services/recipe-repository";
import { inventoryStore } from "./inventory";
import { loadLootCatalog, lootCatalogStore } from "./loot-catalog";
import {
	addManualRow,
	applyOcrEvent,
	captureSessionStore,
	deleteRow,
	finalizeCaptureSession,
	linkRowToItem,
	mergeMatchedRowsToInventory,
	renameRow,
	startCaptureSession,
} from "./loot-session";
import { catalogsStore } from "./recipes";

const staticRoot = resolve(__dirname, "../../../static");
const PLAIN = "Agile Seal Elixir";
const PARTY = "[Party] Agile Seal Elixir";

beforeAll(async () => {
	vi.stubGlobal("fetch", async (url: string) => {
		try {
			const text = readFileSync(staticRoot + url, "utf8");
			return { ok: true, json: async () => JSON.parse(text) };
		} catch {
			return { ok: false, statusText: "Not Found" };
		}
	});
	await loadLootCatalog();
	catalogsStore.set(await recipeRepository.loadAll());
});

beforeEach(() => {
	inventoryStore.set(new Map());
	startCaptureSession(null);
});

const entry = (name: string): CatalogEntry => get(lootCatalogStore).find((e) => e.name === name)!;
const add = (name: string) => addManualRow(entry(name).id, entry(name).source, entry(name).name);
const link = (key: string, name: string) => linkRowToItem(key, entry(name).id, entry(name).source, entry(name).name);
const rows = () => get(captureSessionStore)!.rows;
const counts = () => Object.fromEntries(rows().map((r) => [r.displayName, r.count]));
const keyOf = (name: string) => rows().find((r) => r.displayName === name)!.key;
const stock = () => Object.fromEntries(get(inventoryStore));
let clock = 1_000_000;
/** One clean read from the screen, far enough from the last one to be a new drop. */
function read(rawName: string, qty: number) {
	clock += 60_000;
	applyOcrEvent({ ts: clock, rawName, qty, confidence: 1 });
}

describe("two items that share an id, added by hand", () => {
	it("the shipped data has such pairs", () => {
		expect(entry(PLAIN).id).toBe(entry(PARTY).id);
		expect(sharedLootIds(get(lootCatalogStore)).size).toBeGreaterThan(20);
	});

	it.each([[PLAIN, PARTY], [PARTY, PLAIN]])("%s, then %s: a row each", (first, second) => {
		add(first);
		add(second);
		add(second);
		add(first);
		add(second);
		expect(counts()).toEqual({ [first]: 2, [second]: 3 });
		expect(new Set(rows().map((r) => r.key)).size).toBe(2);
		mergeMatchedRowsToInventory(finalizeCaptureSession()!.rows);
		expect(stock()).toEqual({ [first.toLowerCase()]: 2, [second.toLowerCase()]: 3 });
	});

	it("every pair of the data, both names", () => {
		const shared = sharedLootIds(get(lootCatalogStore));
		const all = get(lootCatalogStore).filter((e) => shared.has(e.id));
		for (const e of all) addManualRow(e.id, e.source, e.name);
		expect(counts()).toEqual(Object.fromEntries(all.map((e) => [e.name, 1])));
		mergeMatchedRowsToInventory(rows());
		expect(stock()).toEqual(Object.fromEntries(all.map((e) => [e.name.toLowerCase(), 1])));
	});

	it("a row renamed by hand is still the item that was picked", () => {
		add(PARTY);
		renameRow(keyOf(PARTY), "for the guild");
		add(PLAIN);
		add(PARTY);
		expect(counts()).toEqual({ "for the guild": 2, [PLAIN]: 1 });
		mergeMatchedRowsToInventory(rows());
		expect(stock()).toEqual({ [PARTY.toLowerCase()]: 2, [PLAIN.toLowerCase()]: 1 });
	});

	it("adds to the row a read of the same name made, not to one of the other name", () => {
		read(PLAIN, 4);
		add(PARTY);
		add(PLAIN);
		expect(counts()).toEqual({ [PLAIN]: 5, [PARTY]: 1 });
	});

	it("a read row keeps its item through a rename once the item was added to it", () => {
		read(PLAIN, 4);
		add(PLAIN);
		renameRow(keyOf(PLAIN), "elixirs");
		add(PLAIN);
		mergeMatchedRowsToInventory(rows());
		expect(stock()).toEqual({ [PLAIN.toLowerCase()]: 6 });
	});

	it("rows an older version saved keep working", () => {
		const { id, source } = entry(PARTY);
		captureSessionStore.update((s) => ({
			...s!,
			rows: [{ key: id, rawName: "", normalizedRawName: "", matchedItemId: id, matchedSource: source, displayName: PARTY, count: 3, firstSeenAt: 1, lastSeenAt: 1, edited: true }],
		}));
		const saved = rows();
		mergeMatchedRowsToInventory(saved);
		expect(stock()).toEqual({ [PARTY.toLowerCase()]: 3 });
		add(PLAIN);
		add(PARTY);
		expect(counts()).toEqual({ [PARTY]: 4, [PLAIN]: 1 });
	});

	it("a read row renamed to something else may be either item, so neither is added to it", () => {
		read(PLAIN, 4);
		renameRow(keyOf(PLAIN), "elixirs");
		add(PLAIN);
		add(PARTY);
		expect(counts()).toEqual({ elixirs: 4, [PLAIN]: 1, [PARTY]: 1 });
		expect(new Set(rows().map((r) => r.key)).size).toBe(3);
	});

	it("keys stay unique when the first row is deleted and the name is added again", () => {
		add(PLAIN);
		add(PARTY);
		deleteRow(keyOf(PLAIN));
		add(PARTY);
		add(PLAIN);
		expect(counts()).toEqual({ [PARTY]: 2, [PLAIN]: 1 });
		expect(new Set(rows().map((r) => r.key)).size).toBe(2);
	});
});

describe("linking a row to one of two items that share an id", () => {
	function unmatched(name: string, qty: number) {
		read(name, qty);
		read(name, qty);
		return keyOf(name);
	}

	it("joins the row of the same name and leaves the other one alone", () => {
		add(PLAIN);
		link(unmatched("Zzq Blosh Vvk", 3), PARTY);
		link(unmatched("Qwx Ptlk Rrb", 5), PARTY);
		expect(counts()).toEqual({ [PLAIN]: 1, [PARTY]: 16 });
		link(unmatched("Mmn Kjhg Tyu", 2), PLAIN);
		expect(counts()).toEqual({ [PLAIN]: 5, [PARTY]: 16 });
		mergeMatchedRowsToInventory(rows());
		expect(stock()).toEqual({ [PLAIN.toLowerCase()]: 5, [PARTY.toLowerCase()]: 16 });
	});

	it("corrects a read that landed on the other name, joining the row that has it", () => {
		read(PARTY, 4);
		add(PLAIN);
		link(keyOf(PARTY), PLAIN);
		expect(counts()).toEqual({ [PLAIN]: 5 });
		// Reads still find the row under the id they had before.
		expect(rows()[0].key).toBe(entry(PLAIN).id);
	});
});

describe("what does not change", () => {
	it("reads keep their id, key and name", () => {
		read(PARTY, 2);
		expect(rows()).toMatchObject([{ key: entry(PARTY).id, matchedItemId: entry(PARTY).id, displayName: PARTY, count: 2 }]);
	});

	it("a read finds the first hand-added row under the shared id, as before", () => {
		add(PLAIN);
		read(PLAIN, 7);
		expect(rows()).toHaveLength(1);
		expect(counts()).toEqual({ [PLAIN]: 1 });
	});

	it("an item with its own id keeps that id, and joins its row even when renamed", () => {
		add("Wolf Blood");
		expect(rows()[0]).toMatchObject({ key: entry("Wolf Blood").id, matchedItemId: entry("Wolf Blood").id });
		renameRow(entry("Wolf Blood").id, "blood");
		add("Wolf Blood");
		expect(counts()).toEqual({ blood: 2 });
	});
});

describe("pictures", () => {
	it("each of the two names shows its own picture, and the files exist", () => {
		const iconOf = lootRowIcons(get(lootCatalogStore));
		const files = new Set(readdirSync(`${staticRoot}/items`));
		const shared = sharedLootIds(get(lootCatalogStore));
		for (const e of get(lootCatalogStore).filter((x) => shared.has(x.id))) addManualRow(e.id, e.source, e.name);
		for (const r of rows()) {
			const icon = iconOf(r)!;
			expect(files.has(icon.replace("items/", "")), `${r.displayName}: ${icon}`).toBe(true);
			expect(/^items\/Party_/.test(icon), r.displayName).toBe(r.displayName.startsWith("[Party]"));
		}
	});

	it("a read row of either name shows its own picture, and other items are unchanged", () => {
		const iconOf = lootRowIcons(get(lootCatalogStore));
		read(PLAIN, 1);
		expect(iconOf(rows()[0])).toBe("items/Agile_Seal_Elixir.png");
		renameRow(rows()[0].key, "elixirs");
		expect(iconOf(rows()[0])).toBeUndefined();
		for (const e of get(lootCatalogStore)) {
			if (sharedLootIds(get(lootCatalogStore)).has(e.id)) continue;
			startCaptureSession(null);
			addManualRow(e.id, e.source, e.name);
			expect(iconOf(rows()[0])).toBe(e.iconPath);
		}
		expect(existsSync(`${staticRoot}/items/Agile_Seal_Elixir.png`)).toBe(true);
	});
});
