import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "../../../src-tauri/tests/fixtures/discord-session-sharing.json";
import {
	checkedSessionSum,
	decodePicturePreview,
	isAdditionalOutputs,
	isFishingFile,
	isGatheringFile,
	isPictureOutcome,
	isPictureRequest,
	isRecipeClock,
	isSendAuthorization,
	isSendChoice,
	isSharingChannel,
} from "./index.js";
import { addCraftingSession, craftingLogStore, loadCraftingLog, validateCraftingSharingFields } from "$lib/stores/crafting-log";
import { loadRouteLogs, routeLogsStore } from "$lib/stores/bartering-routes";
import type { GrindingSession } from "$lib/stores/grinding";
import type { HuntingSession } from "$lib/stores/hunting";
import { discardPendingSaves, flushPendingSaves } from "$lib/services/pending-saves";
import { exportLog } from "$lib/utils/export-logs";

const { invoke, save, writeTextFile } = vi.hoisted(() => ({
	invoke: vi.fn(),
	save: vi.fn(),
	writeTextFile: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile }));
vi.mock("$lib/stores/toast", () => ({ showToast: vi.fn() }));
vi.mock("$lib/stores/settings", async () => ({ settingsStore: (await import("svelte/store")).writable({}) }));
vi.mock("$lib/stores/grinding", () => ({}));
vi.mock("$lib/stores/hunting", () => ({}));

afterEach(() => {
	discardPendingSaves();
	vi.resetAllMocks();
	vi.restoreAllMocks();
});

