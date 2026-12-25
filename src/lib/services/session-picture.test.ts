import { describe, expect, it } from "vitest";
import fixture from "../../../src-tauri/tests/fixtures/discord-session-sharing.json";
import { RecipeCatalog } from "$lib/models/recipe-catalog";
import type { RouteLog } from "$lib/models/bartering";
import type { PictureRequest } from "$lib/models/session-sharing";
import { buildItemIndex } from "./item-usage";
import { selectActivityPicture, selectRecipePicture, type SessionPictureData } from "./session-picture";

const pending = { entries: new Map(), timers: new Set<string>() };
const data: SessionPictureData = {
	craft: { rows: fixture.craftLog, pending },
	fishing: fixture.fishing.history,
	gathering: fixture.gathering.history,
	barter: [fixture.legacyRoute as RouteLog],
	grinding: [fixture.grinding],
	hunting: [fixture.hunting],
};

const requests = fixture.requests as PictureRequest[];

describe("session picture selection", () => {
	it("resolves all ten S1 activity requests by their exact saved identity", () => {
		expect(requests.map((request) => selectActivityPicture(request, data)?.activity)).toEqual([
			"cooking", "alchemy", "draughts", "processing", "furniture",
			"gathering", "fishing", "grinding", "hunting", "barter",
		]);
		expect(selectActivityPicture(requests[5], data)?.items.map(({ name, count }) => [name, count]))
			.toEqual([["Hierba", 2], ["Hierba", 1]]);
		expect(selectActivityPicture(requests[6], data)).toMatchObject({ items: [], totalCount: 0, silver: 0 });
		expect(selectActivityPicture({ ...requests[6], includeSilver: false }, data)?.silver).toBeUndefined();
		expect(selectActivityPicture(requests[8], data)?.elapsedMs).toBeUndefined();
		expect(selectActivityPicture(requests[9], data)).toMatchObject({ items: [], totalCount: 3, silver: 9000000 });
		expect(selectActivityPicture(requests[9], data)?.parleySpent).toBeUndefined();
	});

	it("omits a full outing's silver when only some catches are selected", () => {
		const outing = { ...fixture.fishing.history[1], silverReceived: 500,
			catches: [{ fishId: 1, name: "One", count: 2 }, { fishId: 2, name: "Two", count: 1 }] };
		const selected = selectActivityPicture({ ...requests[6], source: { kind: "fishing", entryId: outing.id },
			previewItems: [{ itemId: "2", count: 1 }] }, { fishing: [outing] });
		expect(selected?.totalCount).toBe(1);
		expect(selected?.silver).toBeUndefined();
	});

	it("preserves the principal yield and all recorded extras without copying unrelated fields", () => {
		const request = { ...requests[1], previewItems: undefined, includeSilver: true, includeLocation: true };
		const result = selectActivityPicture(request, data);
		expect(result?.items.map(({ count }) => count)).toEqual([186, 19, 6]);
		expect(result).toMatchObject({ elapsedMs: 726000, items: [{ primary: true }, {}, {}] });
		expect(result?.silver).toBeUndefined();
		expect(JSON.stringify(result)).not.toContain("mastery");
		expect(selectActivityPicture(requests[1], data)?.items.map(({ count }) => count)).toEqual([186, 19]);
		expect(selectActivityPicture({ ...request, previewItems: [] }, data)?.items.map(({ count }) => count)).toEqual([186]);
	});

	it("uses only the eligible saved timer group and blocks pending entries", () => {
		const request = fixture.timedRequest as PictureRequest;
		expect(selectActivityPicture(request, data)).toMatchObject({ elapsedMs: 726000, items: [{ count: 245 }] });
		expect(selectActivityPicture(requests[0], data)?.elapsedMs).toBeUndefined();
		const writing = { ...data, craft: { rows: fixture.craftLog, pending: { ...pending, timers: new Set(["timer-beer"]) } } };
		expect(selectActivityPicture(request, writing)).toBeNull();
		expect(selectActivityPicture(requests[0], writing)).toBeNull();
		expect(selectActivityPicture({ ...requests[0], source: { kind: "craft", entryId: "craft-beer-a", category: "alchemy", recipeId: "beer" } }, data)).toBeNull();
	});

	it("allows an explicit verified extra for an old craft and never changes the saved row", () => {
		const itemIndex = buildItemIndex({
			catalogs: [], groups: {}, ids: {},
			gathering: { "powder": { name: "Trusted powder" } },
		});
		const old = {
			...requests[0], source: { kind: "craft", category: "cooking", recipeId: "old-recipe", entryId: "craft-legacy" },
		} satisfies PictureRequest;
		const edit = { ...old, previewItems: [{ itemId: "trusted powder", count: 6 }] };
		expect(selectActivityPicture(edit, { ...data, itemIndex })?.items.map(({ name, count }) => [name, count]))
			.toEqual([["Saved recipe name", 4], ["Trusted powder", 6]]);
		expect(selectActivityPicture(edit, data)).toBeNull();
		expect(selectActivityPicture(old, data)?.items).toHaveLength(1);
	});

	it("combines exact loot IDs, accepts timer-only rows and omits partial pricing", () => {
		const first = fixture.grinding.loot[0];
		const grind = { ...fixture.grinding, loot: [first, { ...first, count: 1 }, { ...first, itemId: "second", value: undefined }] };
		const result = selectActivityPicture(requests[7], { ...data, grinding: [grind] });
		expect(result?.items.map(({ count }) => count)).toEqual([13, 12]);
		expect(result?.silver).toBeUndefined();
		expect(result?.location).toBe("Saved spot");
		expect(selectActivityPicture(requests[7], data)?.silver).toBe(240);
		expect(selectActivityPicture(requests[7], { grinding: [{ ...grind, loot: [] }] }))
			.toMatchObject({ items: [], elapsedMs: 90000 });
		expect(selectActivityPicture(requests[7], { grinding: [{ ...grind, loot: [], durationSeconds: 0 }] })).toBeNull();
		expect(selectActivityPicture(requests[7], { grinding: [grind, grind] })).toBeNull();
	});

	it("uses actual finished barter receipts and keeps ambiguous same-name trades distinct", () => {
		const trade = { ts: 987, nodeId: "private-island", receiveName: "Goods", receiveTier: 1, silverPerUnit: 0, qty: 1, giveText: "private material" } as const;
		const row: RouteLog = {
			...fixture.legacyRoute, legacy: undefined, durationSeconds: 0,
			parleySpent: 0, totalQty: 7, totalSilver: 0, label: "private label",
			trades: [
				{ ...trade, id: "1", receiveItemId: "goods", qty: 3 },
				{ ...trade, id: "2", receiveItemId: "goods", qty: 2 },
				{ ...trade, id: "3" }, { ...trade, id: "4" },
			],
		};
		const result = selectActivityPicture(requests[9], { barter: [row] });
		expect(result).toMatchObject({ elapsedMs: 0, totalCount: 7, parleySpent: 0, silver: 0 });
		expect(result?.items.map(({ count }) => count)).toEqual([5, 1, 1]);
		expect(JSON.stringify(result)).not.toContain("private");
	});
});

