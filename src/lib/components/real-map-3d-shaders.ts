/**
 * The terrain shaders of the 3D map (real-map-3d-engine.svelte.ts), apart so a test can check
 * their source without three.js or a WebGL context.
 *
 * `TERRAIN_VERT` and `TERRAIN_FRAG` are the shaders Routes runs, byte for byte as they were before
 * the fishing highlight (checked by `real-map-3d-shaders.test.ts`). The fishing highlight
 * (docs/FISHING_ZONES_DESIGN.md section 3) is a second pair, `TERRAIN_VERT_INDEX` and
 * `TERRAIN_FRAG_INDEX`: the same text with blocks inserted under `#ifdef INDEX_OVERLAY`. A material
 * switches to that pair, with the define, only when the engine is given a zone index, so a map that
 * never gets one (Routes) never compiles anything else.
 */

export const TERRAIN_VERT = /* glsl */ `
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
}`;

// Flat ground keeps the tile's own colour exactly (shade = 1); slopes towards the light (north
// west, the map's own hillshade direction) brighten, slopes away darken. The nearest meshes take
// their colour from four z0 images, one per quarter, where each has arrived.
export const TERRAIN_FRAG = /* glsl */ `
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
}`;

export const INDEX_OVERLAY_DEFINE = "INDEX_OVERLAY";

/** `text` inserted before the one place `anchor` occurs; throws when it is not there exactly once. */
export function insertBefore(src: string, anchor: string, text: string): string {
	const at = src.indexOf(anchor);
	if (at < 0 || src.indexOf(anchor, at + 1) >= 0) throw new Error(`shader anchor not found once: ${anchor}`);
	return src.slice(0, at) + text + src.slice(at);
}

const ifdef = (body: string) => `#ifdef ${INDEX_OVERLAY_DEFINE}\n${body}#endif\n`;

/** The vertex shader passes the map px (scene x and z) on. */
export const TERRAIN_VERT_INDEX = insertBefore(
	insertBefore(TERRAIN_VERT, "void main() {", ifdef("varying vec2 vMapPx;\n")),
	"\tgl_Position",
	ifdef("\tvMapPx = (modelMatrix * vec4(p, 1.0)).xz;\n"),
);

/*
 * The zone highlight, after the shading, so hills keep their shading under the fill.
 *
 * uIndex: the quarter-resolution zone index (one byte per texel, R8, nearest, no mips).
 * uLut: 256 x 2 RGBA, row 0 the fill per zone index, row 1 the outline (alpha 0 = none).
 * uIndexInfo: index width and height in texels, map px per texel.
 * uLineWidth: half widths in device px of the outline and of the light casing under it.
 *
 * The four nearest index texels are looked up and blended bilinearly, which gives a smooth border
 * at any zoom though the index is a quarter of the map's resolution. Far out, the four texels are
 * taken a power of two apart (a coarser grid), so a border is still seen within the line width.
 * The outline is drawn around the heaviest of the four zones against the next: its distance to the
 * border, in device px, is the weight difference scaled by the grid step. Each side of a border
 * draws its own zone's outline, or the neighbour's when its own has none, so a line has its full
 * width against an unlit zone too. The top zone (uTopZone, the open zone; -1 for none) wins on
 * both sides of its border, as the open outline sits on top in 2D.
 */
