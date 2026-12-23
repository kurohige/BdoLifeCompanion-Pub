/**
 * The 3D engine's logic (real-map-3d-engine.svelte.ts) on a fake page and a fake WebGL renderer:
 * the real three.js and MapControls drive a camera, nothing is drawn. Grown from the 3D bug hunt
 * (2026-12-18): the user's tilt across a remount and after damping, the render resolution
 * following the screen, the zone index's lifetime, picking, teardown, and the open sea past the
 * world edge.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";

vi.mock("svelte", () => ({ mount: () => ({}), unmount: () => {} }));
vi.mock("./IslandNode.svelte", () => ({ default: {} }));
vi.mock("./real-map-engine.svelte", () => ({ MARKER_SCALE: 1 }));
vi.mock("three", async (orig) => {
	const real = (await orig()) as Record<string, unknown>;
	class FakeRenderer {
		domElement = new FakeEl();
		capabilities = { getMaxAnisotropy: () => 1, maxTextureSize: 16384 };
		renderLists = { dispose() {} };
		info = { memory: {} };
		pr = 1;
		renders = 0;
		uploads: THREE.Texture[] = [];
		lastScene: unknown = null;
		setPixelRatio(p: number) {
			this.pr = p;
		}
		getPixelRatio() {
			return this.pr;
		}
		setSize() {}
		clearDepth() {}
		initTexture(tex: THREE.Texture) {
			this.uploads.push(tex);
			tex.onUpdate?.(tex);
		}
		render(scene: unknown) {
			this.renders++;
			this.lastScene = scene;
		}
		dispose() {}
		forceContextLoss() {}
	}
	return { ...real, WebGLRenderer: FakeRenderer };
});

import { createMap3D, isPlainSea, seaFrameGeometry } from "./real-map-3d-engine.svelte";
import type { MapMarker, SavedView } from "$lib/models/world-map";

class FakeDoc extends EventTarget {}
const doc = new FakeDoc();
/** What a fake 2D context reads back, for the sea tile check (null: no 2D context). */
let canvasPixels: Uint8ClampedArray | null = null;
/** The tile read (anything larger than 1 x 1) throws, as a tainted canvas would. */
let canvasThrows = false;
class FakeEl extends EventTarget {
	style: Record<string, string> = {};
	dataset: Record<string, string> = {};
	children: unknown[] = [];
	clientWidth = 800;
	clientHeight = 600;
	width = 0;
	height = 0;
	ownerDocument = doc;
	className = "";
	setAttribute() {}
	append(...c: unknown[]) {
		this.children.push(...c);
	}
	appendChild(c: unknown) {
		this.children.push(c);
		return c;
	}
	replaceChildren() {
		this.children = [];
	}
	remove() {}
	getContext() {
		const px = canvasPixels;
		if (!px) return null;
		return {
			fillRect() {},
			drawImage() {},
			getImageData: (_x: number, _y: number, w: number) => {
				if (canvasThrows && w > 1) throw new Error("tainted");
				return { data: px };
			},
		};
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
	}
	setPointerCapture() {}
	releasePointerCapture() {}
	getRootNode() {
		return doc;
	}
}

class FakeMql extends EventTarget {
	matches = false;
	constructor(public media: string) {
		super();
	}
}
const mqls: FakeMql[] = [];
const win = {
	devicePixelRatio: 1,
	matchMedia: (q: string) => {
		const m = new FakeMql(q);
		mqls.push(m);
		return m;
	},
};

const roCbs: (() => void)[] = [];
let rafQ = new Map<number, (t: number) => void>();
let rafId = 0;
let now = 0;
beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.document = Object.assign(doc, {
		createElement: () => new FakeEl(),
		createElementNS: () => new FakeEl(),
		body: new FakeEl(),
	});
	g.window = win;
	g.getComputedStyle = () => ({ getPropertyValue: () => "" });
	g.requestAnimationFrame = (cb: (t: number) => void) => {
		rafQ.set(++rafId, cb);
		return rafId;
	};
	g.cancelAnimationFrame = (id: number) => rafQ.delete(id);
	g.ResizeObserver = class {
		constructor(cb: () => void) {
			roCbs.push(cb);
		}
		observe() {}
		disconnect() {}
	};
	g.$state = (x: unknown) => x;
	vi.spyOn(performance, "now").mockImplementation(() => now);
});

