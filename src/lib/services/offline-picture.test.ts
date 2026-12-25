import { get } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";
import { createPictureChannels } from "./picture-channels";
import { createOfflinePicture } from "./offline-picture";

vi.mock("$lib/i18n/locale.svelte", () => ({ getCurrentLocale: () => "en" }));

const recipe = { kind: "recipe", category: "cooking", recipeId: "beer" } as const;
const channel = { id: "a", label: "Session pictures", revision: 1, state: "ready" } as const;
const other = { ...channel, id: "b", label: "Other channel", revision: 2 } as const;
function preview(id: string) {
	return { previewId: id, description: "Beer", png: [137, 80, 78, 71], expiresAtMs: Date.now() + 300_000 };
}

function authorization(ticket: string, label: string = channel.label, lifetime = 60_000) {
	return { ticket, label, expiresAtMs: Date.now() + lifetime };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("saves offline after a failed destination lookup", async () => {
	const native = vi.fn().mockRejectedValueOnce("unavailable").mockResolvedValueOnce(preview("one")).mockResolvedValueOnce("saved");
	expect(await createPictureChannels(native).list()).toEqual({ ok: false, error: "unavailable" });
	const picture = createOfflinePicture(native);
	expect(await picture.controller.open(recipe, "en")).toBe(true);
	expect(await picture.save()).toBe("saved");
	expect(native.mock.calls.map(([command]) => command)).toEqual(["list_picture_channels", "prepare_picture", "save_picture"]);
	picture.destroy();
});

it("keeps a single Blob URL across save and cancellation and sends only the preview ID", async () => {
	const create = vi.spyOn(URL, "createObjectURL");
	const revoke = vi.spyOn(URL, "revokeObjectURL");
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce("cancelled").mockResolvedValueOnce("saved");
	const picture = createOfflinePicture(native);
	expect(await picture.controller.open(recipe, "en")).toBe(true);
	const first = get(picture.image);
	const blob = create.mock.calls[0][0] as Blob;
	expect(blob.type).toBe("image/png");
	expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual(preview("one").png);
	expect(await picture.save()).toBe("cancelled");
	expect(await picture.save()).toBe("saved");
	expect(get(picture.image)).toBe(first);
	expect(create).toHaveBeenCalledOnce();
	expect(native.mock.calls).toEqual([
		["prepare_picture", { request: { source: recipe, locale: "en", includeLocation: false, includeSilver: false } }],
		["save_picture", { previewId: "one" }], ["save_picture", { previewId: "one" }],
	]);
	picture.destroy();
	await Promise.resolve();
	expect(get(picture.image)).toBeNull();
	expect(revoke).toHaveBeenCalledExactlyOnceWith(first);
	expect(native).toHaveBeenLastCalledWith("dispose_picture", { previewId: "one" });
});

it("keeps extra names private, prepares once per applied edit and frees expired and late replies", async () => {
	vi.useFakeTimers();
	const create = vi.spyOn(URL, "createObjectURL");
	const revoke = vi.spyOn(URL, "revokeObjectURL");
	const pending = Promise.withResolvers<unknown>();
	const replies = [preview("original"), preview("edited"), pending.promise];
	const native = vi.fn(async (cmd: string, _args: Record<string, unknown>) => cmd === "prepare_picture" ? replies.shift() : undefined);
	const picture = createOfflinePicture(native, { read: () => ({}), watch: () => () => {} });
	const source = { kind: "craft", category: "alchemy", recipeId: "a", entryId: "1" } as const;
	await picture.controller.open(source, "es");
	const original = get(picture.image);
	const edits = [{ itemId: "salt", count: 3 }];
	await picture.controller.editItems(edits);
	expect(native).toHaveBeenCalledWith("prepare_picture", {
		request: { source, locale: "es", includeLocation: false, includeSilver: false, previewItems: edits },
	});
	expect(revoke).toHaveBeenCalledWith(original);
	expect(create).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(300_000);
	expect(get(picture.image)).toBeNull();
	expect(revoke).toHaveBeenCalledTimes(2);
	const refresh = picture.controller.refresh();
	picture.destroy();
	pending.resolve(preview("late"));
	expect(await refresh).toBe(false);
	expect(create).toHaveBeenCalledTimes(2);
	expect(native).toHaveBeenCalledWith("dispose_picture", { previewId: "late" });
});

it("exposes safe recovery states for oversized and unavailable pictures without displaying IPC errors", async () => {
	const native = vi.fn().mockRejectedValueOnce("pictureTooLarge").mockRejectedValueOnce("pictureLogTooLarge")
		.mockRejectedValueOnce("pictureUnavailable")
		.mockRejectedValueOnce("private path");
	const picture = createOfflinePicture(native);
	await picture.controller.open(recipe, "en");
	expect(get(picture.controller).problem).toBe("tooLarge");
	await picture.controller.refresh();
	expect(get(picture.controller).problem).toBe("logTooLarge");
	await picture.controller.refresh();
	expect(get(picture.controller).problem).toBe("missing");
	await picture.controller.refresh();
	expect(get(picture.controller).problem).toBeUndefined();
	expect(JSON.stringify(get(picture.controller))).not.toContain("private path");
	expect(await picture.save()).toBe("stale");
	picture.destroy();
});

it("keeps preparation, save, channel selection and explicit send separate, even on a double click", async () => {
	const delivery = Promise.withResolvers<string>();
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce("saved")
		.mockResolvedValueOnce(authorization("permit")).mockReturnValueOnce(delivery.promise);
	const picture = createOfflinePicture(native);
	await picture.controller.open(recipe, "en");
	expect(get(picture.controller)).toMatchObject({ channel: null, consent: null });
	expect(await picture.send()).toBe("stale");
	expect(await picture.save()).toBe("saved");
	expect(await picture.controller.selectChannel(channel)).toBe(true);
	expect(native.mock.calls.map(([command]) => command)).toEqual(["prepare_picture", "save_picture", "select_picture_channel"]);
	expect(native).toHaveBeenLastCalledWith("select_picture_channel", {
		choice: { previewId: "one", channelId: channel.id, revision: channel.revision }, intent: 1,
	});
	const sending = picture.send();
	expect(get(picture.controller).pendingAction).toBe("sending");
	expect(await picture.send()).toBe("stale");
	delivery.resolve("sent");
	expect(await sending).toBe("sent");
	expect(native.mock.calls.filter(([command]) => command === "send_picture")).toEqual([["send_picture", { ticket: "permit" }]]);
	picture.destroy();
});

it("uses a separate generic preview for the Settings test and revokes late and expired consent", async () => {
	vi.useFakeTimers();
	const late = Promise.withResolvers<unknown>();
	const native = vi.fn().mockResolvedValueOnce(preview("test")).mockReturnValueOnce(late.promise)
		.mockResolvedValueOnce(authorization("current", other.label, 1000));
	const picture = createOfflinePicture(native);
	expect(await picture.controller.openTest("es")).toBe(true);
	expect(native).toHaveBeenCalledExactlyOnceWith("prepare_test_picture", { locale: "es" });
	expect(get(picture.controller)).toMatchObject({ request: null, channel: null, consent: null });
	const first = picture.controller.selectChannel(channel);
	expect(await picture.controller.selectChannel(other)).toBe(true);
	expect(native).toHaveBeenLastCalledWith("select_picture_channel", {
		choice: { previewId: "test", channelId: other.id, revision: other.revision }, intent: 2,
	});
	late.resolve(authorization("late"));
	expect(await first).toBe(false);
	expect(native).toHaveBeenCalledWith("revoke_picture_consent", { ticket: "late" });
	expect(get(picture.controller).consent?.ticket).toBe("current");
	await vi.advanceTimersByTimeAsync(1000);
	expect(native).toHaveBeenCalledWith("revoke_picture_consent", { ticket: "current" });
	expect(get(picture.controller)).toMatchObject({ channel: null, consent: null, deliveryOutcome: "stale" });
	expect(await picture.send()).toBe("stale");
	expect(native.mock.calls.some(([command]) => command === "send_picture")).toBe(false);
	picture.destroy();
});

it.each(["offline", "rejected", "cooldown", "cancelled"] as const)("keeps local saving after %s with no automatic retry", async (outcome) => {
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce(authorization("permit"))
		.mockResolvedValueOnce(outcome).mockResolvedValueOnce("saved").mockResolvedValueOnce(preview("new"));
	const picture = createOfflinePicture(native);
	await picture.controller.open(recipe, "en");
	await picture.controller.selectChannel(channel);
	expect(await picture.send()).toBe(outcome);
	expect(await picture.controller.selectChannel(other)).toBe(false);
	expect(await picture.save()).toBe("saved");
	expect(get(picture.controller)).toMatchObject({ deliveryOutcome: outcome, outcome: "saved", sendAttempted: true });
	expect(await picture.controller.refresh()).toBe(true);
	expect(get(picture.controller)).toMatchObject({ deliveryOutcome: null, consent: null, channel: null, sendAttempted: false });
	expect(native.mock.calls.map(([command]) => command)).toEqual([
		"prepare_picture", "select_picture_channel", "send_picture", "save_picture", "prepare_picture", "dispose_picture",
	]);
	picture.destroy();
});

it("revokes on dismissal while allowing a committed request to report its final outcome", async () => {
	const pending = Promise.withResolvers<string>();
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce(authorization("permit"))
		.mockReturnValueOnce(pending.promise);
	const picture = createOfflinePicture(native);
	await picture.controller.open(recipe, "en");
	await picture.controller.selectChannel(channel);
	const sending = picture.send();
	picture.destroy();
	await Promise.resolve();
	expect(native).toHaveBeenCalledWith("revoke_picture_consent", { ticket: "permit" });
	expect(native).toHaveBeenCalledWith("dispose_picture", { previewId: "one" });
	pending.resolve("unconfirmed");
	expect(await sending).toBe("unconfirmed");
	expect(get(picture.controller)).toMatchObject({ status: "closed", deliveryOutcome: null });
});

it("keeps ambiguous delivery visible after saving and blocks new send actions from the modal", async () => {
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce(authorization("permit"))
		.mockRejectedValueOnce("unexpected failure").mockResolvedValueOnce("saved");
	const picture = createOfflinePicture(native);
	await picture.controller.open(recipe, "en");
	await picture.controller.selectChannel(channel);
	expect(await picture.send()).toBe("unconfirmed");
	expect(await picture.save()).toBe("saved");
	expect(get(picture.controller)).toMatchObject({ deliveryOutcome: "unconfirmed", outcome: "saved" });
	expect(await picture.controller.refresh()).toBe(false);
	expect(await picture.controller.selectChannel(other)).toBe(false);
	expect(await picture.send()).toBe("stale");
	expect(native.mock.calls.map(([command]) => command)).toEqual(["prepare_picture", "select_picture_channel", "send_picture", "save_picture"]);
	picture.destroy();
});

it("copies the exact preview without a native call, a destination or a changed preview", async () => {
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce("saved");
	const copyImage = vi.fn(async (_png: Blob) => {});
	const picture = createOfflinePicture(native, undefined, copyImage);
	expect(await picture.copy()).toBe("stale");
	await picture.controller.open(recipe, "en");
	const shown = get(picture.image);
	expect(await picture.copy()).toBe("copied");
	const png = copyImage.mock.calls[0][0];
	expect(png.type).toBe("image/png");
	expect([...new Uint8Array(await png.arrayBuffer())]).toEqual(preview("one").png);
	expect(get(picture.image)).toBe(shown);
	expect(get(picture.controller)).toMatchObject({ status: "ready", outcome: "copied", pendingAction: null, sendAttempted: false });
	expect(native).toHaveBeenCalledOnce();
	expect(await picture.save()).toBe("saved");
	expect(get(picture.controller).outcome).toBe("saved");
	picture.destroy();
	expect(await picture.copy()).toBe("stale");
	expect(copyImage).toHaveBeenCalledOnce();
});

it("reaches the clipboard inside the click, before anything asynchronous", async () => {
	const copyImage = vi.fn(async (_png: Blob) => {});
	const picture = createOfflinePicture(vi.fn().mockResolvedValueOnce(preview("one")), undefined, copyImage);
	await picture.controller.open(recipe, "en");
	const copying = picture.copy();
	// The browser only allows a clipboard write while it still counts as the user's click.
	expect(copyImage).toHaveBeenCalledOnce();
	await copying;
	picture.destroy();
});

it("reports a refused clipboard, allows another try and never copies an expired picture", async () => {
	vi.useFakeTimers();
	const copyImage = vi.fn(async (_png: Blob) => {}).mockRejectedValueOnce(new DOMException("private detail", "NotAllowedError"));
	const picture = createOfflinePicture(vi.fn().mockResolvedValueOnce(preview("one")), undefined, copyImage);
	await picture.controller.open(recipe, "en");
	expect(await picture.copy()).toBe("copyFailed");
	expect(get(picture.controller)).toMatchObject({ status: "ready", outcome: "copyFailed" });
	expect(await picture.copy()).toBe("copied");
	await vi.advanceTimersByTimeAsync(300_000);
	expect(await picture.copy()).toBe("stale");
	expect(copyImage).toHaveBeenCalledTimes(2);
	picture.destroy();
});

it("ignores a copy that finishes after the picture changed and waits for Save As", async () => {
	const slow = Promise.withResolvers<void>();
	const saving = Promise.withResolvers<string>();
	const native = vi.fn().mockResolvedValueOnce(preview("one")).mockResolvedValueOnce(preview("two"))
		.mockResolvedValueOnce(undefined).mockReturnValueOnce(saving.promise);
	const copyImage = vi.fn((_png: Blob) => slow.promise);
	const picture = createOfflinePicture(native, undefined, copyImage);
	await picture.controller.open(recipe, "en");
	const copying = picture.copy();
	await picture.controller.refresh();
	slow.resolve();
	expect(await copying).toBe("stale");
	expect(get(picture.controller)).toMatchObject({ status: "ready", outcome: null, preview: { previewId: "two" } });
	const save = picture.save();
	expect(await picture.copy()).toBe("unavailable");
	expect(copyImage).toHaveBeenCalledOnce();
	saving.resolve("saved");
	expect(await save).toBe("saved");
	picture.destroy();
});