const OVERLAY_FN = `uniform sampler2D uIndex;
uniform sampler2D uLut;
uniform vec3 uIndexInfo;
uniform vec2 uLineWidth;
uniform vec3 uCasing;
uniform float uTopZone;
varying vec2 vMapPx;
int zoneIndexAt(ivec2 p) {
	return int(texelFetch(uIndex, p, 0).r * 255.0 + 0.5);
}
vec4 lutAt(int zone, int row) {
	return texelFetch(uLut, ivec2(zone, row), 0);
}
vec3 indexOverlay(vec3 c) {
	// Map px per device px here; derivatives before any branch.
	float s = sqrt(max(length(dFdx(vMapPx)) * length(dFdy(vMapPx)), 1e-8));
	float k = exp2(max(0.0, ceil(log2(2.0 * (uLineWidth.y + 1.0) * s / uIndexInfo.z))));
	float g = k * uIndexInfo.z;
	vec2 t = (vMapPx / uIndexInfo.z - 0.5) / k;
	vec2 b = floor(t);
	vec2 f = t - b;
	ivec2 hi = ivec2(uIndexInfo.xy) - 1;
	ivec2 p0 = clamp(ivec2(b * k), ivec2(0), hi);
	ivec2 p1 = clamp(ivec2((b + 1.0) * k), ivec2(0), hi);
	int z0 = zoneIndexAt(p0);
	int z1 = zoneIndexAt(ivec2(p1.x, p0.y));
	int z2 = zoneIndexAt(ivec2(p0.x, p1.y));
	int z3 = zoneIndexAt(p1);
	float w0 = (1.0 - f.x) * (1.0 - f.y);
	float w1 = f.x * (1.0 - f.y);
	float w2 = (1.0 - f.x) * f.y;
	float w3 = f.x * f.y;
	vec4 l0 = lutAt(z0, 0);
	vec4 l1 = lutAt(z1, 0);
	vec4 l2 = lutAt(z2, 0);
	vec4 l3 = lutAt(z3, 0);
	vec4 fill = w0 * vec4(l0.rgb * l0.a, l0.a) + w1 * vec4(l1.rgb * l1.a, l1.a)
		+ w2 * vec4(l2.rgb * l2.a, l2.a) + w3 * vec4(l3.rgb * l3.a, l3.a);
	c = c * (1.0 - fill.a) + fill.rgb;
	// Each texel's zone, weighed by all four texels of that zone.
	float h0 = w0 + (z1 == z0 ? w1 : 0.0) + (z2 == z0 ? w2 : 0.0) + (z3 == z0 ? w3 : 0.0);
	float h1 = w1 + (z0 == z1 ? w0 : 0.0) + (z2 == z1 ? w2 : 0.0) + (z3 == z1 ? w3 : 0.0);
	float h2 = w2 + (z0 == z2 ? w0 : 0.0) + (z1 == z2 ? w1 : 0.0) + (z3 == z2 ? w3 : 0.0);
	float h3 = w3 + (z0 == z3 ? w0 : 0.0) + (z1 == z3 ? w1 : 0.0) + (z2 == z3 ? w2 : 0.0);
	int za = z0;
	float ha = h0;
	if (h1 > ha) { za = z1; ha = h1; }
	if (h2 > ha) { za = z2; ha = h2; }
	if (h3 > ha) { za = z3; ha = h3; }
	int zb = za;
	float hb = 0.0;
	if (z0 != za && h0 > hb) { zb = z0; hb = h0; }
	if (z1 != za && h1 > hb) { zb = z1; hb = h1; }
	if (z2 != za && h2 > hb) { zb = z2; hb = h2; }
	if (z3 != za && h3 > hb) { zb = z3; hb = h3; }
	float dist = (ha - hb) * 0.5 * g / s;
	vec4 la = lutAt(za, 1);
	vec4 lb = lutAt(zb, 1);
	vec4 line = la.a > 0.0 ? la : lb;
	if (float(zb) == uTopZone && lb.a > 0.0) line = lb;
	if (zb == za) line.a = 0.0;
	float casing = 1.0 - smoothstep(uLineWidth.y - 0.5, uLineWidth.y + 0.5, dist);
	float stroke = 1.0 - smoothstep(uLineWidth.x - 0.5, uLineWidth.x + 0.5, dist);
	c = mix(c, uCasing, casing * 0.9 * line.a);
	c = mix(c, line.rgb, stroke * line.a);
	return c;
}
`;

export const TERRAIN_FRAG_INDEX = insertBefore(
	insertBefore(TERRAIN_FRAG, "void main() {", ifdef(OVERLAY_FN)),
	"\tgl_FragColor = vec4(c, 1.0);",
	ifdef("\tc = indexOverlay(c);\n"),
);

/** The shader pair and defines for a terrain material, with or without the zone index. */
export function terrainShaders(index: boolean): { vertexShader: string; fragmentShader: string; defines: Record<string, string> } {
	return index
		? { vertexShader: TERRAIN_VERT_INDEX, fragmentShader: TERRAIN_FRAG_INDEX, defines: { [INDEX_OVERLAY_DEFINE]: "" } }
		: { vertexShader: TERRAIN_VERT, fragmentShader: TERRAIN_FRAG, defines: {} };
}

/*
 * The open sea past the world edge (owner, 2026-12-18): a flat frame at sea level around the tile
 * grid, so a wide or low view shows sea where the world ends instead of the parchment ground. Its
 * own material, never the terrain's: the terrain shaders above stay as they are.
 *
 * uSeaMap: a plain-sea tile of the map's own z1 level, repeated (uTile map px per repeat) and in
 * phase with the tile grid, so the grain runs on past the edge; mipmaps average it far out, as
 * the terrain's coarse levels do. Until it arrives, or when that tile is not plain sea, the flat
 * colour uSea. Like the terrain, the texel goes out as it is (no lighting: flat ground is shade 1
 * in the terrain shader too, and no colour-space step).
 */
export const SEA_VERT = /* glsl */ `
uniform float uTile;
varying vec2 vUv;
void main() {
	vUv = vec2(position.x / uTile, 1.0 - position.z / uTile);
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const SEA_FRAG = /* glsl */ `
uniform sampler2D uSeaMap;
uniform float uHasSeaMap;
uniform vec3 uSea;
varying vec2 vUv;
void main() {
	vec3 c = uHasSeaMap > 0.5 ? texture2D(uSeaMap, vUv).rgb : uSea;
	gl_FragColor = vec4(c, 1.0);
}`;