let fetchImpl: (url: string) => Promise<unknown> = () => Promise.reject(new Error("no tiles here"));
beforeAll(() => {
	(globalThis as Record<string, unknown>).fetch = (url: string) => fetchImpl(url);
});
afterEach(() => {
	fetchImpl = () => Promise.reject(new Error("no tiles here"));
	canvasPixels = null;
	canvasThrows = false;
	win.devicePixelRatio = 1;
	vi.restoreAllMocks();
	vi.spyOn(performance, "now").mockImplementation(() => now);
});

function frames(n: number, intervalMs = 16.7) {
	for (let i = 0; i < n; i++) {
		now += intervalMs;
		const q = [...rafQ.values()];
		rafQ = new Map();
		for (const cb of q) cb(now);
	}
}

/** Lets the engine's fetch and decode promises run. */
const settle = async () => {
	for (let k = 0; k < 10; k++) await Promise.resolve();
};

/** A 2 x 2 tile world (2048 map px), flat at sea level. */
function makeEngine(o: { onMapHover?: (pt: unknown) => void; detail?: boolean } = {}) {
	const W = 513;
	const terrain = {
		width: W,
		height: W,
		data: new Uint16Array(W * W).fill(1000),
		info: {
			file: "x",
			width: W,
			height: W,
			originPx: [0, 0] as [number, number],
			pxPerSample: 4,
			phasePx: [0, 0] as [number, number],
			hMin: 0,
			hMax: 65535,
			seaLevel: 1000,
			fill: [0, 1] as [number, number],
			bytes: W * W * 2,
			sha256: "",
		},
	};
	const manifest = {
		revision: "r",
		attribution: [],
		sources: [
			{
				transform: { worldPerSector: 12800, pxPerSector: 42.5, imageWidth: 2048, imageHeight: 2048 },
				levels: [
					...(o.detail ? [{ id: "0", mapPxPerTile: 512, imagePx: 1542, cols: 4, rows: 4 }] : []),
					{ id: "1", mapPxPerTile: 1024, imagePx: 771, cols: 2, rows: 2 },
					{ id: "2", mapPxPerTile: 2048, imagePx: 386, cols: 1, rows: 1 },
				],
			},
		],
	};
	const el = new FakeEl();
	const e = createMap3D(el as unknown as HTMLElement, {
		manifest: manifest as never,
		prepared: { terrain, holes: 0, holeSamples: 0, lowered: 0, maxSample: 1000 },
		tileUrl: (lv, x, y) => `tile:${lv}/${x}_${y}`,
		onSelect: () => {},
		onPaneClick: () => {},
		onLost: () => {},
		background: "#fff",
		onMapHover: o.onMapHover ?? (() => {}),
	});
	frames(2);
	return { e, el };
}

function ev(type: string, p: Record<string, unknown>) {
	return Object.assign(new Event(type), {
		pointerId: 1,
		pointerType: "mouse",
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		...p,
	});
}

/** A right-button tilt drag of `dy` px in `steps` moves, one move per frame, then the release. */
function tiltDrag(el: FakeEl, dy: number, steps: number) {
	el.dispatchEvent(ev("pointerdown", { button: 2, clientX: 400, clientY: 300 }));
	for (let k = 1; k <= steps; k++) {
		const y = 300 + (dy * k) / steps;
		el.dispatchEvent(ev("pointermove", { button: -1, clientX: 400, clientY: y }));
		doc.dispatchEvent(ev("pointermove", { button: -1, clientX: 400, clientY: y }));
		frames(1);
	}
	el.dispatchEvent(ev("pointerup", { button: 2, clientX: 400, clientY: 300 + dy }));
	doc.dispatchEvent(ev("pointerup", { button: 2, clientX: 400, clientY: 300 + dy }));
}

type View3D = Extract<SavedView, { kind: "3d" }>;
const view3d = (e: { getView(): SavedView }) => e.getView() as View3D;
const deg = (r: number) => +((r * 180) / Math.PI).toFixed(2);
const COMPACT: [number, number, number, number] = [900, 900, 1100, 1100];

