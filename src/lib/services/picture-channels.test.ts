import { expect, it, vi } from "vitest";
import { createPictureChannels } from "./picture-channels";

const ready = { id: "a".repeat(32), label: "Guild crafting", revision: 1, state: "ready" } as const;
const unavailable = { id: "b".repeat(32), label: "Unavailable", revision: 0, state: "unavailable" } as const;

it("loads only on demand and sends the chosen ID and revision on mutations", async () => {
	const native = vi.fn()
		.mockResolvedValueOnce([ready, unavailable])
		.mockResolvedValueOnce([ready, unavailable, { ...ready, id: "c".repeat(32), label: "Cooking" }])
		.mockResolvedValueOnce([{ ...ready, label: "Workshop", revision: 2 }, unavailable])
		.mockResolvedValueOnce([{ ...ready, revision: 2 }, unavailable])
		.mockResolvedValueOnce([ready]);
	const channels = createPictureChannels(native);
	expect(native).not.toHaveBeenCalled();
	expect(await channels.list()).toEqual({ ok: true, channels: [ready, unavailable] });
	expect(await channels.add("  Cooking ", "setup-value")).toMatchObject({ ok: true, channels: [{}, {}, { label: "Cooking" }] });
	expect(await channels.rename(ready, " Workshop  ")).toMatchObject({ ok: true, channels: [{ label: "Workshop", revision: 2 }, {}] });
	expect(await channels.replace(ready, "replacement-value")).toMatchObject({ ok: true, channels: [{ revision: 2 }, {}] });
	expect(await channels.remove(unavailable)).toEqual({ ok: true, channels: [ready] });
	expect(native.mock.calls).toEqual([
		["list_picture_channels", {}],
		["add_picture_channel", { label: "Cooking", url: "setup-value" }],
		["rename_picture_channel", { id: ready.id, revision: 1, label: "Workshop" }],
		["replace_picture_channel", { id: ready.id, revision: 1, url: "replacement-value" }],
		["remove_picture_channel", { id: unavailable.id, revision: 0 }],
	]);
});

it("connects by login with the label and language only", async () => {
	const native = vi.fn().mockResolvedValueOnce([ready]).mockRejectedValueOnce("timedOut").mockRejectedValueOnce("portInUse");
	const channels = createPictureChannels(native);
	expect(await channels.connect(" Guild crafting ", "es")).toEqual({ ok: true, channels: [ready] });
	expect(native).toHaveBeenLastCalledWith("connect_picture_channel", { label: "Guild crafting", locale: "es" });
	expect(await channels.connect("Guild", "en")).toEqual({ ok: false, error: "timedOut" });
	expect(await channels.connect("Guild", "en")).toEqual({ ok: false, error: "portInUse" });
	expect(await channels.connect("Guild/Crafting", "en")).toEqual({ ok: false, error: "invalidLabel" });
	expect(native).toHaveBeenCalledTimes(3);
});

it.each(["", " ", "x".repeat(65), "🐟".repeat(65), "Trailing tab\t", "Bell\u0007", "Bidi\u202e",
	"Isolate\u2066", "https://example.test/", "www.example.test", "example.test", "Guild/Crafting", "Guild\\Crafting"])(
	"rejects an invalid label before IPC (%j)", async (label) => {
		const native = vi.fn();
		const channels = createPictureChannels(native);
		expect(await channels.add(label, "setup-value")).toEqual({ ok: false, error: "invalidLabel" });
		expect(await channels.rename(ready, label)).toEqual({ ok: false, error: "invalidLabel" });
		expect(native).not.toHaveBeenCalled();
	},
);

it("counts the longest accepted Unicode label in code points", async () => {
	const label = "🐟".repeat(64);
	const native = vi.fn().mockResolvedValue([{ ...ready, label }]);
	expect(await createPictureChannels(native).rename(ready, `  ${label}  `)).toMatchObject({ ok: true });
	expect(native).toHaveBeenCalledWith("rename_picture_channel", { id: ready.id, revision: ready.revision, label });
});

it.each([
	[ready, ready],
	[{ ...ready, id: "sensitive-detail" }],
	[{ ...ready, revision: 0 }],
	[{ ...ready, url: "secret" }],
	[{ ...ready, label: "https://example.test/token" }],
	[{ ...unavailable, revision: 2 }],
	[{ ...unavailable, label: "Untrusted" }],
])("fails closed on an unsafe channel summary", async (...response) => {
	const native = vi.fn().mockResolvedValue(response);
	expect(await createPictureChannels(native).list()).toEqual({ ok: false, error: "unavailable" });
});

it("exposes only the agreed command errors", async () => {
	const native = vi.fn();
	const channels = createPictureChannels(native);
	for (const error of ["invalidLabel", "invalidWebhook", "duplicateLabel", "duplicateWebhook", "stale", "unavailable", "forbidden"]) {
		native.mockRejectedValueOnce(error);
		expect(await channels.list()).toEqual({ ok: false, error });
	}
	for (const invalid of ["sensitive detail", { error: "duplicateWebhook", detail: "sensitive detail" }]) {
		native.mockRejectedValueOnce(invalid);
		expect(await channels.list()).toEqual({ ok: false, error: "unavailable" });
	}
});
