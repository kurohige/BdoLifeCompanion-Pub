import { get } from "svelte/store";
import { expect, it, vi } from "vitest";
import { createPictureChannels } from "./picture-channels";
import { createPicturePreviewController } from "./session-picture-preview";

const source = { kind: "recipe", category: "cooking", recipeId: "beer" } as const;
const channel = { id: "a", label: "Channel", revision: 1, state: "ready" } as const;
const wire = (previewId: string) => ({ previewId, png: [137], expiresAtMs: 10000, description: "Beer" });

it("aborts superseded generation, releases late results and closes all source subscriptions", async () => {
	const first = Promise.withResolvers<unknown>();
	const second = Promise.withResolvers<unknown>();
	const disposer = vi.fn();
	const detach = vi.fn();
	const prepare = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
	const ctl = createPicturePreviewController({ prepare, disposePreview: disposer, watchSource: () => detach, now: () => 1 });
	const opened = ctl.open(source, "en");
	const translated = ctl.setLocale("es");
	expect(prepare.mock.calls[0][1].aborted).toBe(true);
	second.resolve(wire("second"));
	expect(await translated).toBe(true);
	const readPng = vi.fn(() => [137]);
	first.resolve({ ...wire("first"), get png() { return readPng(); } });
	expect(await opened).toBe(false);
	expect(get(ctl)).toMatchObject({ status: "ready", request: { locale: "es" }, preview: { previewId: "second" } });
	expect(readPng).not.toHaveBeenCalled();
	expect(disposer).toHaveBeenCalledWith("first");
	ctl.close();
	await Promise.resolve();
	expect(disposer).toHaveBeenCalledWith("second");
	expect(detach).toHaveBeenCalledOnce();
	expect(get(ctl)).toMatchObject({ status: "closed", preview: null, request: null });
});

it("binds consent to current content and channel, with explicit single-use consumption", async () => {
	const first = Promise.withResolvers<unknown>();
	const second = Promise.withResolvers<unknown>();
	const revoke = vi.fn();
	const authorize = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		.mockResolvedValue({ ticket: "use-once", label: "Channel", expiresAtMs: 10 });
	const ctl = createPicturePreviewController({
		prepare: async () => wire("preview"), authorize, revokeConsent: revoke, now: () => 1,
	});
	await ctl.open(source, "en");
	const oldChannel = ctl.selectChannel(channel);
	const newChannel = ctl.selectChannel({ ...channel, id: "b", label: "Another channel", revision: 2 });
	first.resolve({ ticket: "old", label: "Channel", expiresAtMs: 10 });
	expect(await oldChannel).toBe(false);
	expect(revoke).toHaveBeenCalledWith("old");
	second.resolve({ ticket: "new", label: "Another channel", expiresAtMs: 10 });
	expect(await newChannel).toBe(true);
	expect(authorize.mock.calls[1][0]).toEqual({ previewId: "preview", channelId: "b", revision: 2 });
	expect(await ctl.editItems([{ itemId: "trusted", count: 2 }])).toBe(true);
	expect(revoke).toHaveBeenCalledWith("new");
	expect(get(ctl)).toMatchObject({ channel: null, consent: null });
	expect(await ctl.selectChannel(channel)).toBe(true);
	const send = vi.fn(async () => "sent");
	expect(await ctl.send(send)).toBe("sent");
	expect(await ctl.send(send)).toBe("stale");
	expect(send).toHaveBeenCalledExactlyOnceWith("use-once");
	expect(await ctl.selectChannel(channel)).toBe(false);
	expect(await ctl.save(async () => "saved")).toBe("saved");
	ctl.dispose();
});

it.each(["rename", "replace", "remove"] as const)("revokes only the affected selection on %s and keeps the image", async (action) => {
	const revokeConsent = vi.fn();
	const ctl = createPicturePreviewController({
		prepare: async () => wire("current"), now: () => 1, revokeConsent,
		authorize: async () => ({ ticket: "ticket", label: channel.label, expiresAtMs: 10 }),
	});
	const native = vi.fn().mockResolvedValue([]);
	const channels = createPictureChannels(native);
	await ctl.open(source, "en");
	expect(await ctl.selectChannel(channel)).toBe(true);
	await channels.remove({ ...channel, id: "b" });
	native.mockRejectedValueOnce("duplicateWebhook");
	await channels.replace(channel, "duplicate");
	expect(get(ctl).consent?.ticket).toBe("ticket");
	expect(revokeConsent).not.toHaveBeenCalled();
	await channels[action](channel, "replacement");
	expect(get(ctl)).toMatchObject({ channel: null, consent: null, preview: { previewId: "current" } });
	expect(await ctl.send(vi.fn())).toBe("stale");
	expect(revokeConsent).toHaveBeenCalledExactlyOnceWith("ticket");
	ctl.dispose();
});

