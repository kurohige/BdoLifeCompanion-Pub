import type { PictureSource } from "$lib/models/session-sharing";

const channelWatchers = new Set<(id: string) => void>();

export function watchPictureChannels(onChange: (id: string) => void): () => void {
	channelWatchers.add(onChange);
	return () => { channelWatchers.delete(onChange); };
}

export function invalidatePictureChannel(id: string): void {
	for (const onChange of [...channelWatchers]) onChange(id);
}

const openSources = new Map<() => void, PictureSource>();

export function trackSessionPicture(source: PictureSource, close: () => void): () => void {
	openSources.set(close, source);
	return () => { openSources.delete(close); };
}

/** Close previews of records removed from local history. */
export function invalidateSessionPictures(kinds: readonly PictureSource["kind"][], entryId?: string): void {
	for (const [close, source] of [...openSources]) {
		if (!kinds.includes(source.kind)) continue;
		if (entryId !== undefined && (!("entryId" in source) || source.entryId !== entryId)) continue;
		openSources.delete(close);
		try {
			close();
		} catch (error) {
			console.error("Failed to close a deleted session's picture preview:", error);
		}
	}
}
