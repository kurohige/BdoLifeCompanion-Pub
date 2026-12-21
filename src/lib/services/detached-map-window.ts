import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import type { Camera, MapAppearance, MapMode, OrderedMapAction, Scene } from "$lib/models/detached-map";
import { closeMap, finishMapClose, newMapSession, openMap, receiveMapReply, updateMapScene, validCamera } from "$lib/utils/detached-map-session";
import { clampToWorkArea, positionIsOnScreen, type Rect } from "./window-bounds";
import { MAP_REPLY, MAP_TRANSFER, MAP_WINDOW, type ChildMapMessage, type MapTransfer } from "./detached-map-events";

interface Hooks {
	scene(kind: Scene["kind"]): Scene;
	can3d(): boolean;
	zoneKeys(): ReadonlySet<string>;
	selection(action: OrderedMapAction): void;
	mode(kind: Scene["kind"], mode: MapMode): void;
	consumedCommand(): number;
	commandHandled(sequence: number): void;
	fishingMoveHandled?(sequence: number): void;
	terrainFailed?(): void;
	locale?(): "en" | "es";
	camera?(kind: Scene["kind"], camera: Camera): void;
	error(): void;
	title(): string;
}

const READY_MS = 8000;
const STOP_MS = 1000;

interface Opening {
	win: WebviewWindow | null;
	boot: string;
	timer: ReturnType<typeof setTimeout>;
	listeners: UnlistenFn[];
	ready: boolean;
	finishing?: Promise<void>;
}

