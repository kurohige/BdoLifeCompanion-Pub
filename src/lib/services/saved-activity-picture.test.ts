import { afterEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import fixture from "../../../src-tauri/tests/fixtures/discord-session-sharing.json";
import type { PictureRequest } from "$lib/models/session-sharing";
import type { RouteLog } from "$lib/models/bartering";
import { GRINDING_LOG_PENDING_KEY, grindingLogStore } from "$lib/stores/grinding";
import { HUNTING_LOG_PENDING_KEY, huntingLogStore } from "$lib/stores/hunting";
import { routeLogsStore } from "$lib/stores/bartering-routes";
import { createOfflinePicture } from "./offline-picture";
import { discardPendingSaves, registerPendingSave, writeNow } from "./pending-saves";
import { savedPictureDetails } from "./saved-activity-picture";
import { invalidateSessionPictures } from "./session-picture-invalidation";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

const source = { kind: "grinding", entryId: fixture.grinding.id } as const;
const request: PictureRequest = { source, locale: "en", includeLocation: false, includeSilver: false };
const fake = () => ({ previewId: "selected", png: [137], expiresAtMs: Date.now() + 60_000, description: "Result" });

afterEach(() => {
	discardPendingSaves();
	vi.restoreAllMocks();
	grindingLogStore.set([]);
	huntingLogStore.set([]);
	routeLogsStore.set([]);
});

it("discovers applicable options without changing the request or guessing missing prices", () => {
	const { grinding, hunting, legacyRoute } = fixture;
	grindingLogStore.set([grinding]);
	huntingLogStore.set([{ ...hunting, id: grinding.id }]);
	expect(savedPictureDetails(request)).toMatchObject({ location: "Saved spot", silver: 240 });
	expect(savedPictureDetails({ ...request, source: { ...source, kind: "hunting" } })?.silver).toBeUndefined();
	grindingLogStore.set([{ ...grinding, loot: [...grinding.loot, ...hunting.loot] }]);
	expect(savedPictureDetails(request)?.silver).toBeUndefined();
	grindingLogStore.set([{ ...grinding, loot: [{ ...grinding.loot[0], value: Number.MAX_SAFE_INTEGER }] }]);
	expect(savedPictureDetails(request)).toMatchObject({ location: "Saved spot", silver: undefined, items: [{ count: 12 }] });
	routeLogsStore.set([legacyRoute as RouteLog]);
	const legacy = savedPictureDetails({ ...request, source: { kind: "barter", entryId: legacyRoute.id } });
	expect(legacy).toMatchObject({ totalCount: 3, silver: 9000000, items: [] });
	expect(legacy?.elapsedMs).toBeUndefined();
	expect(legacy?.parleySpent).toBeUndefined();
	expect(request).toMatchObject({ includeLocation: false, includeSilver: false });
});

it("waits for queued writes of just the selected activity before preparing", async () => {
	const first = Promise.withResolvers<void>();
	const second = vi.fn();
	const unrelated = vi.fn();
	const running = writeNow(GRINDING_LOG_PENDING_KEY, () => first.promise);
	registerPendingSave(GRINDING_LOG_PENDING_KEY, second);
	registerPendingSave(HUNTING_LOG_PENDING_KEY, unrelated);
	const native = vi.fn(async () => fake());
	const picture = createOfflinePicture(native);
	const opened = picture.controller.open(source, "en");
	expect(native).not.toHaveBeenCalled();
	first.resolve();
	await running;
	expect(await opened).toBe(true);
	expect(second).toHaveBeenCalledOnce();
	expect(unrelated).not.toHaveBeenCalled();
	expect(native).toHaveBeenCalledWith("prepare_picture", { request });
	picture.destroy();
});

it("blocks a failed log and drops full silver when narrowing a picture", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
	registerPendingSave(GRINDING_LOG_PENDING_KEY, save);
	const native = vi.fn(async () => fake());
	const picture = createOfflinePicture(native);
	const ctl = picture.controller;
	expect(await ctl.open(source, "en")).toBe(false);
	expect(native).not.toHaveBeenCalled();
	expect(await ctl.refresh()).toBe(true);
	await ctl.setOptions(true, true);
	expect(get(ctl).request?.includeSilver).toBe(true);
	await ctl.editItems([{ itemId: "item", count: 2 }]);
	expect(get(ctl).request).toMatchObject({ includeSilver: false, includeLocation: true });
	await ctl.setOptions(false, true);
	expect(get(ctl).request?.includeSilver).toBe(false);
	picture.destroy();
});

it("cancels a queued picture if its source was removed", async () => {
	const first = Promise.withResolvers<void>();
	const running = writeNow(GRINDING_LOG_PENDING_KEY, () => first.promise);
	const native = vi.fn(async () => fake());
	const picture = createOfflinePicture(native);
	const opened = picture.controller.open(source, "en");
	invalidateSessionPictures(["grinding"], source.entryId);
	first.resolve();
	await running;
	expect(await opened).toBe(false);
	expect(native).not.toHaveBeenCalled();
	picture.destroy();
});