/** Answers only the sea tile (the terrain's own tiles fail); counts that bitmap's closes. */
function serveSeaTile(hold = false) {
	const st = { urls: [] as string[], closed: 0, release: () => {} };
	fetchImpl = (url) => {
		st.urls.push(url);
		if (url !== "tile:1/0_0") return Promise.reject(new Error("not the sea tile"));
		const res = { ok: true, blob: async () => ({}) };
		if (!hold) return Promise.resolve(res);
		return new Promise((r) => (st.release = () => r(res)));
	};
	(globalThis as Record<string, unknown>).createImageBitmap = async () => ({ width: 32, height: 32, close: () => st.closed++ });
	return st;
}

/** The sea frame and the terrain meshes of the last frame drawn. */
function sceneParts(e: ReturnType<typeof createMap3D>) {
	const scene = (e.renderer as unknown as { lastScene: THREE.Scene }).lastScene;
	const sea = scene.children.find((c) => c instanceof THREE.Mesh && (c.material as THREE.Material).name === "real-map-sea") as THREE.Mesh;
	return { scene, sea };
}

describe("3D engine: barter markers", () => {
	it("stacks visited markers above overlapping pin hit targets even when a pin is open or hovered", () => {
		const { e, el } = makeEngine();
		const pin: MapMarker = {
			id: "pin", name: "Island", tier: 3, region: "inner",
			x: e.controls.target.x, y: e.controls.target.z,
			count: 0, isLast: false, isOpen: true, isCustom: false,
		};
		const visited = { ...pin, id: "visited", count: 1, isOpen: false };
		e.setMarkers([pin, visited]);
		frames(1);
		const layer = (el.children as FakeEl[]).find((child) => child.className === "m3d-markers")!;
		const [pinHolder, visitedHolder] = layer.children as FakeEl[];
		const z = (holder: FakeEl) => Number(holder.style.zIndex);
		const openOrder = z(pinHolder);
		expect(pinHolder.style.transform).toBe(visitedHolder.style.transform);
		expect(z(visitedHolder)).toBeGreaterThan(openOrder);

		pinHolder.dispatchEvent(new Event("pointerenter"));
		frames(1);
		expect(z(pinHolder)).toBeGreaterThan(openOrder);
		expect(z(visitedHolder)).toBeGreaterThan(z(pinHolder));

		e.setMarkers([{ ...pin, count: 1 }, visited]);
		frames(1);
		expect(z(pinHolder)).toBeGreaterThan(z(visitedHolder));
		e.setMarkers([pin, visited]);
		frames(1);
		expect(z(visitedHolder)).toBeGreaterThan(z(pinHolder));
		expect(z(pinHolder)).toBeGreaterThan(openOrder);

		pinHolder.dispatchEvent(new Event("pointerleave"));
		frames(1);
		expect(z(pinHolder)).toBe(openOrder);
		e.destroy();
	});

	it("keeps the pin tip at the DOM marker and drops the mesh when the stop is visited", () => {
		const { e, el } = makeEngine();
		const marker: MapMarker = {
			id: "pin", name: "Island", tier: 3, region: "inner",
			x: e.controls.target.x, y: e.controls.target.z,
			count: 0, isLast: false, isOpen: false, isCustom: false,
		};
		e.setMarkers([marker]);
		frames(1);
		const pinScene = sceneParts(e).scene;
		const body = pinScene.children.find((child) => child instanceof THREE.InstancedMesh)!;
		expect(body.count).toBe(1);
		const layer = (el.children as FakeEl[]).find((child) => child.className === "m3d-markers")!;
		const holder = layer.children[0] as FakeEl;
		const [x, y] = holder.style.transform.match(/-?\d+\.\d+/g)!.map(Number);
		const matrix = new THREE.Matrix4();
		body.getMatrixAt(0, matrix);
		expect(matrix.elements[12]).toBeCloseTo(x, 1);
		expect(-matrix.elements[13]).toBeCloseTo(y, 1);
		e.setMarkers([{ ...marker, count: 1, isLast: true }]);
		frames(1);
		expect(sceneParts(e).sea).toBeDefined();
		expect(layer.children[0]).toBe(holder);
		e.destroy();
		expect(pinScene.children).toHaveLength(0);
	});
});

