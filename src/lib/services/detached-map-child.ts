import { tick } from "svelte";
import { writable, get } from "svelte/store";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Camera, MapAction, OrderedMapAction, RouteMode, Snapshot } from "$lib/models/detached-map";
import { acceptsSnapshot, takeMapCommand } from "$lib/utils/detached-map-session";
import { MAP_REPLY, MAP_TRANSFER, MAP_WINDOW, type MapTransfer, type ChildMapMessage } from "./detached-map-events";
import type { MapAppearance } from "$lib/models/detached-map";
import { normalizeThemePreference, type ThemePreference } from "./theme";

type Unsequenced<A> = A extends { sequence: number } ? Omit<A, "sequence"> : never;

export function connectDetachedMap(boot: string, setLocale?: (locale: "en" | "es") => void, setTheme?: (preference: ThemePreference) => void) {
	const scene = writable<Snapshot | null>(null);
	let disposed = false;
	let session = "";
	let revision = 0;
	let themeSequence = -1;
	let clickSequence = 0;
	let requestedRouteMode: RouteMode | null = null;
	let cameraSequence = 0;
	let lastCamera = "";
	let consumedCommand = 0;
	let outgoing = Promise.resolve();
	let camera: (() => Camera | null) | undefined;
	const listeners: UnlistenFn[] = [];

	function send(payload: ChildMapMessage) {
		outgoing = outgoing.then(async () => {
			if (!disposed) await emitTo({ kind: "WebviewWindow", label: "main" }, MAP_REPLY, payload);
		}).catch((error: unknown) => console.error("Detached map event failed:", error));
		return outgoing;
	}

	function reply(action: MapAction) {
		if (get(scene)) return send({ type: "reply", reply: { session, action } });
	}

	function reportCamera(view: Camera) {
		const encoded = JSON.stringify(view);
		if (encoded === lastCamera) return;
		lastCamera = encoded;
		return reply({ type: "camera", camera: view, revision, sequence: ++cameraSequence });
	}

	function applyAppearance(appearance: MapAppearance | undefined) {
		if (!appearance || !Number.isSafeInteger(appearance.sequence) || appearance.sequence <= themeSequence) return;
		themeSequence = appearance.sequence;
		setTheme?.(normalizeThemePreference(appearance.preference));
	}

	async function receive(payload: MapTransfer) {
		if (disposed || !payload) return;
		if (payload.type === "theme") {
			if (payload.session === session && get(scene)) applyAppearance(payload.appearance);
			return;
		}
		if (payload.type === "stop") {
			if (payload.session !== session || !get(scene)) return;
			const view = camera?.();
			if (view) void reportCamera(view);
			scene.set(null);
			// Give Svelte time to destroy the renderer before allowing inline to mount.
			await tick();
			await send({ type: "stopped", session: payload.session });
			return;
		}
		const { snapshot } = payload;
		if (!snapshot || !/^[1-9]\d*$/.test(snapshot.session)
			|| Number(snapshot.session) < Number(boot) || Number(snapshot.session) < Number(session)) return;
		if (!acceptsSnapshot(snapshot, snapshot.session, snapshot.session === session ? revision : 0)) return;
		if (session !== snapshot.session) {
			session = snapshot.session;
			themeSequence = -1;
			clickSequence = 0;
			requestedRouteMode = null;
			cameraSequence = 0;
			lastCamera = "";
		} else if (!get(scene)) {
			return; // A delayed snapshot for a session that already stopped.
		}
		revision = snapshot.revision;
		applyAppearance(payload.appearance ?? { preference: "parchment", sequence: 0 });
		if (payload.locale === "en" || payload.locale === "es") setLocale?.(payload.locale);
		consumedCommand = Math.max(consumedCommand, payload.consumedCommand);
		if (snapshot.scene.kind === "routes") {
			const { command } = takeMapCommand(snapshot.scene.command, consumedCommand);
			scene.set({ ...snapshot, scene: { ...snapshot.scene, command } });
		} else {
			scene.set(snapshot);
		}
	}

	function requestDock() {
		void send({ type: "close", boot });
	}

	function dispose() {
		disposed = true;
		for (const unlisten of listeners.splice(0)) unlisten();
	}

	async function start() {
		const win = getCurrentWindow();
		if (win.label !== MAP_WINDOW || !/^[1-9]\d*$/.test(boot)) return;
		const add = (unlisten: UnlistenFn) => disposed ? unlisten() : listeners.push(unlisten);
		add(await listen<MapTransfer>(MAP_TRANSFER, ({ payload }) => void receive(payload), { target: { kind: "WebviewWindow", label: MAP_WINDOW } }));
		if (disposed) return;
		add(await win.onCloseRequested((event) => {
			event.preventDefault();
			requestDock();
		}));
		await send({ type: "ready", boot });
	}

	return {
		scene: { subscribe: scene.subscribe }, dispose, start, requestDock, reportCamera,
		setCameraReader(read: () => Camera | null) { camera = read; },
		routeIntent(): RouteMode {
			const snapshot = get(scene);
			return requestedRouteMode ?? (snapshot?.scene.kind === "routes" ? snapshot.scene.routeMode : "trade");
		},
		ordered(action: Unsequenced<OrderedMapAction>) {
			if (!get(scene)) return;
			if (action.type === "route-mode") requestedRouteMode = action.mode;
			return reply({ ...action, sequence: ++clickSequence });
		},
		commandHandled(sequence: number) {
			if (!Number.isSafeInteger(sequence) || sequence <= consumedCommand) return;
			consumedCommand = sequence;
			return reply({ type: "command-handled", sequence });
		},
		fishingMoveHandled(sequence: number) { return reply({ type: "fishing-move-handled", sequence }); },
		terrainFailed() { return reply({ type: "terrain-failed" }); },
		mode(mode: Snapshot["mode"]) { return reply({ type: "mode", mode, revision }); },
		fail() { return reply({ type: "failed" }); },
	};
}