it("uses the supplied catalog category and ID, merging slots and preserving optional ranges", () => {
	const catalog = new RecipeCatalog("draughts", [{
		id: "same", name: "Draught", category: "draught", method: "simple-alchemy", outputAmount: 2, outputAmountMax: 4,
		ingredients: [
			{ itemId: "first", amount: 2 }, { itemId: "first", amount: 3 },
			{ itemId: "water", amount: 6, alternatives: [
				{ itemId: "pure-water", amount: 3 },
				...["a", "b", "c", "d"].map((itemId) => ({ itemId, amount: 5 })),
			] },
		],
		byproducts: [{ itemId: "powder", amount: 1, amountMax: 3 }],
	}], new Map());
	const request = { source: { kind: "recipe", category: "draughts", recipeId: "same" }, locale: "es", includeLocation: false, includeSilver: false } satisfies PictureRequest;
	const catalogs = new Map([["draughts", catalog]]);
	const result = selectRecipePicture(request, { catalogs, catalogName: (_id, name) => `ES ${name}` });
	expect(result).toMatchObject({
		category: "draughts", name: "ES Draught", method: "simple-alchemy", batches: 1,
		output: { count: 2, max: 4 },
		ingredients: [{ count: 5 }, { count: 6, remainingAlternatives: 1 }],
		possibleByproducts: [{ itemId: "powder", count: 1, max: 3 }],
	});
	expect(result?.ingredients[1].alternatives.map(({ count }) => count)).toEqual([3, 5, 5, 5]);
	expect(selectRecipePicture({ ...request, source: { ...request.source, category: "processing" } }, { catalogs })).toBeNull();
	expect(selectRecipePicture(request, {})).toBeNull();
});