describe("3D engine: the user's tilt", () => {
	it("survives a remount: a saved view carries it, a compact fit after it keeps it", () => {
		const a = makeEngine();
		tiltDrag(a.el, 200, 10); // drag down = flatter
		frames(120);
		a.e.fitRect(COMPACT, { padPx: 40, maxPxPerMapPx: 0.5 });
		frames(60);
		const keptOnSameEngine = view3d(a.e).polar;
		const saved = a.e.getView();
		expect((saved as View3D).userTilt).toBeDefined();
		a.e.destroy();

		const b = makeEngine();
		b.e.setView(saved);
		frames(2);
		b.e.fitRect(COMPACT, { padPx: 40, maxPxPerMapPx: 0.5 });
		frames(60);
		expect(deg(view3d(b.e).polar)).toBeCloseTo(deg(keptOnSameEngine), 1);
		expect(deg(keptOnSameEngine)).toBeLessThan(39); // the drag did flatten it
		b.e.destroy();
	});

	it("is restored as saved, not taken from the restored camera's angle", () => {
		const a = makeEngine();
		const v = { ...view3d(a.e), polar: 0.05, userTilt: 0.5 };
		a.e.setView(v);
		frames(2);
		expect(view3d(a.e).userTilt).toBeCloseTo(0.5, 6);
		a.e.fitRect(COMPACT, { padPx: 40, maxPxPerMapPx: 0.5, animate: false });
		frames(2);
		expect(view3d(a.e).polar).toBeCloseTo(0.5, 3);
		a.e.destroy();
	});

	it("an older saved view without it leaves the opening tilt", () => {
		const a = makeEngine();
		const old: View3D = { ...view3d(a.e), polar: 0.05 };
		delete old.userTilt;
		a.e.setView(old);
		frames(2);
		a.e.fitRect(COMPACT, { padPx: 40, maxPxPerMapPx: 0.5, animate: false });
		frames(2);
		expect(deg(view3d(a.e).polar)).toBeCloseTo(40, 1);
		a.e.destroy();
	});

	it("is read once damping settles, not at the release of a flick", () => {
		const a = makeEngine();
		tiltDrag(a.el, 30, 3); // a quick flick flatter
		const atRelease = view3d(a.e).polar;
		frames(120);
		const settled = view3d(a.e).polar;
		expect(Math.abs(settled - atRelease)).toBeGreaterThan(1e-3); // damping did move it on
		a.e.fitRect(COMPACT, { padPx: 40, maxPxPerMapPx: 0.5 });
		frames(60);
		expect(deg(view3d(a.e).polar)).toBeCloseTo(deg(settled), 1);
		a.e.destroy();
	});

	it("a view saved while damping still moves carries the tilt reached so far", () => {
		const a = makeEngine();
		tiltDrag(a.el, 30, 3);
		frames(1);
		const v = view3d(a.e);
		expect(v.userTilt).toBeCloseTo(v.polar, 6);
		a.e.destroy();
	});
});

describe("3D engine: render resolution", () => {
	it("follows devicePixelRatio on a resize", () => {
		roCbs.length = 0;
		const a = makeEngine();
		win.devicePixelRatio = 1.25;
		a.el.clientWidth = 640; // a zoom shrinks the CSS box, so the observer fires
		for (const cb of roCbs) cb();
		expect(a.e.renderer.getPixelRatio()).toBe(1.25);
		a.e.destroy();
	});

	it("follows a resolution change with no resize (another monitor), zone lines included", () => {
		mqls.length = 0;
		const a = makeEngine();
		expect(a.e.setIndexOverlay({ width: 64, height: 64, pxPerTexel: 32, data: new Uint8Array(64 * 64) })).toBe(true);
		const q = mqls.find((m) => m.media === "(resolution: 1dppx)");
		expect(q).toBeDefined();
		win.devicePixelRatio = 1.5;
		q!.dispatchEvent(new Event("change"));
		expect(a.e.renderer.getPixelRatio()).toBe(1.5);
		const lw = a.e.tiles[0].mat.uniforms.uLineWidth.value as THREE.Vector2;
		expect([lw.x, lw.y]).toEqual([1.5, 2.25]);
		// The next query watches the new ratio; the old one is let go.
		const next = mqls.find((m) => m.media === "(resolution: 1.5dppx)");
		expect(next).toBeDefined();
		win.devicePixelRatio = 2;
		q!.dispatchEvent(new Event("change"));
		expect(a.e.renderer.getPixelRatio()).toBe(1.5);
		next!.dispatchEvent(new Event("change"));
		expect(a.e.renderer.getPixelRatio()).toBe(2);
		expect(a.e.stats().pixelRatio).toBe(2);
		// After destroy nothing listens.
		const count = mqls.length;
		const last = mqls[mqls.length - 1];
		a.e.destroy();
		win.devicePixelRatio = 1;
		last.dispatchEvent(new Event("change"));
		expect(mqls.length).toBe(count);
	});
});

