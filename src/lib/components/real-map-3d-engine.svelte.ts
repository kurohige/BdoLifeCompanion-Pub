/**
 * The three.js side of RealMap3DView (docs/BARTER_REAL_MAP_DESIGN.md section 5, "3D"). Ported
 * from the 10b spike (`cc207d5`). RealMap3DView loads this module with a dynamic `import()` the
 * first time 3D is switched on, so three.js never enters the main chunk.
 *
 * Scene units are map pixels: x = map px x (east), z = map px y (south), y = height above the
 * sea in map px, already scaled by HEIGHT_SCALE (terrain-prep.ts). The sea and anything under it
 * is flat at 0.
 *
 * Terrain: one mesh per z1 tile. Far meshes are 33 x 33 vertices with a quarter of a z2 image
 * (or a sixteenth of a z3 image, the always-loaded fallback); near meshes are 129 x 129 with
 * their z1 image; the nearest few also get their four z0 images when the set has z0. Images out
 * of view are released. Past the tile grid a flat frame of open sea runs on to beyond the far
 * plane (`seaFrameGeometry`), under the terrain in draw order, so no view shows the parchment
 * ground around the world.
 *
 * The Fishing tab adds (docs/FISHING_ZONES_DESIGN.md section 3), all of it unused by Routes: a zone
 * index drawn in the terrain shader (`setIndexOverlay`, `setIndexColors`), small-zone rings in the
 * route's SVG layer (`setRings`), the map point under the pointer (`pickMapPx`, `onMapClick`,
 * `onMapHover`) and the camera moves the 2D engine also has (`fitRect`, `getView`, `setView`).
 */
import { mount, unmount } from "svelte";
import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import IslandNode from "./IslandNode.svelte";
import { MARKER_SCALE } from "./real-map-engine.svelte";
import { SEA_FRAG, SEA_VERT, TERRAIN_FRAG, TERRAIN_VERT, terrainShaders } from "./real-map-3d-shaders";
import { fitTilt } from "./real-map-3d-fit";
import { createMapPins, pinScale } from "./real-map-3d-pins";
import type { BarterTier } from "$lib/models/bartering";
import type { MapCommand, MapLevel, MapManifest, MapMarker, SavedView } from "$lib/models/world-map";
import { heightOfSample, sampleHeight } from "$lib/services/terrain";
import { sceneHeight, type PreparedTerrain } from "$lib/services/terrain-prep";

type Pt = { x: number; y: number };

export interface Map3DOptions {
	manifest: MapManifest;
	prepared: PreparedTerrain;
	tileUrl: (levelId: string, x: number, y: number) => string;
	onSelect: (id: string) => void;
	onPaneClick: () => void;
	/** The WebGL context was lost: the view cannot go on (RealMap3DView drops back to 2D). */
	onLost: () => void;
	/** Parchment ground under transparent or missing tiles, any CSS colour. */
	background: string;
	/** A click that did not drag, at the terrain point under it in map px (`onPaneClick` still fires). */
	onMapClick?: (pt: Pt) => void;
	/** The terrain point under the pointer in map px, at most once per frame; `null` when it leaves. */
	onMapHover?: (pt: Pt | null) => void;
	onViewSettled?: () => void;
}

/** A zone index as `readIndex` gives it: one zone number per texel, row 0 north. */
export interface IndexOverlay {
	width: number;
	height: number;
	/** Texel (i, j) covers map px [i * pxPerTexel, (i + 1) * pxPerTexel). */
	pxPerTexel: number;
	data: Uint8Array;
}

/** A small zone's ring: its label point, its box's larger side (map px), and whether it is the open zone. */
export interface MapRing {
	x: number;
	y: number;
	extent: number;
	open: boolean;
}

/** A highlighted zone smaller than this many CSS px on screen gets a ring (the 2D rule). */
const RING_BELOW_PX = 8;
const RING_RADIUS = 9;
/**
 * Zone outline and the light casing under it, half widths in CSS px: a 2 px line on a 3 px casing,
 * half a px of light each side. Thinner than 2D's 4 px casing (owner, checkpoint 4, 2026-12-18), so
 * a thin river seen from far keeps its teal instead of turning light.
 */
const OUTLINE_HALF_PX = 1;
const CASING_HALF_PX = 1.5;

const FOV = 45;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
const NEAR_N = 129; // vertices per edge, near meshes (every second sample)
const FAR_N = 33; // far meshes (every eighth sample)
const MAX_TILT = (65 * Math.PI) / 180;
/** The tilt 3D opens at, north up: a top-down start would look like the 2D map. */
const START_TILT = (40 * Math.PI) / 180;
/** A near mesh goes far again only past this many times the near distance (no flicker at the line). */
const LOD_MARGIN = 1.3;
/** Near meshes kept (geometry and z1 image) after they went far, newest first. */
const NEAR_CACHE = 8;
/** New near meshes built in one frame (each 129 x 129 costs a few ms on the CPU). */
const NEAR_BUILDS_PER_FRAME = 2;
/** A detailed tile is 1542 px square. Spread its upload and mipmaps over successive frames. */
const TILE_UPLOADS_PER_FRAME = 1;
/** Meshes draped with z0 at once (four 1542 px images each). */
const MAX_NEAREST = 4;
/** Same caps as the 2D map: an island jump or a region fit never closes past 0.5 CSS px per map px. */
const JUMP_PX_PER_MAP_PX = 0.5;
const FIT_PADDING = 24;
const REGION_PADDING = 60;

/*
 * The open sea past the world edge (owner, 2026-12-18; real-map-3d-shaders.ts). A flat frame at
 * sea level around the tile grid, drawn before the terrain with no depth, so the terrain covers it
 * wherever the terrain is: inside the world every pixel is the terrain's, as before, and the
 * parchment clear colour is left only where nothing at all is drawn.
 */
/** FishyStuff's open sea at z1 (0..255, sRGB as stored): the frame until its tile arrives, or when that tile is not sea. */
const SEA_RGB: [number, number, number] = [28.3, 54.4, 54.6];
/** The z1 tile the frame repeats: the grid's north-west corner, open sea in every build so far. */
const SEA_TILE: [number, number] = [0, 0];
/** How far past the edge the frame reaches (map px): beyond the far plane of any view (at most 644,000). */
const SEA_REACH = 1_000_000;
/** The frame runs this far in under the edge tiles (map px, flat sea there), so the seam never opens. */
const SEA_OVERLAP = 2;
/** The plain-sea check on that tile: every 16 px block's mean within 20 of the tile's mean, per channel. */
const SEA_BLOCK = 16;
const SEA_TOLERANCE = 20;

interface TileMesh {
	c: number;
	r: number;
	mesh: THREE.Mesh;
	mat: THREE.ShaderMaterial;
	far: THREE.BufferGeometry;
	near: THREE.BufferGeometry | null;
	lod: "near" | "far";
	nearest: boolean;
	/** World box of the far mesh (for culling and distance). */
	box: THREE.Box3;
}

interface TexEntry {
	tex: THREE.Texture | null;
	state: "loading" | "queued" | "ready" | "missing";
	controller?: AbortController;
}

interface MarkerEntry {
	m: MapMarker;
	holder: HTMLDivElement;
	comp: ReturnType<typeof mount>;
	data: Record<string, unknown>;
	base: number;
	order: number;
	hovered: boolean;
}

interface Pose {
	target: THREE.Vector3;
	distance: number;
	polar: number;
	azimuth: number;
}

/** Any CSS colour to sRGB 0..1, through a 1 px canvas (computed styles may be oklch or color-mix). */
function cssToRgb(css: string): [number, number, number] {
	const cv = document.createElement("canvas");
	cv.width = cv.height = 1;
	const ctx = cv.getContext("2d");
	if (!ctx) return [0.95, 0.94, 0.9];
	ctx.fillStyle = "#f3efe4";
	ctx.fillStyle = css;
	ctx.fillRect(0, 0, 1, 1);
	const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
	return [r / 255, g / 255, b / 255];
}

function levelById(levels: MapLevel[], id: string): MapLevel | undefined {
	return levels.find((l) => l.id === id);
}