it("discards a late authorization when the channel revision was stale", async () => {
	const pending = Promise.withResolvers<unknown>();
	const revokeConsent = vi.fn();
	const ctl = createPicturePreviewController({
		prepare: async () => wire("current"), now: () => 1, revokeConsent, authorize: () => pending.promise,
	});
	await ctl.open(source, "en");
	const selection = ctl.selectChannel(channel);
	await createPictureChannels(vi.fn().mockRejectedValue("stale")).remove(channel);
	pending.resolve({ ticket: "late", label: channel.label, expiresAtMs: 10 });
	expect(await selection).toBe(false);
	expect(revokeConsent).toHaveBeenCalledExactlyOnceWith("late");
	expect(get(ctl)).toMatchObject({ channel: null, consent: null, pendingAction: null });
	ctl.dispose();
});

it("ignores an old save completion after source invalidation and blocks a pending craft", async () => {
	let craft: object | null = null;
	let change = () => {};
	const save = Promise.withResolvers<unknown>();
	const prepare = vi.fn(async () => wire("current"));
	const controller = createPicturePreviewController({
		prepare, now: () => 1,
		craftSource: {
			read: () => craft,
			watch(callback) { change = callback; return () => { change = () => {}; }; },
		},
	});
	const entry = { ...source, kind: "craft", entryId: "row" } as const;
	expect(await controller.open(entry, "en")).toBe(false);
	expect(prepare).not.toHaveBeenCalled();
	craft = { yielded: 3 };
	change();
	expect(await controller.refresh()).toBe(true);
	const saving = controller.save(() => save.promise);
	craft = null;
	change();
	save.resolve("saved");
	expect(await saving).toBe("stale");
	expect(get(controller)).toMatchObject({ status: "idle", preview: null, outcome: null, channel: null });
	controller.close();
});

it("ignores detached watchers and late saves after expiration", async () => {
	let now = 1;
	const watchers: Array<() => void> = [];
	const save = Promise.withResolvers<unknown>();
	const ctl = createPicturePreviewController({
		now: () => now,
		prepare: async (request) => wire(request.source.kind === "recipe" ? request.source.recipeId : "result"),
		watchSource(_source, change) { watchers.push(change); return () => {}; },
	});
	await ctl.open(source, "en");
	await ctl.open({ ...source, recipeId: "another" }, "en");
	watchers[0]();
	expect(get(ctl).preview?.previewId).toBe("another");
	expect(await ctl.save(async () => "sent")).toBe("saveFailed");
	const pending = ctl.save(() => save.promise);
	now = 10000;
	save.resolve("saved");
	expect(await pending).toBe("stale");
	expect(get(ctl).preview).toBeNull();
	ctl.close();
	const generation = get(ctl).generation;
	watchers[1]();
	expect(get(ctl).generation).toBe(generation);
});

it("revokes existing consent when changing to an unavailable channel", async () => {
	const revokeConsent = vi.fn();
	const authorize = vi.fn(async () => ({ ticket: "previous", label: "Channel", expiresAtMs: 10 }));
	const ctl = createPicturePreviewController({ authorize, revokeConsent, now: () => 1, prepare: async () => wire("preview") });
	await ctl.open(source, "en");
	expect(await ctl.selectChannel(channel)).toBe(true);
	expect(await ctl.selectChannel({ ...channel, state: "unavailable", id: "another" })).toBe(false);
	expect(revokeConsent).toHaveBeenCalledWith("previous");
	expect(authorize).toHaveBeenCalledOnce();
	expect(await ctl.send(vi.fn())).toBe("stale");
	expect(get(ctl).preview?.previewId).toBe("preview");
	ctl.close();
});
