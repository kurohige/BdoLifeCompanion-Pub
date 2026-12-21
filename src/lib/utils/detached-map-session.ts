import type { Camera, MapMode, MapReply, OrderedMapAction, Scene, Snapshot } from "../models/detached-map";
import type { MapCommand } from "../models/world-map";

type Cameras = Partial<Record<Scene["kind"], Partial<Record<Camera["kind"], Camera>>>>;

interface ActiveMap {
	phase: "opening" | "detached" | "closing";
	snapshot: Snapshot;
	cameraSequence: number;
	cameraRevision: number;
	nextClick: number;
	pendingClicks: ReadonlyMap<number, OrderedMapAction>;
}

export interface DetachedMapSession {
	/** Retained through docking so a late reply cannot match a subsequent opening. */
	generation: number;
	cameras: Cameras;
	active: ActiveMap | null;
}

interface ReplyContext {
	can3d: boolean;
	zoneKeys: ReadonlySet<string>;
}

const MAX_CLICK_GAP = 32;

export function newMapSession(): DetachedMapSession {
	return { generation: 0, active: null, cameras: {} };
}

const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const ordinal = (value: number) => Number.isSafeInteger(value) && value > 0;

export function validCamera(value: unknown): value is Camera {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	if (v.kind === "2d" || v.kind === "sketch")
		return finite(v.x) && finite(v.y) && finite(v.zoom);
	return v.kind === "3d"
		&& Array.isArray(v.target) && v.target.length === 3 && Array.from(v.target).every(finite)
		&& typeof v.distance === "number" && finite(v.distance) && v.distance > 0
		&& finite(v.polar) && finite(v.azimuth) && (v.userTilt === undefined || finite(v.userTilt));
}

function matchesView(camera: Camera, scene: Scene, mode: MapMode): boolean {
	return camera.kind === mode || (camera.kind === "sketch" && scene.kind === "routes" && mode === "2d");
}

function rememberCamera(state: DetachedMapSession, scene: Scene, camera: Camera): Cameras {
	return { ...state.cameras, [scene.kind]: { ...state.cameras[scene.kind], [camera.kind]: camera } };
}

export function openMap(
	state: DetachedMapSession, scene: Scene, mode: MapMode, camera: Camera | null,
): DetachedMapSession {
	const active = state.active;
	if (active?.phase === "closing" || active?.snapshot.scene.kind === scene.kind) return state;
	const generation = state.generation + 1;
	const start = validCamera(camera) && matchesView(camera, scene, mode) ? camera : null;
	return {
		generation,
		cameras: start ? rememberCamera(state, scene, start) : state.cameras,
		active: {
			phase: active?.phase === "detached" ? "detached" : "opening",
			snapshot: { session: String(generation), revision: 1, scene, mode, camera: start },
			cameraSequence: 0,
			cameraRevision: 1,
			nextClick: 1,
			pendingClicks: new Map(),
		},
	};
}

export function updateMapScene(state: DetachedMapSession, scene: Scene): DetachedMapSession {
	const active = state.active;
	if (!active || active.phase === "closing" || active.snapshot.scene.kind !== scene.kind || active.snapshot.scene === scene)
		return state;
	const snapshot = { ...active.snapshot, scene, revision: active.snapshot.revision + 1 };
	return { ...state, active: { ...active, snapshot } };
}

export function closeMap(state: DetachedMapSession): DetachedMapSession {
	if (!state.active || state.active.phase === "closing") return state;
	return { ...state, active: { ...state.active, phase: "closing" } };
}

/** Match both expected and unexpected child destruction to the current session. */
export function finishMapClose(state: DetachedMapSession, session: string): DetachedMapSession {
	return state.active?.snapshot.session === session ? { ...state, active: null } : state;
}

/** The child starts tracking revisions at zero each time the main window assigns a session. */
export function acceptsSnapshot(snapshot: Snapshot | null, session: string, lastRevision: number): boolean {
	return !!snapshot && snapshot.session === session && ordinal(snapshot.revision) && snapshot.revision > lastRevision
		&& (snapshot.mode === "2d" || snapshot.mode === "3d")
		&& (snapshot.scene?.kind === "routes" || snapshot.scene?.kind === "fishing")
		&& (snapshot.camera === null || (validCamera(snapshot.camera) && matchesView(snapshot.camera, snapshot.scene, snapshot.mode)));
}