describe("3D engine: zone index, picking, teardown", () => {
	it("frees the index and its table on replace and on destroy; calls after destroy do nothing", () => {
		const a = makeEngine();
		const ix = { width: 512, height: 512, pxPerTexel: 4, data: new Uint8Array(512 * 512) };
		expect(a.e.setIndexOverlay(ix)).toBe(true);
		const u = a.e.tiles[0].mat.uniforms;
		let disposed = 0;
		(u.uIndex.value as THREE.Texture).addEventListener("dispose", () => disposed++);
		(u.uLut.value as THREE.Texture).addEventListener("dispose", () => disposed++);
		expect(a.e.setIndexOverlay(ix)).toBe(true);
		expect(disposed).toBe(2);
		const u2 = a.e.tiles[0].mat.uniforms;
		(u2.uIndex.value as THREE.Texture).addEventListener("dispose", () => disposed++);
		a.e.setIndexColors(new Uint8Array(2048), null);
		expect(u2.uTopZone.value).toBe(-1);
		a.e.destroy();
		expect(disposed).toBe(3);
		expect(a.e.setIndexOverlay(ix)).toBe(false);
		a.e.setIndexColors(new Uint8Array(2048), 3);
		expect(a.e.pickMapPx(10, 10)).toBeNull();
	});

	it("picks the ground at the top edge of the view at the steepest tilt", () => {
		const a = makeEngine();
		tiltDrag(a.el, -400, 10); // drag up = steeper, to the 65 degree cap
		frames(120);
		expect(deg(view3d(a.e).polar)).toBeCloseTo(65, 0);
		expect(a.e.pickMapPx(400, 0)).not.toBeNull();
		a.e.destroy();
	});

	it("schedules nothing after destroy and reports no pending hover", async () => {
		const hovers: unknown[] = [];
		const a = makeEngine({ onMapHover: (pt) => hovers.push(pt) });
		const before = hovers.length;
		a.el.dispatchEvent(ev("pointermove", { button: -1, clientX: 100, clientY: 100 }));
		a.e.destroy();
		frames(3);
		expect(rafQ.size).toBe(0);
		expect(hovers.length).toBe(before);
		const b = makeEngine();
		b.e.destroy();
		await b.e.firstFrame; // settled by destroy
	});
});

