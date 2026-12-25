import { invoke } from "@tauri-apps/api/core";
import { waitForSavedLog } from "./saved-activity-picture";
import { writable } from "svelte/store";
import { createPicturePreviewController, type PicturePreviewDependencies } from "./session-picture-preview";

type NativeCall = (command: string, args: Record<string, unknown>) => Promise<unknown>;
type CopyImage = (png: Blob) => Promise<void>;

const copyToClipboard: CopyImage = (png) => navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);

/** One instance per open dialog. Pass only native handles to Save As and Send. */
export function createOfflinePicture(
	call: NativeCall = invoke,
	craftSource?: PicturePreviewDependencies["craftSource"],
	copyImage: CopyImage = copyToClipboard,
) {
	let intent = 0;
	const controller = createPicturePreviewController({
		craftSource,
		prepare: async (request, signal) => {
			const waiting = waitForSavedLog(request.source.kind);
			if (waiting && (await waiting).length) throw "pictureUnavailable";
			if (signal.aborted) return;
			return call("prepare_picture", { request });
		},
		prepareTest: (locale) => call("prepare_test_picture", { locale }),
		disposePreview: async (previewId) => { await call("dispose_picture", { previewId }); },
		authorize: (choice) => call("select_picture_channel", { choice, intent: ++intent }),
		revokeConsent: async (ticket) => { await call("revoke_picture_consent", { ticket }); },
	});
	const url = writable<string | null>(null);
	let activeId: string | undefined;
	let activePng: Blob | null = null;
	let activeUrl: string | null = null;
	const detach = controller.subscribe(({ preview }) => {
		if (preview?.previewId === activeId) return;
		if (activeUrl) URL.revokeObjectURL(activeUrl);
		activeId = preview?.previewId;
		// The decoder owns the entire Uint8Array buffer. Blob takes an immutable snapshot.
		activePng = preview && new Blob([preview.png.buffer as ArrayBuffer], { type: "image/png" });
		activeUrl = activePng && URL.createObjectURL(activePng);
		url.set(activeUrl);
	});
	return {
		controller,
		image: { subscribe: url.subscribe },
		/** Puts the picture on screen on the Windows clipboard. Nothing is sent. */
		copy: () => controller.copy(async () => {
			if (!activePng) throw Error("No picture");
			await copyImage(activePng);
		}),
		save: () => controller.save((previewId) => call("save_picture", { previewId })),
		send: () => controller.send((ticket) => call("send_picture", { ticket })),
		destroy() {
			controller.dispose();
			detach();
		},
	};
}