/** Seed with the last sequence the previous renderer consumed. Keep command sequences monotonic
 * across renderer mounts for this map session so search moves cannot replay during handoff. */
export function takeMapCommand(command: MapCommand | null, consumed: number) {
	if (!command || !ordinal(command.seq) || command.seq <= consumed)
		return { command: null, consumed };
	return { command, consumed: command.seq };
}

function validSelection(action: OrderedMapAction, scene: Scene, zoneKeys: ReadonlySet<string>): boolean {
	if (action.type === "zone") return scene.kind === "fishing" && (action.key === null || zoneKeys.has(action.key));
	if (scene.kind !== "routes") return false;
	switch (action.type) {
		case "island":
			return (action.intent === "trade" || action.intent === "plan")
				&& (action.id === null || scene.markers.some((marker) => marker.id === action.id));
		case "route-mode":
			return action.mode === "trade" || action.mode === "plan";
		case "route-undo":
			return true;
		case "route-clear":
			return action.confirmed === true;
	}
}

export function receiveMapReply(
	state: DetachedMapSession, reply: MapReply | null | undefined, context: ReplyContext,
): { state: DetachedMapSession; selections: OrderedMapAction[]; error?: "click-sequence-gap" } {
	const active = state.active;
	const unchanged = { state, selections: [] };
	if (!active || !reply?.action || active.snapshot.session !== reply.session) return unchanged;

	const action = reply.action;
	const { snapshot, phase } = active;
	const { scene, mode } = snapshot;
	if (action.type === "failed")
		return { ...unchanged, state: finishMapClose(state, reply.session) };
	if (action.type === "dock") return { ...unchanged, state: closeMap(state) };
	if (action.type === "ready" && phase === "opening")
		return { ...unchanged, state: { ...state, active: { ...active, phase: "detached" } } };
	if (phase === "opening") return unchanged;

	// Closing can still receive the final camera. Keep its snapshot revision for the last transfer.
	if (action.type === "camera" && ordinal(action.sequence) && action.sequence > active.cameraSequence
		&& ordinal(action.revision) && action.revision >= active.cameraRevision && action.revision <= snapshot.revision
		&& validCamera(action.camera) && matchesView(action.camera, scene, mode)) {
		const camera = action.camera;
		return {
			...unchanged,
			state: {
				...state,
				cameras: rememberCamera(state, scene, camera),
				active: { ...active, snapshot: { ...snapshot, camera }, cameraSequence: action.sequence },
			},
		};
	}
	if (phase !== "detached") return unchanged;

	if (action.type === "mode" && action.revision === snapshot.revision
		&& action.mode !== mode && (action.mode === "2d" || (action.mode === "3d" && context.can3d))) {
		const camera = state.cameras[scene.kind]?.[action.mode] ?? null;
		const next = { ...snapshot, mode: action.mode, camera, revision: snapshot.revision + 1 };
		return { ...unchanged, state: { ...state, active: { ...active, snapshot: next, cameraRevision: next.revision } } };
	}
	if (action.type !== "island" && action.type !== "zone" && action.type !== "route-mode"
		&& action.type !== "route-undo" && action.type !== "route-clear") return unchanged;
	const sequence = action.sequence;
	let nextClick = active.nextClick;
	if (!ordinal(sequence) || sequence < nextClick || active.pendingClicks.has(sequence)) return unchanged;
	if (sequence - nextClick > MAX_CLICK_GAP)
		return { ...unchanged, state: closeMap(state), error: "click-sequence-gap" };

	const pendingClicks = new Map(active.pendingClicks);
	pendingClicks.set(sequence, action);
	const selections: OrderedMapAction[] = [];
	for (let click = pendingClicks.get(nextClick); click; click = pendingClicks.get(nextClick)) {
		if (validSelection(click, scene, context.zoneKeys)) selections.push(click);
		pendingClicks.delete(nextClick++);
	}
	return { state: { ...state, active: { ...active, nextClick, pendingClicks } }, selections };
}