describe("session sharing contracts", () => {
	it("reads shared requests for all ten activities and decodes the Rust preview wire shape", () => {
		expect(fixture.requests.map(({ source }) => source.category ?? source.kind)).toEqual([
			"cooking", "alchemy", "draughts", "processing", "furniture", "gathering", "fishing", "grinding", "hunting", "barter",
		]);
		expect([...fixture.requests, fixture.recipeRequest, fixture.timedRequest].every(isPictureRequest)).toBe(true);
		expect(fixture.invalidRequests.some(isPictureRequest)).toBe(false);
		expect(isRecipeClock(fixture.mixedClock)).toBe(true);
		const preview = decodePicturePreview(fixture.preview);
		expect(preview.png).toEqual(Uint8Array.from(fixture.preview.png));
		expect({ ...preview, png: [...preview.png] }).toEqual(fixture.preview);
		for (const png of [[256], [1.5], [-1], [], new Array(1), new Array(4 * 1024 * 1024 + 1)]) {
			expect(() => decodePicturePreview({ ...fixture.preview, png })).toThrow();
		}
		expect(fixture.channels.every(isSharingChannel)).toBe(true);
		expect(isSendChoice(fixture.choice)).toBe(true);
		expect(isSendAuthorization(fixture.authorization)).toBe(true);
		expect(fixture.outcomes.every(isPictureOutcome)).toBe(true);
		expect(isPictureOutcome("unknown")).toBe(false);
	});

	it("distinguishes zero from missing data and keeps saved names and checkpoints", () => {
		const { gathering, fishing } = fixture;
		expect(isGatheringFile(gathering)).toBe(true);
		expect(gathering.draft).toMatchObject({ state: "running", elapsedMs: 61000, checkpointAtMs: 1800000061000 });
		expect(gathering.history[0].elapsedMs).toBeUndefined();
		expect(gathering.history[1].elapsedMs).toBe(0);
		expect(gathering.history[0].items.map((item) => item.name)).toEqual(["Hierba", "Hierba"]);
		expect(gathering.history[0].items.map((item) => item.itemId)).toEqual(["fixture-herb-a", "fixture-herb-b"]);
		expect(isFishingFile(fishing)).toBe(true);
		expect(fishing.draft.catches[0].fishId).toBeNull();
		expect(fishing.history[0]).toMatchObject({ catches: [], silverReceived: 0 });
		expect(fishing.history[1].silverReceived).toBeUndefined();
		const empty = { version: 1, draft: null, history: [] };
		expect(isFishingFile(empty)).toBe(true);
		expect(isGatheringFile(empty)).toBe(true);
	});

	it("rejects malformed, duplicated or unsafe data in both manual histories", () => {
		const { gathering, fishing } = fixture;
		for (const [file, validate] of [[gathering, isGatheringFile], [fishing, isFishingFile]] as const) {
			expect(validate({ ...file, version: 2 })).toBe(false);
			expect(validate({ version: 1, history: file.history })).toBe(false);
			expect(validate({ ...file, history: [file.history[0], file.history[0]] })).toBe(false);
			expect(validate({ ...file, draft: { ...file.draft, id: file.history[0].id } })).toBe(false);
		}
		expect(isGatheringFile({ ...gathering, draft: { ...gathering.draft, elapsedMs: undefined } })).toBe(false);
		const [first, second] = gathering.history[0].items;
		for (const count of [...fixture.invalidCounts, NaN, Infinity]) {
			expect(isAdditionalOutputs([{ ...first, count }])).toBe(false);
			expect(isGatheringFile({ ...gathering, history: [{ id: "invalid", items: [{ ...first, count }] }] })).toBe(false);
		}
		expect(isGatheringFile({ ...gathering, history: [{ id: "invalid", items: [] }] })).toBe(false);
		expect(isGatheringFile({
			...gathering, history: [{ id: "unsafe", items: [{ ...first, count: Number.MAX_SAFE_INTEGER }, second] }],
		})).toBe(false);
		const [fish] = fishing.draft.catches;
		expect(isFishingFile({ ...fishing, draft: { ...fishing.draft, catches: [{ ...fish, fishId: undefined }] } })).toBe(false);
		expect(isFishingFile({ ...fishing, draft: { ...fishing.draft, catches: [fish, fish] } })).toBe(false);
		expect(isFishingFile({
			...fishing, draft: { ...fishing.draft, catches: [{ ...fish, count: Number.MAX_SAFE_INTEGER }, { ...fish, fishId: 2 }] },
		})).toBe(false);
		expect(checkedSessionSum([Number.MAX_SAFE_INTEGER, 0])).toBe(Number.MAX_SAFE_INTEGER);
		for (const count of [Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, -1, 0.1]) {
			expect(() => checkedSessionSum([count])).toThrow(RangeError);
		}
		expect(() => checkedSessionSum([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
	});
});

describe("sharing metadata in existing logs", () => {
	it("loads legacy craft and barter records through the existing stores", async () => {
		invoke.mockImplementation(async (command: string) => {
			if (command === "load_crafting_log") return fixture.craftLog;
			if (command === "load_barter_route_log") return [fixture.legacyRoute];
			if (command === "migrate_legacy_barter_log") return null;
			throw new Error(`Unexpected command ${command}`);
		});
		await loadCraftingLog();
		await loadRouteLogs();
		expect(get(craftingLogStore)).toEqual(fixture.craftLog);
		expect(get(craftingLogStore)[0]).not.toHaveProperty("timing");
		expect(get(craftingLogStore)[3].timing).toEqual({ timerId: "timer-later" });
		expect(get(craftingLogStore)[4].yielded).toBe(186);
		expect(get(craftingLogStore)[4].additionalOutputs?.map(({ count }) => count)).toEqual([19, 6]);
		expect(get(routeLogsStore)).toEqual([fixture.legacyRoute]);
		const grinding: GrindingSession = fixture.grinding;
		const hunting: HuntingSession = fixture.hunting;
		const savedIds = [
			...get(craftingLogStore).map(({ id }) => id), ...get(routeLogsStore).map(({ id }) => id),
			grinding.id, hunting.id, ...fixture.gathering.history.map(({ id }) => id), ...fixture.fishing.history.map(({ id }) => id),
		];
		expect(fixture.requests.every(({ source }) => savedIds.includes(source.entryId))).toBe(true);
	});

	it("rejects craft duplicates, mixed timer recipes, unsafe sums and inconsistent timer totals", () => {
		const [, first, second, , alchemy] = fixture.craftLog;
		const [extra] = alchemy.additionalOutputs!;
		expect(() => validateCraftingSharingFields([second])).not.toThrow();
		expect(() => validateCraftingSharingFields([first, first])).toThrow();
		expect(() => validateCraftingSharingFields([first, { ...second, recipeId: "other-recipe" }])).toThrow();
		expect(() => validateCraftingSharingFields([first, { ...second, yielded: 94 }])).toThrow();
		expect(() => validateCraftingSharingFields([{ ...alchemy, additionalOutputs: [extra, extra] }])).toThrow();
		expect(() => validateCraftingSharingFields([
			{ ...first, additionalOutputs: [{ ...extra, count: Number.MAX_SAFE_INTEGER }] },
			{ ...second, additionalOutputs: [{ ...extra, count: 1 }] },
		])).toThrow(RangeError);
	});

	it("blocks a write after a failed sharing-data load", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const row = fixture.craftLog[4];
		invoke.mockResolvedValue([{ ...row, additionalOutputs: [{ ...row.additionalOutputs![0], count: 0 }] }]);
		await loadCraftingLog();
		addCraftingSession("fixture", "Fixture", "cooking", 1, 2, 3, 4);
		await flushPendingSaves();
		expect(invoke.mock.calls.map(([command]) => command)).toEqual(["load_crafting_log"]);
	});

	it("keeps the existing CSV and JSON export field sets", async () => {
		const row = fixture.craftLog[4];
		craftingLogStore.set([row]);
		save.mockResolvedValue("fixture-export");
		expect(await exportLog("crafting", "csv")).toEqual({ success: true, count: 1 });
		expect(writeTextFile).toHaveBeenLastCalledWith("fixture-export",
			"Date,Recipe,Category,Mastery,Crafted,Yielded,Can Craft\n2026-01-03T10:07:00Z,Elixir de vida,alchemy,12,90,186,90");
		expect(await exportLog("crafting", "json")).toEqual({ success: true, count: 1 });
		const { timing, additionalOutputs, ...legacyFields } = row;
		expect(timing).toBeDefined();
		expect(additionalOutputs).toBeDefined();
		expect(JSON.parse(writeTextFile.mock.calls.at(-1)![1])).toEqual([legacyFields]);
	});
});
