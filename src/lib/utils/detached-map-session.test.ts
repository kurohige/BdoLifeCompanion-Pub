import { describe, expect, it } from "vitest";
import type { Camera, MapAction, Scene } from "../models/detached-map";
import {
	acceptsSnapshot, closeMap, finishMapClose, newMapSession, openMap,
	receiveMapReply, takeMapCommand, updateMapScene, validCamera, type DetachedMapSession,
} from "./detached-map-session";

const routes: Scene = {
	kind: "routes",
	route: [],
	draft: [],
	routeMode: "trade",
	command: null,
	markers: [{
		id: "island", name: "Island", tier: 1, region: "inner", x: 1, y: 1,
		count: 0, isLast: false, isOpen: false, isCustom: false,
	}],
};
const fishing: Scene = { kind: "fishing", fishId: null, zoneKey: null, hoverZone: null };
const camera: Camera = { kind: "2d", x: 12, y: 34, zoom: -3 };
const context = { can3d: true, zoneKeys: new Set(["water"]) };
const start = () => openMap(newMapSession(), routes, "2d", null);
const reply = (state: DetachedMapSession, action: MapAction, session = state.active!.snapshot.session) =>
	receiveMapReply(state, { session, action }, context);
const detach = () => reply(start(), { type: "ready" }).state;

describe("detached map session", () => {
	it("ignores duplicate opens and ready after close during startup", () => {
		const opening = start();
		expect(openMap(opening, routes, "2d", null)).toBe(opening);
		const closing = closeMap(opening);
		expect(closing.active?.phase).toBe("closing");
		expect(reply(closing, { type: "ready" }).state).toBe(closing);
		expect(openMap(closing, fishing, "2d", null)).toBe(closing);
		const docked = finishMapClose(closing, closing.active!.snapshot.session);
		expect(docked.active).toBeNull();
		expect(openMap(docked, routes, "2d", null).active?.snapshot.session).not.toBe(opening.active?.snapshot.session);
	});

	it("reuses a ready window with a fresh session and ignores obsolete replies", () => {
		const detached = detach();
		const oldSession = detached.active!.snapshot.session;
		const switched = openMap(detached, fishing, "2d", camera);
		expect(switched.active?.phase).toBe("detached");
		expect(switched.active?.snapshot.scene).toBe(fishing);
		expect(reply(switched, { type: "failed" }, oldSession).state).toBe(switched);
		expect(finishMapClose(switched, oldSession)).toBe(switched);
		expect(reply(switched, { type: "zone", key: "missing", sequence: 1 }).selections).toEqual([]);
		expect(reply(switched, { type: "zone", key: "water", sequence: 1 }).selections).toHaveLength(1);
		expect(reply(switched, { type: "failed" }).state.active).toBeNull();
	});

	it("retains the final valid camera in closing and rejects late or malformed samples", () => {
		const closing = closeMap(detach());
		const latest = reply(closing, { type: "camera", camera, revision: 1, sequence: 3 }).state;
		expect(reply(latest, { type: "camera", camera: { ...camera, x: 0 }, revision: 1, sequence: 2 }).state).toBe(latest);
		expect(reply(latest, { type: "camera", camera: { ...camera, x: NaN }, revision: 1, sequence: 4 }).state).toBe(latest);
		const docked = finishMapClose(latest, latest.active!.snapshot.session);
		expect(docked.cameras.routes?.["2d"]).toEqual(camera);
	});

	it("gates snapshots by session and revision, and camera samples by the current mode revision", () => {
		const previous = detach();
		const current = updateMapScene(previous, { ...routes, route: ["island"] });
		const snapshot = current.active!.snapshot;
		expect(acceptsSnapshot(snapshot, snapshot.session, 1)).toBe(true);
		expect(acceptsSnapshot(snapshot, "previous", 0)).toBe(false);
		expect(acceptsSnapshot(snapshot, snapshot.session, 2)).toBe(false);
		expect(reply(current, { type: "mode", mode: "3d", revision: 1 }).state).toBe(current);
		const in3d = reply(current, { type: "mode", mode: "3d", revision: 2 }).state;
		const back = reply(in3d, { type: "mode", mode: "2d", revision: 3 }).state;
		expect(reply(back, { type: "camera", camera, revision: 2, sequence: 1 }).state).toBe(back);
		expect(reply(back, { type: "camera", camera, revision: 4, sequence: 2 }).state.cameras.routes?.["2d"]).toEqual(camera);
	});

	it("orders clicks, consumes invalid IDs, and preserves intent", () => {
		const detached = detach();
		const third = { type: "island", id: "island", intent: "plan", sequence: 3 } as const;
		const queued = reply(detached, third).state;
		expect(reply(queued, third).state).toBe(queued);
		const second = reply(queued, { ...third, id: "deleted", sequence: 2 }).state;
		const first = { ...third, intent: "trade", sequence: 1 } as const;
		const drained = reply(second, first);
		expect(drained.selections).toEqual([first, third]);
		expect(reply(drained.state, first).selections).toEqual([]);
		const clear = reply(drained.state, { type: "route-clear", confirmed: false, sequence: 4 });
		expect(clear.selections).toEqual([]);
		expect(reply(clear.state, { type: "route-undo", sequence: 5 }).selections).toHaveLength(1);
	});

	it("docks on an excessive sequence gap and starts the next session at one", () => {
		const detached = detach();
		expect(receiveMapReply(detached, null, context).state).toBe(detached);
		const click = { type: "island", id: "island", intent: "plan", sequence: 1 } as const;
		const failed = reply(detached, { ...click, sequence: 100 });
		expect(failed.error).toBe("click-sequence-gap");
		expect(failed.state.active?.phase).toBe("closing");
		expect(failed.selections).toEqual([]);
		const docked = finishMapClose(failed.state, detached.active!.snapshot.session);
		const reopened = openMap(docked, routes, "2d", null);
		expect(reply(reply(reopened, { type: "ready" }).state, click).selections).toEqual([click]);
	});

	it("validates camera shapes and consumes each search sequence once", () => {
		const three = { kind: "3d", target: [0, 1, 2], distance: 5, polar: 0, azimuth: -1 };
		expect(validCamera(three)).toBe(true);
		expect(validCamera({ ...three, target: [0, Infinity, 2] })).toBe(false);
		expect(validCamera({ ...three, distance: 0 })).toBe(false);
		expect(validCamera({ ...three, userTilt: "0" })).toBe(false);
		expect(validCamera({ kind: "sketch", x: 1, y: 2, zoom: 3 })).toBe(true);
		const command = { kind: "all", seq: 2 } as const;
		const first = takeMapCommand(command, 1);
		expect(first).toEqual({ command, consumed: 2 });
		expect(takeMapCommand(command, first.consumed)).toEqual({ command: null, consumed: 2 });
		expect(takeMapCommand({ ...command, seq: 1 }, first.consumed).command).toBeNull();
	});
});