describe("3D engine: the sea past the world edge", () => {
	/** Whether triangle (a, b, c) of the xz plane holds point p (inclusive). */
	function inTri(p: [number, number], a: [number, number], b: [number, number], c: [number, number]) {
		const s = (u: [number, number], v: [number, number], w: [number, number]) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
		const d1 = s(p, a, b);
		const d2 = s(p, b, c);
		const d3 = s(p, c, a);
		return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
	}
	function cover(g: THREE.BufferGeometry, p: [number, number]) {
		const pos = g.getAttribute("position");
		const idx = g.getIndex()!;
		const v = (k: number): [number, number] => [pos.getX(idx.getX(k)), pos.getZ(idx.getX(k))];
		let n = 0;
		for (let k = 0; k < idx.count; k += 3) if (inTri(p, v(k), v(k + 1), v(k + 2))) n++;
		return n;
	}

	it("the frame lies at sea level around the world, 2 px under its edge, and never over its inside", () => {
		const W = 12288;
		const H = 11264;
		const g = seaFrameGeometry(W, H);
		const pos = g.getAttribute("position");
		for (let k = 0; k < pos.count; k++) expect(pos.getY(k)).toBe(0);
		expect(g.getIndex()!.count).toBe(8 * 3 * 2); // 8 cells, 2 triangles each
		// Inside, past the 2 px overlap: nothing.
		for (const p of [[3, 3], [W / 2, H / 2], [W - 3, H - 3], [3, H - 3], [W - 3, 3], [W / 2, 3]] as [number, number][])
			expect(cover(g, p)).toBe(0);
		// Outside, and in the overlap: covered (a point on a shared diagonal counts twice).
		for (const p of [[-1, -1], [-500000, H / 2], [W + 900000, H + 900000], [W / 2, -1], [1, H / 2], [W - 1, 1]] as [number, number][])
			expect(cover(g, p)).toBeGreaterThan(0);
		// Face up, as the terrain: the first triangle winds the same way as theirs.
		const idx = g.getIndex()!;
		const a = [pos.getX(idx.getX(0)), pos.getZ(idx.getX(0))];
		const b = [pos.getX(idx.getX(1)), pos.getZ(idx.getX(1))];
		const c = [pos.getX(idx.getX(2)), pos.getZ(idx.getX(2))];
		const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
		// Terrain: a, a + n (south), a + 1 (east) => (0,0), (0,1), (1,0): cross = -1.
		expect(Math.sign(cross)).toBe(-1);
	});

	it("is drawn before the terrain, writing and testing no depth, and the terrain materials are as before", () => {
		const a = makeEngine();
		const { sea } = sceneParts(a.e);
		expect(sea).toBeDefined();
		const mat = sea.material as THREE.ShaderMaterial;
		expect(mat.depthWrite).toBe(false);
		expect(mat.depthTest).toBe(false);
		expect(sea.renderOrder).toBeLessThan(a.e.tiles[0].mesh.renderOrder);
		expect(sea.frustumCulled).toBe(false);
		// The flat colour until the tile arrives (fetch fails here).
		expect(mat.uniforms.uHasSeaMap.value).toBe(0);
		const s = mat.uniforms.uSea.value as THREE.Vector3;
		expect([s.x * 255, s.y * 255, s.z * 255].map(Math.round)).toEqual([28, 54, 55]);
		expect(a.e.stats().seaMap).toBe(false);
		// The terrain keeps its own material, depth and order.
		for (const t of a.e.tiles) {
			expect(t.mat.depthWrite).toBe(true);
			expect(t.mat.depthTest).toBe(true);
			expect(t.mesh.renderOrder).toBe(0);
		}
		a.e.destroy();
	});

	it("repeats the corner z1 tile when it is plain sea, and frees it on destroy", async () => {
		const st = serveSeaTile();
		canvasPixels = seaPixels(32, 32);
		const a = makeEngine();
		await settle();
		expect(st.urls).toContain("tile:1/0_0");
		expect(a.e.stats().seaMap).toBe(true);
		const mat = sceneParts(a.e).sea.material as THREE.ShaderMaterial;
		const tex = mat.uniforms.uSeaMap.value as THREE.Texture;
		expect(mat.uniforms.uHasSeaMap.value).toBe(1);
		expect(tex.wrapS).toBe(THREE.RepeatWrapping);
		expect(tex.colorSpace).toBe(THREE.NoColorSpace);
		expect(mat.uniforms.uTile.value).toBe(1024);
		const freed: string[] = [];
		tex.addEventListener("dispose", () => freed.push("tex"));
		mat.addEventListener("dispose", () => freed.push("mat"));
		sceneParts(a.e).sea.geometry.addEventListener("dispose", () => freed.push("geo"));
		a.e.destroy();
		expect(freed.sort()).toEqual(["geo", "mat", "tex"]);
		expect(st.closed).toBe(1);
	});

	it("keeps the flat colour when the corner tile is not plain sea, or cannot be read", async () => {
		const st = serveSeaTile();
		const land = seaPixels(32, 32);
		for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) land.set([180, 160, 120, 255], (y * 32 + x) * 4);
		canvasPixels = land;
		const a = makeEngine();
		await settle();
		expect(a.e.stats().seaMap).toBe(false);
		expect(st.closed).toBe(1);
		a.e.destroy();
		canvasPixels = null; // no 2D context: not checked, not used
		const b = makeEngine();
		await settle();
		expect(b.e.stats().seaMap).toBe(false);
		expect(st.closed).toBe(2);
		b.e.destroy();
		canvasPixels = seaPixels(32, 32);
		canvasThrows = true; // the read throws: the bitmap is still closed
		const c = makeEngine();
		await settle();
		expect(c.e.stats().seaMap).toBe(false);
		expect(st.closed).toBe(3);
		c.e.destroy();
	});

	it("a tile that arrives after destroy is closed, not uploaded", async () => {
		const st = serveSeaTile(true);
		canvasPixels = seaPixels(32, 32);
		const a = makeEngine();
		a.e.destroy();
		st.release();
		await settle();
		expect(st.closed).toBe(1);
		expect(a.e.stats().seaMap).toBe(false);
	});

	it("is freed when the engine fails to start", () => {
		const freed: string[] = [];
		const geo = vi.spyOn(THREE.BufferGeometry.prototype, "dispose");
		const mat = vi.spyOn(THREE.Material.prototype, "dispose");
		const RO = (globalThis as Record<string, unknown>).ResizeObserver;
		(globalThis as Record<string, unknown>).ResizeObserver = class {
			constructor() {
				throw new Error("no observer");
			}
		};
		try {
			expect(() => makeEngine()).toThrow("no observer");
		} finally {
			(globalThis as Record<string, unknown>).ResizeObserver = RO;
		}
		for (const m of mat.mock.contexts) if ((m as THREE.Material).name === "real-map-sea") freed.push("mat");
		// The frame is the only geometry with 16 vertices.
		for (const g of geo.mock.contexts) if ((g as THREE.BufferGeometry).getAttribute("position")?.count === 16) freed.push("geo");
		expect(freed.sort()).toEqual(["geo", "mat"]);
	});
});