export function createDetachedMapWindow(hooks: Hooks) {
	let state = newMapSession();
	const session = writable(state);
	const released = writable<Scene["kind"] | null>(null);
	let opening: Opening | null = null;
	let creating = false;
	let bounds: Rect | null = null;
	let exiting = false;
	let replacement: { kind: Scene["kind"]; mode: MapMode; camera: Camera | null } | null = null;
	let outgoing = Promise.resolve();
	let publishedRevision = 0;
	let publishedSession = "";
	let appearance: MapAppearance = { preference: "parchment", sequence: 0 };

	function set(next: typeof state) {
		if (next === state) return;
		state = next;
		session.set(next);
	}

	function keep(target: Opening, unlisten: UnlistenFn) {
		if (opening === target && !target.finishing) target.listeners.push(unlisten);
		else unlisten();
	}

	async function captureBounds(win: WebviewWindow) {
		try {
			if (await win.isMinimized() || await win.isMaximized()) return;
			const [pos, size] = await Promise.all([win.outerPosition(), win.innerSize()]);
			if (opening?.win === win) bounds = { x: pos.x, y: pos.y, w: size.width, h: size.height };
		} catch {
			// A native close can win the race with a bounds read.
		}
	}

	async function restoreBounds(target: Opening, win: WebviewWindow) {
		const saved = bounds;
		if (saved && await positionIsOnScreen(saved.x, saved.y, saved.w, saved.h)) {
			const rect = await clampToWorkArea(saved);
			if (opening !== target || target.finishing) return;
			await win.setPosition(new PhysicalPosition(rect.x, rect.y));
			await win.setSize(new PhysicalSize(rect.w, rect.h));
		}
	}

	function finish(target: Opening, error = false, destroyed = false): Promise<void> {
		if (opening !== target) return Promise.resolve();
		if (target.finishing) return target.finishing;
		clearTimeout(target.timer);
		replacement = null;
		target.finishing = Promise.resolve().then(async () => {
			for (const unlisten of target.listeners.splice(0)) unlisten();
			const win = target.win;
			if (win && !destroyed) {
				await captureBounds(win);
				await win.destroy().catch(() => undefined);
			}
			const active = state.active;
			if (active) set(finishMapClose(state, active.snapshot.session));
			opening = null;
			released.set(null);
			if (error && !exiting) hooks.error();
		});
		return target.finishing;
	}

	function send(target: Opening, message: MapTransfer) {
		outgoing = outgoing.then(async () => {
			if (opening !== target || target.finishing || !target.win) return;
			const id = message.type === "snapshot" ? message.snapshot.session : message.session;
			if (state.active?.snapshot.session !== id) return;
			await target.win.emitTo({ kind: "WebviewWindow", label: MAP_WINDOW }, MAP_TRANSFER, message);
		}).catch(() => void finish(target, true));
	}

	async function publish(target: Opening) {
		const active = state.active;
		if (opening !== target || target.finishing || !target.ready || active?.phase !== "detached") return;
		released.set(active.snapshot.scene.kind);
		// Svelte destroys the inline renderer during this flush.
		await tick();
		if (opening !== target || target.finishing || state.active?.phase !== "detached") return;
		const snapshot = state.active.snapshot;
		if (publishedSession === snapshot.session && publishedRevision >= snapshot.revision) return;
		publishedSession = snapshot.session;
		publishedRevision = snapshot.revision;
		send(target, { type: "snapshot", snapshot, consumedCommand: hooks.consumedCommand(), locale: hooks.locale?.(), appearance });
	}

	function setTheme(preference: MapAppearance["preference"]) {
		if (appearance.preference === preference) return;
		appearance = { preference, sequence: appearance.sequence + 1 };
		// During opening or replacement, publish() carries the latest choice.
		if (opening && state.active?.phase === "detached" && publishedSession === state.active.snapshot.session) {
			send(opening, { type: "theme", session: publishedSession, appearance });
		}
	}

	function sync(kind: Scene["kind"]) {
		if (!opening || state.active?.snapshot.scene.kind !== kind || state.active.phase === "closing") return;
		set(updateMapScene(state, hooks.scene(kind)));
		void publish(opening);
	}

	function refreshLocale() {
		const kind = state.active?.snapshot.scene.kind;
		if (kind) sync(kind);
	}

	function requestStop(target: Opening) {
		const session = state.active?.snapshot.session;
		if (!session || target.finishing) return;
		if (!target.ready || publishedSession !== session) {
			void finish(target);
			return;
		}
		set(closeMap(state));
		clearTimeout(target.timer);
		target.timer = setTimeout(() => void finish(target, true), STOP_MS);
		send(target, { type: "stop", session });
	}

	function receive(target: Opening, message: ChildMapMessage) {
		const active = state.active;
		if (!active || opening !== target || target.finishing || !message) return;
		const { snapshot } = active;
		switch (message.type) {
			case "ready":
				if (target.ready || message.boot !== target.boot || active.phase !== "opening") return;
				target.ready = true;
				clearTimeout(target.timer);
				set(receiveMapReply(state, { session: snapshot.session, action: { type: "ready" } }, hooksContext()).state);
				void publish(target);
				return;
			case "close":
				if (message.boot === target.boot) dock();
				return;
			case "stopped": {
				if (message.session !== snapshot.session || active.phase !== "closing") return;
				const next = replacement;
				replacement = null;
				if (!next) {
					void finish(target);
					return;
				}
				clearTimeout(target.timer);
				set(openMap(finishMapClose(state, snapshot.session), hooks.scene(next.kind), next.mode, next.camera));
				set(receiveMapReply(state, { session: state.active!.snapshot.session, action: { type: "ready" } }, hooksContext()).state);
				void publish(target);
				return;
			}
			case "reply": {
				if (message.reply?.session !== snapshot.session || !message.reply.action) return;
				const { action } = message.reply;
				if (action.type === "ready") return;
				if (action.type === "dock") {
					dock();
					return;
				}
				if (action.type === "failed") {
					void finish(target, true);
					return;
				}
				if (action.type === "terrain-failed" && active.phase === "detached" && snapshot.mode === "3d") {
					const result = receiveMapReply(state, { session: snapshot.session, action: { type: "mode", mode: "2d", revision: snapshot.revision } }, hooksContext());
					set(result.state);
					hooks.mode(snapshot.scene.kind, "2d");
					hooks.terrainFailed?.();
					void publish(target);
					return;
				}
				if (action.type === "fishing-move-handled") {
					if (snapshot.scene.kind === "fishing" && active.phase !== "opening") hooks.fishingMoveHandled?.(action.sequence);
					return;
				}
				if (action.type === "command-handled") {
					if (snapshot.scene.kind === "routes" && active.phase !== "opening") hooks.commandHandled(action.sequence);
					return;
				}
				const result = receiveMapReply(state, message.reply, hooksContext());
				set(result.state);
				if (action.type === "camera" && result.state.active !== active) hooks.camera?.(snapshot.scene.kind, action.camera);
				if (result.error) {
					void finish(target, true);
					return;
				}
				for (const selection of result.selections) hooks.selection(selection);
				if (state.active?.snapshot.mode !== snapshot.mode && state.active) {
					hooks.mode(snapshot.scene.kind, state.active.snapshot.mode);
					void publish(target);
				}
			}
		}
	}

	function hooksContext() {
		return { can3d: hooks.can3d(), zoneKeys: hooks.zoneKeys() };
	}

	function dock() {
		replacement = null;
		if (opening && state.active?.phase !== "closing") requestStop(opening);
	}

	async function focus() {
		const target = opening;
		if (!target?.win || target.finishing || !target.ready) return;
		try {
			await target.win.unminimize();
			await target.win.setFocus();
		} catch {
			await finish(target, true);
		}
	}

	async function open(kind: Scene["kind"], mode: MapMode, camera: Camera | null = null) {
		if (exiting || (!opening && creating) || opening?.finishing || state.active?.phase === "closing") return;
		camera ??= state.cameras[kind]?.[mode] ?? (kind === "routes" && mode === "2d" ? state.cameras.routes?.sketch ?? null : null);
		if (state.active?.snapshot.scene.kind === kind) {
			if (state.active.phase === "detached") await focus();
			return;
		}
		if (opening?.ready && publishedSession === state.active?.snapshot.session) {
			replacement = { kind, mode, camera };
			requestStop(opening);
			return;
		}

		set(openMap(state, hooks.scene(kind), mode, camera));
		if (opening) {
			void publish(opening);
			return;
		}
		const boot = state.active!.snapshot.session;
		const target: Opening = {
			boot, win: null, listeners: [], ready: false,
			timer: setTimeout(() => void finish(target, true), READY_MS),
		};
		opening = target;
		try {
			keep(target, await listen<ChildMapMessage>(MAP_REPLY, ({ payload }) => receive(target, payload), { target: { kind: "WebviewWindow", label: "main" } }));
			if (opening !== target || target.finishing) return;
			const path = import.meta.env.DEV ? "/map" : "/map.html";
			const win = new WebviewWindow(MAP_WINDOW, {
				url: path + "?boot=" + encodeURIComponent(boot),
				title: hooks.title(), width: 900, height: 640, minWidth: 360, minHeight: 280,
				center: true, decorations: true, resizable: true,
			});
			target.win = win;
			creating = true;
			// Creation completes asynchronously. Keep these two local listeners
			// until the constructor settles, even if the user already docked.
			const created = win.once("tauri://created", async () => {
				try {
					if (opening !== target || target.finishing) await win.destroy().catch(() => undefined);
					else void restoreBounds(target, win).catch(() => undefined);
				} finally {
					creating = false;
					(await created)();
					(await failed)();
				}
			});
			const failed = win.once("tauri://error", async () => {
				creating = false;
				(await created)();
				(await failed)();
				await finish(target, true, true);
			});
			const handlers = await Promise.allSettled([
				win.once("tauri://destroyed", () => void finish(target, true, true)),
				win.onMoved(() => void captureBounds(win)),
				win.onResized(() => void captureBounds(win)),
			]);
			for (const result of handlers) if (result.status === "fulfilled") keep(target, result.value);
			if (handlers.some((result) => result.status === "rejected")) await finish(target, true);
		} catch {
			await finish(target, true);
		}
	}

	function rememberInlineCamera(kind: Scene["kind"], camera: Camera) {
		if (!validCamera(camera) || get(released) === kind) return;
		const active = state.active;
		const snapshot = active?.snapshot;
		const qualifies = active?.phase === "opening" && snapshot?.scene.kind === kind
			&& (camera.kind === snapshot.mode || (snapshot.mode === "2d" && kind === "routes" && camera.kind === "sketch"));
		if (JSON.stringify(state.cameras[kind]?.[camera.kind]) === JSON.stringify(camera)
			&& (!qualifies || JSON.stringify(snapshot?.camera) === JSON.stringify(camera))) return;
		const next = qualifies && active && snapshot
			? { ...active, snapshot: { ...snapshot, camera } }
			: active;
		set({ ...state, active: next, cameras: { ...state.cameras, [kind]: { ...state.cameras[kind], [camera.kind]: camera } } });
	}

	async function shutdown() {
		exiting = true;
		if (opening) await finish(opening);
	}

	return { session: { subscribe: session.subscribe }, released: { subscribe: released.subscribe }, open, dock, focus, sync, refreshLocale, setTheme, shutdown, rememberInlineCamera };
}
