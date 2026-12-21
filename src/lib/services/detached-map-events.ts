import type { MapAppearance, MapReply, Snapshot } from "$lib/models/detached-map";

export const MAP_WINDOW = "map";
export const MAP_TRANSFER = "detached-map-transfer";
export const MAP_REPLY = "detached-map-reply";

export type MapTransfer =
	| { type: "snapshot"; snapshot: Snapshot; consumedCommand: number; locale?: "en" | "es"; appearance?: MapAppearance }
	| { type: "theme"; session: string; appearance: MapAppearance }
	| { type: "stop"; session: string };

export type ChildMapMessage =
	| { type: "ready"; boot: string }
	| { type: "reply"; reply: MapReply }
	| { type: "stopped"; session: string }
	| { type: "close"; boot: string };
