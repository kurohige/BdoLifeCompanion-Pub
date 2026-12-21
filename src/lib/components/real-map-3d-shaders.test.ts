/**
 * 4.4 of docs/FISHING_ZONES_TODO.md: Routes runs the same terrain program as before the fishing
 * highlight. The two literals below are the shader source of `real-map-3d-engine.svelte.ts` at
 * 80f236b (before phase 4), copied byte for byte; their SHA-256 is pinned as well.
 * Line ends are compared as LF: git may check either file out with CRLF (core.autocrlf), and
 * GLSL reads both the same.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	INDEX_OVERLAY_DEFINE,
	TERRAIN_FRAG,
	TERRAIN_FRAG_INDEX,
	TERRAIN_VERT,
	TERRAIN_VERT_INDEX,
	insertBefore,
	terrainShaders,
} from "./real-map-3d-shaders";

const lf = (s: string) => s.replace(/\r\n/g, "\n");

const VERT_BEFORE = lf(`
attribute vec2 grad;
uniform vec4 uUv;
uniform sampler2D uMap;
uniform float uHasMap;
varying vec2 vUv;
varying vec2 vMesh;
varying vec3 vN;
void main() {
	vec3 p = position;
	vMesh = uv;
	vUv = uv * uUv.xy + uUv.zw;
	// Where the tile image is transparent (no map drawn) the ground lies flat: otherwise heights
	// with no picture on them rise as parchment-coloured walls. A coarse mip keeps it smooth.
	float a = uHasMap > 0.5 ? textureLod(uMap, vUv, 2.5).a : 1.0;
	float f = smoothstep(0.05, 0.6, a);
	p.y *= f;
	vN = normalize(vec3(-f * grad.x, 1.0, -f * grad.y));
	gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`);

const FRAG_BEFORE = lf(`
uniform sampler2D uMap;
uniform float uHasMap;
uniform sampler2D uQ0;
uniform sampler2D uQ1;
uniform sampler2D uQ2;
uniform sampler2D uQ3;
uniform vec4 uQHas;
uniform vec3 uBg;
uniform vec3 uL;
uniform float uShade;
varying vec2 vUv;
varying vec2 vMesh;
varying vec3 vN;
void main() {
	// Premultiplied texels: filtering never bleeds the black of transparent pixels into an edge.
	vec4 t = uHasMap > 0.5 ? texture2D(uMap, vUv) : vec4(uBg, 1.0);
	if (dot(uQHas, uQHas) > 0.0) {
		vec2 q = vMesh * 2.0;
		vec2 gx = dFdx(q);
		vec2 gy = dFdy(q);
		float east = step(1.0, q.x);
		float north = step(1.0, q.y);
		vec2 l = q - vec2(east, north);
		// Quarters: 0 north west, 1 north east, 2 south west, 3 south east.
		if (north > 0.5) {
			if (east < 0.5) { if (uQHas.x > 0.5) t = textureGrad(uQ0, l, gx, gy); }
			else { if (uQHas.y > 0.5) t = textureGrad(uQ1, l, gx, gy); }
		} else {
			if (east < 0.5) { if (uQHas.z > 0.5) t = textureGrad(uQ2, l, gx, gy); }
			else { if (uQHas.w > 0.5) t = textureGrad(uQ3, l, gx, gy); }
		}
	}
	vec3 c = t.rgb + uBg * (1.0 - t.a);
	float s = max(dot(normalize(vN), uL), 0.0) / uL.y;
	c *= mix(1.0, clamp(s, 0.0, 1.6), uShade);
	gl_FragColor = vec4(c, 1.0);
}`);

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** The source with every `#ifdef INDEX_OVERLAY` ... `#endif` block taken out. */
const withoutOverlay = (s: string) => s.replace(/#ifdef INDEX_OVERLAY\n[\s\S]*?#endif\n/g, "");

describe("terrain shaders", () => {
	it("without the zone index are byte for byte the shaders from before phase 4", () => {
		expect(lf(TERRAIN_VERT)).toBe(VERT_BEFORE);
		expect(lf(TERRAIN_FRAG)).toBe(FRAG_BEFORE);
		expect(sha(lf(TERRAIN_VERT))).toBe("235b5727a887db8487e0c2235fb127ba232f0e879c455cf156836d61b2c8c075");
		expect(sha(lf(TERRAIN_FRAG))).toBe("354622fe9ae5df582eb77c6813c553caae3b9c6aa17512b9075bda496720f33f");
		const plain = terrainShaders(false);
		expect(lf(plain.vertexShader)).toBe(VERT_BEFORE);
		expect(lf(plain.fragmentShader)).toBe(FRAG_BEFORE);
		expect(plain.defines).toEqual({});
	});

	it("with the index only add blocks under the define", () => {
		const on = terrainShaders(true);
		expect(on.defines).toEqual({ [INDEX_OVERLAY_DEFINE]: "" });
		expect(on.vertexShader).toBe(TERRAIN_VERT_INDEX);
		expect(on.fragmentShader).toBe(TERRAIN_FRAG_INDEX);
		expect(lf(TERRAIN_VERT_INDEX)).not.toBe(VERT_BEFORE);
		expect(lf(TERRAIN_FRAG_INDEX)).not.toBe(FRAG_BEFORE);
		expect(withoutOverlay(lf(TERRAIN_VERT_INDEX))).toBe(VERT_BEFORE);
		expect(withoutOverlay(lf(TERRAIN_FRAG_INDEX))).toBe(FRAG_BEFORE);
		expect(lf(TERRAIN_VERT_INDEX)).toContain("vMapPx = (modelMatrix * vec4(p, 1.0)).xz;");
		expect(lf(TERRAIN_FRAG_INDEX)).toContain("c = indexOverlay(c);\n#endif\n\tgl_FragColor = vec4(c, 1.0);");
	});

	it("the engine builds every terrain material with the plain pair, and Routes never sets an index", () => {
		const engine = readFileSync(fileURLToPath(new URL("./real-map-3d-engine.svelte.ts", import.meta.url)), "utf8");
		expect(engine).toMatch(/vertexShader: TERRAIN_VERT,\r?\n\t+fragmentShader: TERRAIN_FRAG,/);
		// The overlay pair is reached only through setIndexOverlay.
		expect(engine.match(/terrainShaders\(/g)).toHaveLength(1);
		const routes = readFileSync(fileURLToPath(new URL("./RoutesView.svelte", import.meta.url)), "utf8");
		expect(routes).not.toMatch(/setIndexOverlay|setIndexColors|setRings|onMapClick|onMapHover/);
	});

	it("insertBefore refuses an anchor that is missing or not unique", () => {
		expect(insertBefore("a b c", "b", "x")).toBe("a xb c");
		expect(() => insertBefore("a b c", "z", "x")).toThrow();
		expect(() => insertBefore("b b", "b", "x")).toThrow();
	});
});