/**
 * The sea frame's geometry: a 4 x 4 vertex grid at height 0 with the middle cell left out, its
 * inner edge `SEA_OVERLAP` map px inside the `w` x `h` world rectangle, its outer edge
 * `SEA_REACH` past it. Same winding as the terrain meshes (face up).
 */
export function seaFrameGeometry(w: number, h: number): THREE.BufferGeometry {
	const xs = [-SEA_REACH, SEA_OVERLAP, w - SEA_OVERLAP, w + SEA_REACH];
	const zs = [-SEA_REACH, SEA_OVERLAP, h - SEA_OVERLAP, h + SEA_REACH];
	const pos = new Float32Array(16 * 3);
	for (let i = 0; i < 4; i++)
		for (let j = 0; j < 4; j++) {
			pos[(i * 4 + j) * 3] = xs[j];
			pos[(i * 4 + j) * 3 + 2] = zs[i];
		}
	const idx: number[] = [];
	for (let i = 0; i < 3; i++)
		for (let j = 0; j < 3; j++) {
			if (i === 1 && j === 1) continue; // the world
			const a = i * 4 + j;
			idx.push(a, a + 4, a + 1, a + 1, a + 4, a + 5);
		}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	g.setIndex(idx);
	return g;
}

/**
 * Whether an RGBA image is plain open sea: opaque, and every `SEA_BLOCK` px block's mean within
 * `SEA_TOLERANCE` of the image's mean on each channel (land, a coast or a wreck breaks it; the
 * sea's fine grain and specks do not).
 */
export function isPlainSea(data: Uint8ClampedArray | Uint8Array, w: number, h: number): boolean {
	const bw = Math.floor(w / SEA_BLOCK);
	const bh = Math.floor(h / SEA_BLOCK);
	if (!bw || !bh || data.length < w * h * 4) return false;
	const blocks = new Float64Array(bw * bh * 3);
	const mean = [0, 0, 0];
	const n = bw * SEA_BLOCK * bh * SEA_BLOCK;
	for (let y = 0; y < bh * SEA_BLOCK; y++)
		for (let x = 0; x < bw * SEA_BLOCK; x++) {
			const k = (y * w + x) * 4;
			if (data[k + 3] !== 255) return false;
			const b = (Math.floor(y / SEA_BLOCK) * bw + Math.floor(x / SEA_BLOCK)) * 3;
			for (let c = 0; c < 3; c++) {
				blocks[b + c] += data[k + c];
				mean[c] += data[k + c] / n;
			}
		}
	const per = SEA_BLOCK * SEA_BLOCK;
	for (let b = 0; b < bw * bh; b++)
		for (let c = 0; c < 3; c++) if (Math.abs(blocks[b * 3 + c] / per - mean[c]) > SEA_TOLERANCE) return false;
	return true;
}

/** Reads a bitmap's pixels through a canvas; `null` when there is no 2D context. */
function bitmapPixels(bmp: ImageBitmap): Uint8ClampedArray | null {
	const cv = document.createElement("canvas");
	cv.width = bmp.width;
	cv.height = bmp.height;
	const ctx = cv.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
	if (!ctx) return null;
	ctx.drawImage(bmp, 0, 0);
	return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
}

/**
 * Builds the 3D map in `el`. Throws when WebGL2 is missing (three's renderer needs it) or the
 * manifest lacks the z1 or z2 level: the caller drops back to 2D.
 */