describe("3D engine: wheel zoom", () => {
	it.each([
		{ direction: "in", deltaY: -120, sign: -1 },
		{ direction: "out", deltaY: 120, sign: 1 },
	])("redraws after an isolated wheel zoom $direction", ({ deltaY, sign }) => {
		const { e, el } = makeEngine();
		try {
			frames(20);
			const before = e.stats().frames;
			frames(2);
			expect(e.stats().frames).toBe(before);
			const distance = view3d(e).distance;
			el.dispatchEvent(ev("wheel", { deltaY, deltaMode: 0, clientX: 400, clientY: 300 }));
			expect(Math.sign(view3d(e).distance - distance)).toBe(sign);
			expect(e.stats().frames).toBe(before);
			frames(1);
			expect(e.stats().frames).toBe(before + 1);
			frames(2);
			expect(e.stats().frames).toBe(before + 1);
		} finally {
			e.destroy();
		}
	});
});

describe("3D engine: camera jump timing", () => {
	it("measures consecutive animation frames and retains the result through idle time", () => {
		const { e } = makeEngine();
		frames(20);
		e.run({ seq: 1, kind: "island", id: "island", x: 1600, y: 1600, shiftPx: 0 }, () => undefined);
		frames(1, 25);
		expect(e.stats().jumpFrameSamples).toBe(0);
		frames(1, 5);
		frames(1, 22);
		expect(e.stats()).toMatchObject({
			jumpFrameSamples: 2,
			jumpWorstFrameMs: 22,
			jumpFramesOver144HzBudget: 1,
		});
		frames(100, 5);
		const completed = e.stats();
		expect(completed.jumpFrameSamples).toBe(82);
		frames(30, 50);
		expect(e.stats()).toMatchObject({
			jumpFrameSamples: completed.jumpFrameSamples,
			jumpWorstFrameMs: 22,
			jumpFramesOver144HzBudget: 1,
		});
		e.destroy();
	});

	it("resets measurements when a new animation replaces an active one", () => {
		const { e } = makeEngine();
		e.fitRect(COMPACT);
		frames(2, 20);
		expect(e.stats().jumpFramesOver144HzBudget).toBe(1);
		e.fitRect(COMPACT);
		frames(1, 30);
		expect(e.stats()).toMatchObject({
			jumpFrameSamples: 0,
			jumpWorstFrameMs: 0,
			jumpFramesOver144HzBudget: 0,
		});
		frames(1, 4);
		expect(e.stats()).toMatchObject({
			jumpFrameSamples: 1,
			jumpWorstFrameMs: 4,
			jumpFramesOver144HzBudget: 0,
		});
		e.destroy();
	});
});

