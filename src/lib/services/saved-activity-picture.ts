import { get } from "svelte/store";
import type { PictureRequest } from "$lib/models/session-sharing";
import { GRINDING_LOG_PENDING_KEY, grindingLogStore } from "$lib/stores/grinding";
import { HUNTING_LOG_PENDING_KEY, huntingLogStore } from "$lib/stores/hunting";
import { ROUTE_LOG_PENDING_KEY, routeLogsStore } from "$lib/stores/bartering-routes";
import { fishingSessionStore, gatheringSessionStore } from "$lib/stores/manual-sessions";
import { flushPendingSaves } from "./pending-saves";
import { selectActivityPicture, type SessionPictureData } from "./session-picture";

/** One read when the modal opens. Only native code builds the picture, from disk. */
export function savedPictureDetails(request: PictureRequest) {
	let data: SessionPictureData;
	switch (request.source.kind) {
		case "grinding": data = { grinding: get(grindingLogStore) }; break;
		case "hunting": data = { hunting: get(huntingLogStore) }; break;
		case "barter": data = { barter: get(routeLogsStore) }; break;
		case "fishing": data = { fishing: get(fishingSessionStore).history }; break;
		case "gathering": data = { gathering: get(gatheringSessionStore).history }; break;
		default: return null;
	}
	// Discover available controls without opting the player into any of them.
	return selectActivityPicture({ ...request, includeLocation: true, includeSilver: true }, data);
}

/** Wait only for this log. A just-added row can be queued behind a previous write. */
export function waitForSavedLog(kind: PictureRequest["source"]["kind"]) {
	const key = kind === "grinding" ? GRINDING_LOG_PENDING_KEY
		: kind === "hunting" ? HUNTING_LOG_PENDING_KEY
		: kind === "barter" ? ROUTE_LOG_PENDING_KEY : undefined;
	if (!key) return;
	return flushPendingSaves({ wanted: (candidate) => candidate === key, limitMs: 5000 });
}
