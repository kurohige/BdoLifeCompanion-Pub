import { writable } from "svelte/store";
import type { PictureRequest, PictureSource } from "$lib/models/session-sharing";
import { getLocale } from "$lib/paraglide/runtime";

export const pictureRequestStore = writable<PictureRequest | null>(null);

/** Settings also opens a test picture without a saved-source request. */
export function pictureDialogOpen(): boolean {
	return document.querySelector("dialog[data-picture-preview][open]") !== null;
}

export function openPicture(source: PictureSource): void {
	pictureRequestStore.set({ source: { ...source }, locale: getLocale(), includeLocation: false, includeSilver: false });
}