describe("3D engine: detailed tile uploads", () => {
	function detailView() {
		const closed = vi.fn();
		fetchImpl = async (url) => {
			if (!url.startsWith("tile:0/")) throw new Error("No other tiles");
			return { ok: true, blob: async () => ({ url }) };
		};
		(globalThis as Record<string, unknown>).createImageBitmap = async () => ({ close: closed });
		const { e } = makeEngine({ detail: true });
		e.setView({ kind: "3d", target: [512, 0, 512], distance: 500, polar: 0.1, azimuth: 0 });
		frames(4);
		const uploads = (e.renderer as unknown as { uploads: THREE.Texture[] }).uploads;
		return { e, closed, uploads };
	}

	it("admits a decoded burst one texture per frame and leaves the settled view idle", async () => {
		const { e, closed, uploads } = detailView();
		await settle();
		expect(e.stats().loading).toBe(4);
		expect(uploads).toHaveLength(0);
		const refresh = vi.spyOn(e.tiles[0].mat.uniforms.uQHas.value, "set");
		for (let count = 1; count <= 4; count++) {
			frames(1);
			expect(uploads).toHaveLength(count);
			// setTileTexture resets the vector and writes four quadrant flags for this mesh.
			expect(refresh).toHaveBeenCalledTimes(count * 2);
		}
		expect(closed).toHaveBeenCalledTimes(4);
		const frameCount = e.stats().frames;
		frames(8);
		expect(e.stats().frames).toBe(frameCount);
		e.destroy();
		expect(closed).toHaveBeenCalledTimes(4);
	});

	it("closes queued tiles when a jump makes them unnecessary before upload", async () => {
		const { e, closed, uploads } = detailView();
		await settle();
		expect(e.stats().loading).toBe(4);
		e.setView({ kind: "3d", target: [1600, 0, 1600], distance: 16000, polar: 0.7, azimuth: 0 });
		frames(1);
		expect(closed).toHaveBeenCalledTimes(4);
		expect(uploads).toHaveLength(0);
		e.destroy();
	});

	it("closes queued tiles and cancels uploads when the map is destroyed", async () => {
		const { e, closed, uploads } = detailView();
		await settle();
		expect(e.stats().loading).toBe(4);
		e.destroy();
		frames(2);
		expect(closed).toHaveBeenCalledTimes(4);
		expect(uploads).toHaveLength(0);
	});
});

describe("isPlainSea", () => {
	it("takes the sea's grain and specks, refuses land and transparency", () => {
		expect(isPlainSea(seaPixels(64, 64), 64, 64)).toBe(true);
		const land = seaPixels(64, 64);
		for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) land.set([110, 106, 91, 255], (y * 64 + x) * 4);
		expect(isPlainSea(land, 64, 64)).toBe(false);
		const hole = seaPixels(64, 64);
		hole[(10 * 64 + 10) * 4 + 3] = 0;
		expect(isPlainSea(hole, 64, 64)).toBe(false);
		expect(isPlainSea(seaPixels(8, 8), 8, 8)).toBe(false); // smaller than one block
	});
});

/** Sea-coloured RGBA with a fine grain and a few white specks, seeded. */
function seaPixels(w: number, h: number): Uint8ClampedArray {
	const px = new Uint8ClampedArray(w * h * 4);
	let s = 12345;
	const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
	for (let k = 0; k < w * h; k++) {
		const speck = rnd() < 0.03;
		const n = (rnd() - 0.5) * 12;
		px.set(speck ? [200, 210, 205, 255] : [28 + n, 54 + n, 55 + n, 255], k * 4);
	}
	return px;
}