export function createMap3D(el: HTMLElement, opts: Map3DOptions) {
	const source = opts.manifest.sources[0];
	const tf = source.transform;
	const unitsPerPx = tf.worldPerSector / tf.pxPerSector;
	const lv1 = levelById(source.levels, "1");
	const lv2 = levelById(source.levels, "2");
	if (!lv1 || !lv2) throw new Error("the tile set has no z1 or z2 level");
	const T1 = lv1.mapPxPerTile;
	// Optional: z0 for the nearest meshes, z3 as the image of last resort.
	const lv0 = source.levels.find((l) => l.mapPxPerTile * 2 === T1);
	const lv3 = source.levels.find((l) => l.mapPxPerTile === lv2.mapPxPerTile * 2);
	const coarse = [lv2, ...(lv3 ? [lv3] : [])];

	const ac = new AbortController();
	const on = <K extends keyof HTMLElementEventMap>(
		target: HTMLElement,
		type: K,
		fn: (ev: HTMLElementEventMap[K]) => void,
		o: AddEventListenerOptions = {},
	) => target.addEventListener(type, fn, { ...o, signal: ac.signal });

	// ---- heights: the worker flattened lakes and ramped the gap; apply the sea clamp and 2x.
	const { prepared } = opts;
	const { terrain } = prepared;
	const sea = terrain.info.seaLevel;
	const hAt = (x: number, y: number) => sceneHeight(sampleHeight(terrain, x, y), sea, unitsPerPx);
	/** Above every height, where the picking ray can start. */
	const topH = sceneHeight(heightOfSample(terrain.info, prepared.maxSample), sea, unitsPerPx) + 1;

	const [bgR, bgG, bgB] = cssToRgb(opts.background);
	// Everything from the renderer on is wrapped: a throw there tears down what was made so far.
	let rendererRef: THREE.WebGLRenderer | null = null;
	let pinsRef: ReturnType<typeof createMapPins> | null = null;
	let controlsRef: MapControls | null = null;
	let seaRef: { geo: THREE.BufferGeometry; mat: THREE.ShaderMaterial } | null = null;
	let destroyed = false;
	try {
	// ---- renderer (three >= r163 is WebGL2 only: the constructor throws without it)
	const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
	rendererRef = renderer;
	const canvas = renderer.domElement;
	const w0 = Math.max(1, el.clientWidth);
	const h0 = Math.max(1, el.clientHeight);
	let viewportWidth = w0;
	let viewportHeight = h0;
	renderer.setPixelRatio(window.devicePixelRatio || 1);
	renderer.setSize(w0, h0);
	canvas.className = "m3d-canvas";
	el.appendChild(canvas);
	canvas.addEventListener("webglcontextlost", () => opts.onLost(), { signal: ac.signal });
	const maxAniso = renderer.capabilities.getMaxAnisotropy();

	const svgNS = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(svgNS, "svg");
	svg.setAttribute("class", "m3d-route");
	svg.setAttribute("aria-hidden", "true");
	const casing = document.createElementNS(svgNS, "path");
	casing.setAttribute("class", "m3d-route-casing");
	const line = document.createElementNS(svgNS, "path");
	line.setAttribute("class", "m3d-route-line");
	const planCasing = document.createElementNS(svgNS, "path");
	planCasing.setAttribute("class", "bdo-plan-casing");
	const planLine = document.createElementNS(svgNS, "path");
	planLine.setAttribute("class", "bdo-plan-line");
	svg.append(casing, line, planCasing, planLine);
	el.appendChild(svg);
	const layer = document.createElement("div");
	layer.className = "m3d-markers";
	el.appendChild(layer);

	const scene = new THREE.Scene();
	scene.background = new THREE.Color().setRGB(bgR, bgG, bgB, THREE.SRGBColorSpace);
	const camera = new THREE.PerspectiveCamera(FOV, w0 / h0, 10, 100000);

	// Controls on the container, so the wheel still zooms over a marker.
	const controls = new MapControls(camera, el);
	controlsRef = controls;
	controls.enableDamping = true;
	controls.dampingFactor = 0.15;
	controls.zoomToCursor = true;
	controls.minPolarAngle = 0;
	controls.maxPolarAngle = MAX_TILT;
	controls.minDistance = 200;
	controls.maxDistance = 40000;
	controls.screenSpacePanning = false;

	// ---- geometry
	const shared = new Map<number, { uv: THREE.BufferAttribute; index: THREE.BufferAttribute }>();
	function sharedFor(n: number) {
		let s = shared.get(n);
		if (s) return s;
		const uv = new Float32Array(n * n * 2);
		for (let i = 0; i < n; i++)
			for (let j = 0; j < n; j++) {
				uv[(i * n + j) * 2] = j / (n - 1);
				uv[(i * n + j) * 2 + 1] = 1 - i / (n - 1);
			}
		const idx = new Uint16Array((n - 1) * (n - 1) * 6);
		let k = 0;
		for (let i = 0; i < n - 1; i++)
			for (let j = 0; j < n - 1; j++) {
				const a = i * n + j;
				idx[k++] = a;
				idx[k++] = a + n;
				idx[k++] = a + 1;
				idx[k++] = a + 1;
				idx[k++] = a + n;
				idx[k++] = a + n + 1;
			}
		s = { uv: new THREE.BufferAttribute(uv, 2), index: new THREE.BufferAttribute(idx, 1) };
		shared.set(n, s);
		return s;
	}

	const counters = { nearBuilt: 0, texLoaded: 0, texFailed: 0, texDisposed: 0 };

	function buildGeometry(c: number, r: number, n: number) {
		const step = T1 / (n - 1);
		const pos = new Float32Array(n * n * 3);
		const grad = new Float32Array(n * n * 2);
		const d = terrain.info.pxPerSample; // gradient over one sample each way
		let localMax = 0;
		for (let i = 0; i < n; i++) {
			const y = r * T1 + i * step;
			for (let j = 0; j < n; j++) {
				const x = c * T1 + j * step;
				const h = hAt(x, y);
				const o = i * n + j;
				pos[o * 3] = j * step;
				pos[o * 3 + 1] = h;
				pos[o * 3 + 2] = i * step;
				if (h > 0) {
					grad[o * 2] = (hAt(x + d, y) - hAt(x - d, y)) / (2 * d);
					grad[o * 2 + 1] = (hAt(x, y + d) - hAt(x, y - d)) / (2 * d);
				}
				if (h > localMax) localMax = h;
			}
		}
		const g = new THREE.BufferGeometry();
		const s = sharedFor(n);
		g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
		g.setAttribute("grad", new THREE.BufferAttribute(grad, 2));
		g.setAttribute("uv", s.uv);
		g.setIndex(s.index);
		g.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(T1, Math.max(1, localMax), T1));
		g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
		return g;
	}

	// ---- textures, keyed "<level>/<x>_<y>"; only what the view needs is kept
	const texCache = new Map<string, TexEntry>();
	const pendingUploads = new Set<string>();
	let texturesChanged = false;
	let dirty = true;
	const keyOf = (lv: MapLevel, x: number, y: number) => `${lv.id}/${x}_${y}`;

	function disposeTex(entry: TexEntry) {
		entry.controller?.abort();
		if (!entry.tex) return;
		if (entry.state === "queued") (entry.tex.image as ImageBitmap).close();
		entry.tex.dispose();
		counters.texDisposed++;
	}

	function request(lv: MapLevel, x: number, y: number) {
		const key = keyOf(lv, x, y);
		if (texCache.has(key)) return;
		if (x < 0 || y < 0 || x >= lv.cols || y >= lv.rows) {
			texCache.set(key, { tex: null, state: "missing" });
			return;
		}
		const controller = new AbortController();
		const entry: TexEntry = { tex: null, state: "loading", controller };
		texCache.set(key, entry);
		void (async () => {
			try {
				const res = await fetch(opts.tileUrl(lv.id, x, y), { signal: controller.signal });
				if (!res.ok) throw new Error(String(res.status));
				const blob = await res.blob();
				if (controller.signal.aborted) return;
				const bmp = await createImageBitmap(blob, {
					imageOrientation: "flipY",
					premultiplyAlpha: "premultiply",
				});
				// Released while it loaded, or the view is gone: do not upload it.
				if (destroyed || texCache.get(key) !== entry) {
					bmp.close();
					return;
				}
				const tex = new THREE.Texture(bmp);
				tex.flipY = false;
				tex.colorSpace = THREE.NoColorSpace; // the shader works on the image's own values
				tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
				tex.minFilter = THREE.LinearMipmapLinearFilter;
				tex.magFilter = THREE.LinearFilter;
				tex.anisotropy = maxAniso;
				tex.generateMipmaps = true;
				// The bitmap's memory is only needed until it is on the GPU.
				tex.onUpdate = () => bmp.close();
				tex.needsUpdate = true;
				entry.tex = tex;
				entry.state = "queued";
				pendingUploads.add(key);
			} catch {
				if (texCache.get(key) !== entry) return;
				counters.texFailed++;
				entry.state = "missing";
			} finally {
				entry.controller = undefined;
			}
		})();
	}

	function uploadTiles() {
		let count = 0;
		for (const key of pendingUploads) {
			pendingUploads.delete(key);
			const entry = texCache.get(key)!;
			try {
				// Bind only after uploading so a cached image becoming visible cannot spike a later frame.
				renderer.initTexture(entry.tex!);
				entry.state = "ready";
				texturesChanged = true;
				counters.texLoaded++;
			} catch {
				disposeTex(entry);
				entry.tex = null;
				entry.state = "missing";
				counters.texFailed++;
			}
			if (++count === TILE_UPLOADS_PER_FRAME) break;
		}
	}

	const ready = (key: string) => {
		const e = texCache.get(key);
		return e && e.state === "ready" ? e.tex : null;
	};

	// ---- meshes
	const light = new THREE.Vector3(-1, 1.6, -1).normalize();
	const tiles: TileMesh[] = [];
	const group = new THREE.Group();
	scene.add(group);
	for (let r = 0; r < lv1.rows; r++)
		for (let c = 0; c < lv1.cols; c++) {
			const far = buildGeometry(c, r, FAR_N);
			const mat = new THREE.ShaderMaterial({
				vertexShader: TERRAIN_VERT,
				fragmentShader: TERRAIN_FRAG,
				uniforms: {
					uMap: { value: null },
					uHasMap: { value: 0 },
					uQ0: { value: null },
					uQ1: { value: null },
					uQ2: { value: null },
					uQ3: { value: null },
					uQHas: { value: new THREE.Vector4(0, 0, 0, 0) },
					uBg: { value: new THREE.Vector3(bgR, bgG, bgB) },
					uL: { value: light },
					uShade: { value: 0.55 },
					uUv: { value: new THREE.Vector4(1, 1, 0, 0) },
				},
			});
			const mesh = new THREE.Mesh(far, mat);
			mesh.position.set(c * T1, 0, r * T1);
			mesh.matrixAutoUpdate = false;
			mesh.updateMatrix();
			group.add(mesh);
			const box = far.boundingBox!.clone().translate(mesh.position);
			tiles.push({ c, r, mesh, mat, far, near: null, lod: "far", nearest: false, box });
		}

	// ---- the open sea past the world edge: drawn first, no depth, so the terrain covers it
	const seaGeo = seaFrameGeometry(lv1.cols * T1, lv1.rows * T1);
	const seaMat = new THREE.ShaderMaterial({
		name: "real-map-sea",
		vertexShader: SEA_VERT,
		fragmentShader: SEA_FRAG,
		uniforms: {
			uSeaMap: { value: null },
			uHasSeaMap: { value: 0 },
			uSea: { value: new THREE.Vector3(SEA_RGB[0] / 255, SEA_RGB[1] / 255, SEA_RGB[2] / 255) },
			uTile: { value: T1 },
		},
		depthTest: false,
		depthWrite: false,
	});
	seaRef = { geo: seaGeo, mat: seaMat };
	const seaMesh = new THREE.Mesh(seaGeo, seaMat);
	seaMesh.renderOrder = -1;
	seaMesh.frustumCulled = false;
	seaMesh.matrixAutoUpdate = false;
	seaMesh.updateMatrix();
	scene.add(seaMesh);
	let seaTex: THREE.Texture | null = null;

	/** The frame's grain: the corner z1 tile, when it is plain sea; else it stays the flat colour. */
	async function loadSea() {
		let bmp: ImageBitmap | null = null;
		try {
			const res = await fetch(opts.tileUrl(lv1!.id, SEA_TILE[0], SEA_TILE[1]), { signal: ac.signal });
			if (!res.ok) return;
			bmp = await createImageBitmap(await res.blob(), {
				imageOrientation: "flipY",
				premultiplyAlpha: "premultiply",
			});
			const px = destroyed ? null : bitmapPixels(bmp);
			if (!px || !isPlainSea(px, bmp.width, bmp.height) || destroyed) {
				bmp.close();
				return;
			}
			const image = bmp;
			bmp = null; // the texture's from here

			const tex = new THREE.Texture(image as unknown as HTMLImageElement);
			tex.flipY = false;
			tex.colorSpace = THREE.NoColorSpace; // as the terrain: the image's own values
			tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
			tex.minFilter = THREE.LinearMipmapLinearFilter;
			tex.magFilter = THREE.LinearFilter;
			tex.anisotropy = maxAniso;
			tex.generateMipmaps = true;
			tex.onUpdate = () => image.close();
			tex.needsUpdate = true;
			seaTex = tex;
			seaMat.uniforms.uSeaMap.value = tex;
			seaMat.uniforms.uHasSeaMap.value = 1;
			dirty = true;
		} catch {
			// No tile, or it did not decode or read: the flat colour stays.
			bmp?.close();
		}
	}

	/** Picks each mesh's best image that has arrived: z1 when near, else its z2 or z3 parent. */
	function setTileTexture(t: TileMesh) {
		const u = t.mat.uniforms;
		const z1 = t.lod === "near" ? ready(keyOf(lv1!, t.c, t.r)) : null;
		let tex = z1;
		if (tex) u.uUv.value.set(1, 1, 0, 0);
		else
			for (const lv of coarse) {
				const k = lv.mapPxPerTile / T1;
				const p = ready(keyOf(lv, Math.floor(t.c / k), Math.floor(t.r / k)));
				if (!p) continue;
				tex = p;
				const s = 1 / k;
				u.uUv.value.set(s, s, (t.c % k) * s, (k - 1 - (t.r % k)) * s);
				break;
			}
		u.uMap.value = tex;
		u.uHasMap.value = tex ? 1 : 0;
		const has = u.uQHas.value as THREE.Vector4;
		has.set(0, 0, 0, 0);
		if (t.nearest && lv0) {
			const q = [0, 1, 2, 3].map((i) => ready(keyOf(lv0, 2 * t.c + (i % 2), 2 * t.r + (i >> 1))));
			u.uQ0.value = q[0];
			u.uQ1.value = q[1];
			u.uQ2.value = q[2];
			u.uQ3.value = q[3];
			has.set(q[0] ? 1 : 0, q[1] ? 1 : 0, q[2] ? 1 : 0, q[3] ? 1 : 0);
		} else {
			u.uQ0.value = u.uQ1.value = u.uQ2.value = u.uQ3.value = null;
		}
	}

	// ---- level of detail
	/** Distance within which `lv`'s image is too coarse for the screen (device px per map px). */
	function sharpDistance(lv: MapLevel) {
		const hDev = el.clientHeight * (window.devicePixelRatio || 1);
		return hDev / (2 * TAN_HALF_FOV * (lv.imagePx / lv.mapPxPerTile));
	}

	/** Tiles that went far, newest first: their near geometry and z1 image are kept a while. */
	const nearCache: TileMesh[] = [];
	const frustum = new THREE.Frustum();
	const projView = new THREE.Matrix4();
	const tmpBox = new THREE.Box3();
	const ring = new THREE.Vector3(T1, 0, T1);

	function dropNear(t: TileMesh) {
		t.near?.dispose();
		t.near = null;
	}

	function updateLod() {
		projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
		frustum.setFromProjectionMatrix(projView);
		const nd = sharpDistance(lv2!);
		const nd0 = lv0 ? sharpDistance(lv1!) : 0;
		const want = new Set<string>();
		if (lv3) for (let y = 0; y < lv3.rows; y++) for (let x = 0; x < lv3.cols; x++) want.add(keyOf(lv3, x, y));
		const nearestCandidates: { t: TileMesh; dist: number }[] = [];
		let changed = false;

		const toBuild: { t: TileMesh; dist: number }[] = [];
		const makeNear = (t: TileMesh) => {
			const at = nearCache.indexOf(t);
			if (at >= 0) nearCache.splice(at, 1);
			t.mesh.geometry = t.near!;
			t.lod = "near";
			want.add(keyOf(lv1!, t.c, t.r));
		};

		for (const t of tiles) {
			const dist = t.box.distanceToPoint(camera.position);
			const inView = frustum.intersectsBox(t.box);
			// One mesh ring around the view: kept, so a small turn reloads nothing.
			const inRing = inView || frustum.intersectsBox(tmpBox.copy(t.box).expandByVector(ring));
			const goNear = t.lod === "far" ? inView && dist < nd : inRing && dist < nd * LOD_MARGIN;
			if (goNear !== (t.lod === "near")) {
				if (goNear) {
					// A cached mesh switches now; a new one waits for its turn below.
					if (t.near) {
						makeNear(t);
						changed = true;
					} else toBuild.push({ t, dist });
				} else {
					changed = true;
					t.mesh.geometry = t.far;
					t.lod = "far";
					nearCache.unshift(t);
					while (nearCache.length > NEAR_CACHE) dropNear(nearCache.pop()!);
				}
			}
			if (t.lod === "near") {
				want.add(keyOf(lv1!, t.c, t.r));
				if (lv0 && dist < (t.nearest ? nd0 * LOD_MARGIN : nd0)) nearestCandidates.push({ t, dist });
			}
			if (inRing) {
				const k = lv2!.mapPxPerTile / T1;
				want.add(keyOf(lv2!, Math.floor(t.c / k), Math.floor(t.r / k)));
			}
		}
		for (const t of nearCache) want.add(keyOf(lv1!, t.c, t.r));

		// New near meshes, nearest first, a few per frame: a jump spreads the work over frames.
		toBuild.sort((a, b) => a.dist - b.dist);
		for (const { t, dist } of toBuild.slice(0, NEAR_BUILDS_PER_FRAME)) {
			t.near = buildGeometry(t.c, t.r, NEAR_N);
			counters.nearBuilt++;
			makeNear(t);
			if (lv0 && dist < nd0) nearestCandidates.push({ t, dist });
			changed = true;
		}
		if (toBuild.length > NEAR_BUILDS_PER_FRAME) dirty = true;

		// The nearest few get z0.
		nearestCandidates.sort((a, b) => a.dist - b.dist);
		const nearest = new Set(nearestCandidates.slice(0, MAX_NEAREST).map((n) => n.t));
		for (const t of tiles) {
			const is = nearest.has(t);
			if (is !== t.nearest) {
				t.nearest = is;
				changed = true;
			}
			if (is && lv0) for (let i = 0; i < 4; i++) want.add(keyOf(lv0, 2 * t.c + (i % 2), 2 * t.r + (i >> 1)));
		}

		// Load what is wanted, release the rest (a missing tile is remembered while it is wanted).
		for (const key of want) {
			if (texCache.has(key)) continue;
			const [id, xy] = key.split("/");
			const [x, y] = xy.split("_").map(Number);
			const lv = source.levels.find((l) => l.id === id)!;
			request(lv, x, y);
		}
		for (const [key, e] of texCache) {
			if (want.has(key)) continue;
			texCache.delete(key);
			pendingUploads.delete(key);
			disposeTex(e);
			if (e.state === "ready") changed = true;
		}
		texturesChanged ||= changed;
	}

	// ---- markers
	const markers = new Map<string, MarkerEntry>();
	const markerStyle = getComputedStyle(el);
	const tierColors = new Map<BarterTier, THREE.Color>();
	for (const tier of [1, 2, 3, 4, 5, 6, 7] as const) {
		const color = markerStyle.getPropertyValue(`--t${tier}`).trim();
		if (color) tierColors.set(tier, new THREE.Color(color));
	}
	const pins = createMapPins(tierColors);
	pinsRef = pins;
	let unvisitedCount = 0;
	const v3 = new THREE.Vector3();
	const baseZ = (m: MapMarker) => (m.isOpen ? 4 : m.isLast ? 3 : m.count > 0 ? 2 : 1) * 10000;
	const hoverOrder = 90000;

	function updateMarkerStack(e: MarkerEntry) {
		// Visited markers paint in the DOM above every WebGL pin.
		const z = String((e.hovered ? hoverOrder : e.order) + (e.m.count > 0 ? 100000 : 0));
		if (e.holder.style.zIndex !== z) e.holder.style.zIndex = z;
	}

	function setMarkers(list: MapMarker[]) {
		const seen = new Set<string>();
		unvisitedCount = 0;
		for (const m of list) {
			seen.add(m.id);
			if (m.count <= 0) unvisitedCount++;
			const data = {
				name: m.name,
				tier: m.tier,
				region: m.region,
				count: m.count,
				isLast: m.isLast,
				isOpen: m.isOpen,
				isCustom: m.isCustom,
				planVisits: m.planVisits,
				onSelect: () => opts.onSelect(m.id),
				scale: MARKER_SCALE,
				meshPin: true,
			};
			const e = markers.get(m.id);
			if (e) {
				Object.assign(e.data, data);
				e.m = m;
				e.base = baseZ(m);
				continue;
			}
			const holder = document.createElement("div");
			holder.className = "m3d-marker";
			const reactive = $state(data);
			const comp = mount(IslandNode, { target: holder, props: { data: reactive } });
			const base = baseZ(m);
			const entry = { m, holder, comp, data: reactive, base, order: base, hovered: false };
			// A press on a marker is a click, never the start of a pan (the controls listen on el).
			holder.addEventListener("pointerdown", (ev) => ev.stopPropagation());
			holder.addEventListener("pointerenter", () => {
				entry.hovered = true;
				updateMarkerStack(entry);
				dirty = true;
			});
			holder.addEventListener("pointerleave", () => {
				entry.hovered = false;
				updateMarkerStack(entry);
				dirty = true;
			});
			layer.appendChild(holder);
			markers.set(m.id, entry);
		}
		for (const [id, e] of markers) {
			if (seen.has(id)) continue;
			unmount(e.comp);
			e.holder.remove();
			markers.delete(id);
		}
		dirty = true;
	}

	function placeMarkers() {
		const w = viewportWidth;
		const h = viewportHeight;
		pins.begin(unvisitedCount, w, h, camera.matrixWorldInverse);
		for (const e of markers.values()) {
			v3.set(e.m.x, 0, e.m.y).applyMatrix4(camera.matrixWorldInverse);
			const depth = -v3.z;
			v3.applyMatrix4(camera.projectionMatrix);
			const sx = ((v3.x + 1) / 2) * w;
			const sy = ((1 - v3.y) / 2) * h;
			const off = depth <= camera.near || sx < -60 || sx > w + 60 || sy < -60 || sy > h + 60;
			if (off) {
				if (e.holder.style.display !== "none") e.holder.style.display = "none";
				continue;
			}
			if (e.holder.style.display === "none") e.holder.style.display = "";
			e.holder.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -50%)`;
			// Tier first (open > last > visited > rest), then nearer above further.
			const order = e.base + Math.max(0, 9999 - Math.round(depth / 10));
			e.order = order;
			updateMarkerStack(e);
			if (e.m.count <= 0) {
				pins.add(sx, sy, e.hovered ? hoverOrder : order, pinScale(e.m.isOpen, e.hovered), e.m.tier, e.m.isCustom);
			}
		}
		placeRoute();
		placeRings();
	}

	// ---- route line: projected, clipped at the near plane in camera space
	let route: string[] = [];
	let planned: readonly string[] = [];
	function setRoute(ids: string[], draft: readonly string[] = []) {
		route = ids;
		planned = draft;
		dirty = true;
	}
	function projectRoute(ids: readonly string[]) {
		const pts = ids.map((id) => markers.get(id)?.m).filter((m): m is MapMarker => !!m);
		let d = "";
		if (pts.length >= 2) {
			const w = viewportWidth;
			const h = viewportHeight;
			const zNear = -camera.near * 1.01;
			const cam = pts.map((m) => new THREE.Vector3(m.x, 0, m.y).applyMatrix4(camera.matrixWorldInverse));
			const xy = (p: THREE.Vector3) => {
				const q = p.clone().applyMatrix4(camera.projectionMatrix);
				return `${(((q.x + 1) / 2) * w).toFixed(1)} ${(((1 - q.y) / 2) * h).toFixed(1)}`;
			};
			let open = false; // whether the current subpath can be continued
			for (let i = 0; i < cam.length - 1; i++) {
				let a = cam[i];
				let b = cam[i + 1];
				if (a.z > zNear && b.z > zNear) {
					open = false; // both behind the eye
					continue;
				}
				const aClipped = a.z > zNear;
				const bClipped = b.z > zNear;
				if (aClipped) a = a.clone().lerp(b, (zNear - a.z) / (b.z - a.z));
				if (bClipped) b = b.clone().lerp(cam[i], (zNear - b.z) / (cam[i].z - b.z));
				if (!open || aClipped) d += `M${xy(a)}`;
				d += `L${xy(b)}`;
				open = !bClipped;
			}
		}
		return d;
	}
	function placeRoute() {
		const recorded = projectRoute(route);
		const draft = projectRoute(planned);
		casing.setAttribute("d", recorded);
		line.setAttribute("d", recorded);
		planCasing.setAttribute("d", draft);
		planLine.setAttribute("d", draft);
	}

	// ---- small-zone rings (the Fishing tab): in the route's SVG layer, made on first use
	let rings: (MapRing & { h: number })[] = [];
	let ringGroup: SVGGElement | null = null;
	const ringEls: SVGCircleElement[] = [];
	function setRings(list: MapRing[]) {
		if (destroyed) return;
		rings = list.map((r) => ({ ...r, h: hAt(r.x, r.y) }));
		if (!ringGroup && rings.length) {
			ringGroup = document.createElementNS(svgNS, "g");
			ringGroup.setAttribute("class", "m3d-rings");
			svg.append(ringGroup);
		}
		dirty = true;
	}
	function placeRings() {
		if (!ringGroup) return;
		const w = viewportWidth;
		const h = viewportHeight;
		let used = 0;
		for (const r of rings) {
			v3.set(r.x, r.h, r.y).applyMatrix4(camera.matrixWorldInverse);
			const depth = -v3.z;
			if (depth <= camera.near) continue;
			// CSS px per map px at that depth: a zone already this big on screen needs no ring.
			if ((r.extent * h) / (2 * TAN_HALF_FOV * depth) >= RING_BELOW_PX) continue;
			v3.applyMatrix4(camera.projectionMatrix);
			const sx = ((v3.x + 1) / 2) * w;
			const sy = ((1 - v3.y) / 2) * h;
			if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) continue;
			let c = ringEls[used];
			if (!c) {
				c = document.createElementNS(svgNS, "circle");
				c.setAttribute("r", String(RING_RADIUS));
				ringEls.push(c);
				ringGroup.append(c);
			}
			c.setAttribute("cx", sx.toFixed(1));
			c.setAttribute("cy", sy.toFixed(1));
			c.setAttribute("class", r.open ? "m3d-ring m3d-ring-open" : "m3d-ring");
			c.style.display = "";
			used++;
		}
		for (let k = used; k < ringEls.length; k++) ringEls[k].style.display = "none";
	}

	// ---- the zone index (the Fishing tab): drawn in the terrain shader, Routes never sets it
	/** The uniforms every terrain material shares while the index is on. */
	let overlay: {
		index: THREE.DataTexture;
		lut: THREE.DataTexture;
		uniforms: Record<string, THREE.IUniform>;
	} | null = null;

	function setShaders(index: boolean) {
		const s = terrainShaders(index);
		for (const t of tiles) {
			t.mat.vertexShader = s.vertexShader;
			t.mat.fragmentShader = s.fragmentShader;
			t.mat.defines = { ...s.defines };
			for (const k of ["uIndex", "uLut", "uIndexInfo", "uLineWidth", "uCasing", "uTopZone"]) delete t.mat.uniforms[k];
			if (index && overlay) Object.assign(t.mat.uniforms, overlay.uniforms);
			t.mat.needsUpdate = true;
		}
		dirty = true;
	}

	function dropOverlay() {
		if (!overlay) return;
		const o = overlay;
		overlay = null;
		o.index.dispose();
		o.lut.dispose();
	}

	/**
	 * Draws the zone index (`null` takes it off and frees it). False when this GPU cannot hold it
	 * (larger than its texture limit) or the upload setup threw; the map then has no highlight.
	 */
	function setIndexOverlay(ix: IndexOverlay | null): boolean {
		if (destroyed) return false;
		if (!ix) {
			if (overlay) {
				dropOverlay();
				setShaders(false);
			}
			return true;
		}
		const max = renderer.capabilities.maxTextureSize;
		if (ix.width > max || ix.height > max || ix.data.length !== ix.width * ix.height) return false;
		let index: THREE.DataTexture | null = null;
		let lut: THREE.DataTexture | null = null;
		try {
			index = new THREE.DataTexture(ix.data, ix.width, ix.height, THREE.RedFormat, THREE.UnsignedByteType);
			index.minFilter = index.magFilter = THREE.NearestFilter;
			index.generateMipmaps = false;
			index.flipY = false;
			index.unpackAlignment = 1; // 2890 texels a row: not a multiple of 4
			index.colorSpace = THREE.NoColorSpace;
			index.wrapS = index.wrapT = THREE.ClampToEdgeWrapping;
			index.needsUpdate = true;
			lut = new THREE.DataTexture(new Uint8Array(256 * 2 * 4), 256, 2, THREE.RGBAFormat, THREE.UnsignedByteType);
			lut.minFilter = lut.magFilter = THREE.NearestFilter;
			lut.generateMipmaps = false;
			lut.flipY = false;
			lut.colorSpace = THREE.NoColorSpace;
			lut.needsUpdate = true;
			const dpr = renderer.getPixelRatio();
			const uniforms: Record<string, THREE.IUniform> = {
				uIndex: { value: index },
				uLut: { value: lut },
				uIndexInfo: { value: new THREE.Vector3(ix.width, ix.height, ix.pxPerTexel) },
				uLineWidth: { value: new THREE.Vector2(OUTLINE_HALF_PX * dpr, CASING_HALF_PX * dpr) },
				uCasing: { value: new THREE.Vector3(bgR, bgG, bgB) },
				uTopZone: { value: -1 },
			};
			dropOverlay();
			overlay = { index, lut, uniforms };
			setShaders(true);
			return true;
		} catch {
			if (overlay && overlay.index !== index) dropOverlay();
			overlay = null;
			index?.dispose();
			lut?.dispose();
			setShaders(false);
			return false;
		}
	}

	/**
	 * The 256 x 2 RGBA table (`highlightLut`): row 0 the fill per zone index, row 1 the outline.
	 * `top`: the zone whose outline wins on both sides of its border (the open zone), or none.
	 */
	function setIndexColors(table: Uint8Array, top: number | null = null) {
		if (destroyed || !overlay || table.length !== 256 * 2 * 4) return;
		(overlay.lut.image.data as Uint8Array).set(table);
		overlay.lut.needsUpdate = true;
		overlay.uniforms.uTopZone.value = top !== null && Number.isInteger(top) && top >= 0 && top < 256 ? top : -1;
		dirty = true;
	}

	// ---- the map point under the pointer: a ray marched against the heights, then bisected
	const raycaster = new THREE.Raycaster();
	const ndc = new THREE.Vector2();
	/**
	 * The terrain point under a client point, in map px (x east, y south). The ray starts above the
	 * highest ground and steps down to sea level, where every ray of this camera ends (tilt at most
	 * 65 degrees); the first step under the ground is bisected. `null` when the ray never comes down.
	 */
	function pickMapPx(clientX: number, clientY: number): Pt | null {
		if (destroyed) return null;
		const r = el.getBoundingClientRect();
		if (!r.width || !r.height) return null;
		ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
		raycaster.setFromCamera(ndc, camera);
		const o = raycaster.ray.origin;
		const d = raycaster.ray.direction;
		if (d.y >= -1e-6) return null;
		const t0 = o.y > topH ? (o.y - topH) / -d.y : 0;
		const t1 = o.y / -d.y;
		const above = (t: number) => o.y + d.y * t - hAt(o.x + d.x * t, o.z + d.z * t);
		// Steps of about 2 map px along the ground, at most 2048.
		const flat = Math.max(1e-6, Math.hypot(d.x, d.z));
		const dt = Math.max((t1 - t0) / 2048, 2 / flat, 1e-3);
		let lo = t0;
		let hi = t1;
		for (let t = t0 + dt; t < t1; t += dt) {
			if (above(t) <= 0) {
				hi = t;
				break;
			}
			lo = t;
		}
		for (let k = 0; k < 20; k++) {
			const mid = (lo + hi) / 2;
			if (above(mid) > 0) lo = mid;
			else hi = mid;
		}
		return { x: o.x + d.x * hi, y: o.z + d.z * hi };
	}

	/** Where a map point (on the ground) is in the container, CSS px; `null` behind the eye. */
	function containerPoint(pt: Pt): Pt | null {
		if (destroyed) return null;
		v3.set(pt.x, hAt(pt.x, pt.y), pt.y).applyMatrix4(camera.matrixWorldInverse);
		if (-v3.z <= camera.near) return null;
		v3.applyMatrix4(camera.projectionMatrix);
		return { x: ((v3.x + 1) / 2) * el.clientWidth, y: ((1 - v3.y) / 2) * el.clientHeight };
	}

	// ---- camera moves
	let anim: { from: Pose; to: Pose; t0: number; ms: number } | null = null;
	let previousJumpFrameAt: number | undefined;
	let jumpFrameSamples = 0;
	let jumpWorstFrameMs = 0;
	let jumpFramesOver144HzBudget = 0;
	const frameBudget144HzMs = 1000 / 144;
	const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

	function pose(): Pose {
		const off = camera.position.clone().sub(controls.target);
		const s = new THREE.Spherical().setFromVector3(off);
		return { target: controls.target.clone(), distance: s.radius, polar: s.phi, azimuth: s.theta };
	}
	function applyPose(p: Pose) {
		const off = new THREE.Vector3().setFromSpherical(new THREE.Spherical(p.distance, Math.max(1e-4, p.polar), p.azimuth));
		controls.target.copy(p.target);
		camera.position.copy(p.target).add(off);
		camera.lookAt(p.target);
		updateClip();
		camera.updateMatrixWorld();
	}
	function clampPose(to: Pose): Pose {
		return {
			...to,
			distance: Math.min(controls.maxDistance, Math.max(controls.minDistance, to.distance)),
			polar: Math.min(MAX_TILT, Math.max(0, to.polar)),
		};
	}
	function flyTo(target: Pose, animate = true) {
		settleTilt(); // a move takes over from the drag's damping: its tilt is the one reached
		const to = clampPose(target);
		if (!animate || reducedMotion) {
			anim = null;
			applyPose(to);
			controls.update();
			dirty = true;
			return;
		}
		const from = pose();
		// Shortest turn.
		let da = to.azimuth - from.azimuth;
		while (da > Math.PI) da -= 2 * Math.PI;
		while (da < -Math.PI) da += 2 * Math.PI;
		to.azimuth = from.azimuth + da;
		previousJumpFrameAt = undefined;
		jumpFrameSamples = 0;
		jumpWorstFrameMs = 0;
		jumpFramesOver144HzBudget = 0;
		anim = { from, to, t0: performance.now(), ms: 450 };
	}

	/** Camera distance at which 1 map px at the target is `pxPerMapPx` CSS px. */
	const distanceFor = (pxPerMapPx: number) => Math.max(1, el.clientHeight) / (2 * TAN_HALF_FOV * pxPerMapPx);

	/** The distance at which every point fits in the box at the given angles, refined by projection. */
	function fitDistance(pts: Pt[], centre: THREE.Vector3, polar: number, azimuth: number, padPx: number) {
		const w = Math.max(1, el.clientWidth);
		const h = Math.max(1, el.clientHeight);
		const padX = Math.max(0.2, 1 - (2 * padPx) / w);
		const padY = Math.max(0.2, 1 - (2 * padPx) / h);
		const tmp = camera.clone();
		tmp.aspect = w / h;
		let d = 4000;
		for (let k = 0; k < 8; k++) {
			const off = new THREE.Vector3().setFromSpherical(new THREE.Spherical(d, Math.max(1e-4, polar), azimuth));
			tmp.position.copy(centre).add(off);
			tmp.lookAt(centre);
			tmp.near = d * 0.02;
			tmp.far = d * 20;
			tmp.updateProjectionMatrix();
			tmp.updateMatrixWorld();
			let m = 0;
			for (const p of pts) {
				const q = new THREE.Vector3(p.x, 0, p.y).project(tmp);
				// A point behind the camera never fits at this distance: double it.
				if (q.z > 1) m = Math.max(m, 2);
				m = Math.max(m, Math.abs(q.x) / padX, Math.abs(q.y) / padY);
			}
			if (m === 0) break;
			d *= m;
		}
		return d;
	}

	/** `polar`: the tilt to fit at; the current one when not given (every Routes move). */
	function fitPoints(pts: Pt[], padPx: number, minDistance: number, animate: boolean, polar?: number) {
		if (!pts.length) return;
		const xs = pts.map((p) => p.x);
		const ys = pts.map((p) => p.y);
		const centre = new THREE.Vector3((Math.min(...xs) + Math.max(...xs)) / 2, 0, (Math.min(...ys) + Math.max(...ys)) / 2);
		const p = pose();
		const tilt = polar ?? p.polar;
		const d = pts.length > 1 ? fitDistance(pts, centre, tilt, p.azimuth, padPx) : minDistance;
		flyTo({ target: centre, distance: Math.max(d, minDistance), polar: tilt, azimuth: p.azimuth }, animate);
	}

	/** Centre an island shiftPx screen px left of the middle (the trade box), no further out than now. */
	function jumpTo(pt: Pt, shiftPx: number) {
		const p = pose();
		const d = Math.min(p.distance, distanceFor(JUMP_PX_PER_MAP_PX));
		const worldPerPx = (2 * d * TAN_HALF_FOV) / Math.max(1, el.clientHeight);
		const right = new THREE.Vector3(Math.cos(p.azimuth), 0, -Math.sin(p.azimuth));
		const target = new THREE.Vector3(pt.x, 0, pt.y).addScaledVector(right, shiftPx * worldPerPx);
		flyTo({ target, distance: d, polar: p.polar, azimuth: p.azimuth });
	}

	let allPoints: Pt[] = [];
	/** The user moved the map or jumped: a resize no longer refits (the 2D behaviour). */
	let moved = false;
	let lastSeq = 0;

	function fitAll(animate: boolean) {
		fitPoints(allPoints, FIT_PADDING, controls.minDistance, animate);
	}

	function run(c: MapCommand, positions: (id: string) => Pt | undefined) {
		if (c.seq === lastSeq) return;
		lastSeq = c.seq;
		if (c.kind === "all") {
			moved = false;
			fitAll(true);
		} else if (c.kind === "region") {
			moved = true;
			const pts = c.ids.map(positions).filter((p): p is Pt => !!p);
			fitPoints(pts, REGION_PADDING, distanceFor(JUMP_PX_PER_MAP_PX), true);
		} else {
			moved = true;
			jumpTo({ x: c.x, y: c.y }, c.shiftPx);
		}
	}

	// ---- clip planes and the ground clamp
	function updateClip() {
		const d = camera.position.distanceTo(controls.target);
		camera.near = Math.max(5, d * 0.03);
		camera.far = d * 16 + 4000;
		camera.updateProjectionMatrix();
	}
	/** The eye never goes under the terrain (the closest orbit is lower than the tallest peaks). */
	function clampEye() {
		const ground = hAt(camera.position.x, camera.position.z) + 60;
		if (camera.position.y < ground) {
			camera.position.y = ground;
			camera.lookAt(controls.target);
		}
	}

	// ---- loop: renders only when something moved
	let raf = 0;
	/** The last pointer position not yet reported to `onMapHover` (client px). */
	let hoverAt: Pt | null = null;
	let frames = 0;
	let moving = false;
	let lastFrameMs = 0;
	let firstFrameDone: () => void = () => {};
	const firstFrame = new Promise<void>((res) => (firstFrameDone = res));
	const loop = (now: number) => {
		raf = requestAnimationFrame(loop);
		if (anim) {
			// Compare consecutive animation callbacks, starting with the second frame.
			if (previousJumpFrameAt !== undefined) {
				const interval = now - previousJumpFrameAt;
				jumpFrameSamples++;
				jumpWorstFrameMs = Math.max(jumpWorstFrameMs, interval);
				if (interval > frameBudget144HzMs) jumpFramesOver144HzBudget++;
			}
			previousJumpFrameAt = now;
			const k = Math.min(1, (now - anim.t0) / anim.ms);
			const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
			const { from, to } = anim;
			applyPose({
				target: from.target.clone().lerp(to.target, e),
				distance: from.distance * Math.pow(to.distance / from.distance, e),
				polar: from.polar + (to.polar - from.polar) * e,
				azimuth: from.azimuth + (to.azimuth - from.azimuth) * e,
			});
			if (k >= 1) anim = null;
			dirty = true;
		}
		const changed = controls.update();
		if (settling && !changed) settleTilt();
		// The hover point, once a frame at most, with the camera of the last frame drawn.
		if (hoverAt && opts.onMapHover) {
			const at = hoverAt;
			hoverAt = null;
			opts.onMapHover(pickMapPx(at.x, at.y));
		}
		if (changed || anim || dirty || pendingUploads.size) moving = true;
		else if (moving) {
			moving = false;
			opts.onViewSettled?.();
		}
		const redraw = changed || dirty;
		if (!redraw && !pendingUploads.size) return;
		dirty = false;
		const t0 = performance.now();
		if (redraw) {
			clampEye();
			updateClip();
			camera.updateMatrixWorld();
			updateLod();
		}
		uploadTiles();
		if (!redraw && !texturesChanged) return;
		if (texturesChanged) {
			for (const t of tiles) setTileTexture(t);
			texturesChanged = false;
		}
		if (redraw) placeMarkers();
		renderer.render(scene, camera);
		pins.render(renderer);
		lastFrameMs = performance.now() - t0;
		if (frames++ === 0) firstFrameDone();
	};

	// ---- input: the controls stop a running move; a pane click is a left press under 4 px
	controls.addEventListener("start", () => (anim = null));
	// Wheel input can update the camera before RAF, so the next controls.update() may see no change.
	controls.addEventListener("change", () => (dirty = true));
	// The tilt the user chose (a tilting drag), which box fits start from: a wide fit's flat view
	// is not carried into the next, compact fit. Damping goes on moving the camera after the drag
	// ends, so the tilt is read once it stops (the first frame `controls.update()` reports no
	// change), or when a move takes over first. A drag started before the last one settled counts
	// with it, from the first one's start. `getView` saves the tilt and `setView` restores it.
	let userTilt = START_TILT;
	let tiltAtStart = START_TILT;
	let settling = false;
	/** The tilt `settleTilt` would record now. */
	const pendingTilt = () => {
		const p = pose().polar;
		return Math.abs(p - tiltAtStart) > 1e-3 ? p : userTilt;
	};
	function settleTilt() {
		if (!settling) return;
		settling = false;
		userTilt = pendingTilt();
	}
	controls.addEventListener("start", () => {
		if (!settling) tiltAtStart = pose().polar;
		settling = false;
	});
	controls.addEventListener("end", () => (settling = true));
	on(el, "wheel", () => {
		anim = null;
		moved = true;
	}, { passive: true });
	let press: { x: number; y: number; left: boolean; far: boolean } | null = null;
	on(el, "pointerdown", (ev) => {
		anim = null;
		press = { x: ev.clientX, y: ev.clientY, left: ev.button === 0, far: false };
	});
	on(el, "pointermove", (ev) => {
		if (press && !press.far && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) >= 4) {
			press.far = true;
			moved = true;
		}
		if (opts.onMapHover) hoverAt = { x: ev.clientX, y: ev.clientY };
	});
	on(el, "pointerup", (ev) => {
		if (press && press.left && !press.far && ev.button === 0) {
			opts.onPaneClick();
			if (opts.onMapClick) {
				const pt = pickMapPx(ev.clientX, ev.clientY);
				if (pt) opts.onMapClick(pt);
			}
		}
		press = null;
	});
	on(el, "pointercancel", () => (press = null));
	if (opts.onMapHover) {
		const hover = opts.onMapHover;
		on(el, "pointerleave", () => {
			hoverAt = null;
			hover(null);
		});
	}
	on(el, "contextmenu", (ev) => ev.preventDefault());

	// The render resolution follows the screen's (another monitor, a display scale or zoom change):
	// on every resize, and when the resolution query of the current ratio stops matching. The zone
	// lines' widths are in device px, so they follow too.
	function followPixelRatio() {
		if (destroyed) return;
		const pr = window.devicePixelRatio || 1;
		if (pr === renderer.getPixelRatio()) return;
		renderer.setPixelRatio(pr);
		if (overlay) (overlay.uniforms.uLineWidth.value as THREE.Vector2).set(OUTLINE_HALF_PX * pr, CASING_HALF_PX * pr);
		dirty = true;
	}
	let prQuery: MediaQueryList | null = null;
	const onPixelRatio = () => {
		followPixelRatio();
		watchPixelRatio();
	};
	function watchPixelRatio() {
		prQuery?.removeEventListener?.("change", onPixelRatio);
		prQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`) ?? null;
		prQuery?.addEventListener?.("change", onPixelRatio, { signal: ac.signal });
	}
	watchPixelRatio();

	// Refit on resize until the user moved or jumped.
	let resizeTimer: ReturnType<typeof setTimeout> | undefined;
	let firstResize = true;
	const ro = new ResizeObserver(() => {
		const w = el.clientWidth;
		const h = el.clientHeight;
		if (!w || !h) return;
		viewportWidth = w;
		viewportHeight = h;
		followPixelRatio();
		renderer.setSize(w, h);
		camera.aspect = w / h;
		camera.updateProjectionMatrix();
		dirty = true;
		if (firstResize) {
			firstResize = false;
			return;
		}
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			if (!moved) fitAll(false);
		}, 150);
	});
	ro.observe(el);

	// Start on the whole world, tilted, north up, until the markers arrive.
	applyPose({ target: new THREE.Vector3(tf.imageWidth / 2, 0, tf.imageHeight / 2), distance: 16000, polar: START_TILT, azimuth: 0 });
	controls.update();
	raf = requestAnimationFrame(loop);
	// Last, after everything that can throw: the failure path has no texture to wait for.
	void loadSea();

	return {
		renderer,
		camera,
		controls,
		tiles,
		counters,
		/** Resolves after the first frame is drawn. */
		firstFrame,
		setMarkers,
		setRoute,
		run,
		/** Sets the points "All" and the resize refit use; `fit` also fits them now (the first time). */
		setAllPoints(pts: Pt[], fit = false) {
			allPoints = pts;
			if (fit) {
				moved = false;
				fitAll(false);
			}
		},
		/**
		 * Fit a map px box (minX, minY, maxX, maxY) at the current turn, never closer than
		 * `maxPxPerMapPx` CSS px per map px. The user's tilt (40 degrees until they tilt) is kept for
		 * a compact box and flattens toward top-down as the box grows (`fitTilt`). A jump: the resize
		 * refit stops (the 2D engine's `fitRect`).
		 */
		fitRect(rect: [number, number, number, number], o: { padPx?: number; maxPxPerMapPx?: number; animate?: boolean } = {}) {
			if (destroyed) return;
			moved = true;
			const pts = [
				{ x: rect[0], y: rect[1] },
				{ x: rect[2], y: rect[1] },
				{ x: rect[0], y: rect[3] },
				{ x: rect[2], y: rect[3] },
			];
			const minD = o.maxPxPerMapPx ? distanceFor(o.maxPxPerMapPx) : controls.minDistance;
			settleTilt();
			const tilt = fitTilt(userTilt, Math.max(rect[2] - rect[0], rect[3] - rect[1]));
			fitPoints(pts, o.padPx ?? 40, minD, o.animate ?? true, tilt);
		},
		/** The camera and the user's tilt, to restore when the user comes back. */
		getView(): SavedView {
			const p = anim ? anim.to : pose();
			return {
				kind: "3d",
				target: [p.target.x, p.target.y, p.target.z],
				distance: p.distance,
				polar: p.polar,
				azimuth: p.azimuth,
				userTilt: settling ? pendingTilt() : userTilt,
			};
		},
		setView(v: SavedView) {
			if (destroyed || v.kind !== "3d") return;
			moved = true;
			settling = false;
			// The saved tilt as it was, not the camera's angle (a wide fit's flat view is not a choice).
			if (typeof v.userTilt === "number" && Number.isFinite(v.userTilt)) userTilt = Math.min(MAX_TILT, Math.max(0, v.userTilt));
			flyTo({ target: new THREE.Vector3(...v.target), distance: v.distance, polar: v.polar, azimuth: v.azimuth }, false);
		},
		setIndexOverlay,
		setIndexColors,
		setRings,
		pickMapPx,
		containerPoint,
		/** For checks: a snapshot of what is loaded. */
		stats() {
			let ready = 0;
			let loading = 0;
			for (const e of texCache.values()) {
				if (e.state === "ready") ready++;
				else if (e.state === "loading" || e.state === "queued") loading++;
			}
			return {
				frames,
				lastFrameMs,
				// RAF timestamps are in ms at browser timer precision. Intervals near the
				// ~6.944 ms cutoff can cross it due to rounding or timestamp jitter.
				jumpFrameSamples,
				jumpWorstFrameMs,
				jumpFramesOver144HzBudget,
				near: tiles.filter((t) => t.lod === "near").length,
				nearest: tiles.filter((t) => t.nearest).length,
				nearCached: nearCache.length,
				textures: ready,
				loading,
				lakes: prepared.holes,
				lowered: prepared.lowered,
				indexOverlay: overlay !== null,
				/** The sea past the edge has its tile (else the flat colour). */
				seaMap: seaTex !== null,
				pixelRatio: renderer.getPixelRatio(),
				gl: { ...renderer.info.memory },
				...counters,
			};
		},
		destroy() {
			destroyed = true;
			firstFrameDone(); // settle it, so an awaiting view is not held; the view checks its own flag
			// Listeners first: forceContextLoss below fires "webglcontextlost", which is not a failure.
			ac.abort();
			cancelAnimationFrame(raf);
			clearTimeout(resizeTimer);
			ro.disconnect();
			controls.dispose();
			for (const e of markers.values()) unmount(e.comp);
			markers.clear();
			pins.dispose();
			for (const t of tiles) {
				t.far.dispose();
				t.near?.dispose();
				t.mat.dispose();
			}
			tiles.length = 0;
			nearCache.length = 0;
			for (const e of texCache.values()) disposeTex(e);
			texCache.clear();
			pendingUploads.clear();
			dropOverlay();
			seaGeo.dispose();
			seaMat.dispose();
			if (seaTex) {
				(seaTex.image as ImageBitmap | undefined)?.close?.(); // never drawn: onUpdate never ran
				seaTex.dispose();
				seaTex = null;
			}
			seaRef = null;
			prQuery = null;
			rings = [];
			ringEls.length = 0;
			ringGroup = null;
			hoverAt = null;
			shared.clear(); // their GL buffers went with the geometries
			scene.clear();
			renderer.renderLists.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
			el.replaceChildren();
		},
	};
	} catch (e) {
		destroyed = true;
		ac.abort();
		controlsRef?.dispose();
		pinsRef?.dispose();
		seaRef?.geo.dispose();
		seaRef?.mat.dispose();
		if (rendererRef) {
			rendererRef.dispose();
			rendererRef.forceContextLoss();
		}
		el.replaceChildren();
		throw e;
	}
}

export type Map3DEngine = ReturnType<typeof createMap3D>;
