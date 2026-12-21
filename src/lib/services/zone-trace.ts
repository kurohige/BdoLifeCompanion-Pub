/**
 * Zone polygons from a zone-index grid (docs/FISHING_ZONES_DESIGN.md section 2, step 5), and the
 * grid-side writers of the three binary files. Used only by `scripts/build_fishing_zones.mjs`
 * (Node strips the types), so this file must not import anything at run time.
 *
 * The method, TopoJSON style:
 * 1. Every border between two pixels of different zones (or a pixel and the outside of the frame)
 *    is a unit edge on the pixel-edge lattice. Edges are merged into straight runs.
 * 2. A lattice point where three or more edges meet is a node (three zones meet, or two zones
 *    touch only at a corner). Runs are chained into arcs from node to node; a border with no node
 *    on it is a closed arc. Each arc has one zone on its right and one on its left (y down, so a
 *    ring with its zone on the right runs clockwise on screen and has a positive signed area).
 * 3. Rings are built per zone from the arcs (forward where the zone is on the right, reversed where
 *    it is on the left) and split wherever they touch themselves at a node, so every ring is
 *    simple. **Connectivity: 4.** Two pixels of one zone that touch only at a corner are two
 *    polygons sharing that corner (trace.py's "sharpest right turn" rule gives the same rings);
 *    likewise a hole may touch its outer ring, or another hole, at one corner. Positive rings are
 *    outers, negative ones holes, each hole under the smallest outer of its zone that holds it.
 * 4. **Each arc is simplified once** (Douglas-Peucker, ends fixed at the nodes), and both zones
 *    beside it use that one result, so neighbours can never gap or overlap. Then a repair loop
 *    checks the result: no two segments cross or touch except at a shared node, no ring changes
 *    the sign of its area or collapses, and the order of the arcs around every node is kept. An
 *    arc that fails is simplified again at half the tolerance, then a quarter, then not at all
 *    (the exact staircase, which always passes). Arcs along the frame are never simplified.
 */

import type { ZoneBox, ZoneIndex, ZonePolygon, ZoneShape, ZoneSpans } from "$lib/models/fishing";

/** One zone index per map px, row 0 north. */
export interface ZoneGrid {
	width: number;
	height: number;
	data: Uint8Array;
}

/** The outside of the frame: never a zone, never output. */
const OUT = 256;
const OPEN = 0;
const LOOP = 1;
const CLOSED = 2;
/** Simplification levels: tolerance, half, quarter, exact. */
const EXACT = 3;

class IntList {
	a: Int32Array;
	n: number;
	constructor(capacity = 1024) {
		this.a = new Int32Array(Math.max(16, capacity));
		this.n = 0;
	}
	reserve(k: number): void {
		if (this.n + k <= this.a.length) return;
		let cap = this.a.length * 2;
		while (cap < this.n + k) cap *= 2;
		const b = new Int32Array(cap);
		b.set(this.a.subarray(0, this.n));
		this.a = b;
	}
	push(v: number): void {
		if (this.n === this.a.length) this.reserve(1);
		this.a[this.n++] = v;
	}
	push2(x: number, y: number): void {
		this.reserve(2);
		this.a[this.n++] = x;
		this.a[this.n++] = y;
	}
	view(): Int32Array {
		return this.a.subarray(0, this.n);
	}
}

/** 0 +x, 1 +y (south), 2 -x, 3 -y. A right turn from d is (d + 1) & 3. */
function dirOf(dx: number, dy: number): number {
	return dx > 0 ? 0 : dy > 0 ? 1 : dx < 0 ? 2 : 3;
}

// ---------------------------------------------------------------------------------------------
// 1-2. Runs, nodes and arcs
// ---------------------------------------------------------------------------------------------

/** The arc graph of a grid. Arc `a` has points `pts[2 * start[a]] ..` (`len[a]` points). */
export interface Topology {
	width: number;
	height: number;
	runs: number;
	nodes: number;
	arcs: number;
	pts: Int32Array;
	start: Int32Array;
	len: Int32Array;
	right: Int16Array;
	left: Int16Array;
	/** 0 open (two nodes), 1 loop (one node, the last point repeats the first), 2 closed (no node, not repeated). */
	shape: Uint8Array;
	/** Lattice id (y * (width + 1) + x) of the node at each end; -1 for a closed arc. */
	node0: Int32Array;
	node1: Int32Array;
	/** Twice the signed area contribution of the arc's points (closing segment included for a closed arc). */
	shoe: Float64Array;
	/** min x, min y, max x, max y per arc (4 entries each). */
	box: Int32Array;
	/** Per arc use (arc * 2 forward, arc * 2 + 1 reversed): the next use of the same zone's ring. */
	next: Int32Array;
	/** Per node: the arc ends there, `arc * 2 + (0 at its start | 1 at its end)`, in `nodeEnds[nodeOff[k] ..]`. */
	nodeOff: Int32Array;
	nodeEnds: Int32Array;
}

/** Horizontal and vertical runs, stride 6: ax, ay, bx, by, right zone, left zone (a before b). */
function extractRuns(grid: ZoneGrid): Int32Array {
	const { width: w, height: h, data } = grid;
	const out = new IntList(1 << 16);
	const push = (ax: number, ay: number, bx: number, by: number, r: number, l: number): void => {
		out.reserve(6);
		const a = out.a;
		let n = out.n;
		a[n++] = ax;
		a[n++] = ay;
		a[n++] = bx;
		a[n++] = by;
		a[n++] = r;
		a[n++] = l;
		out.n = n;
	};
	// Horizontal lattice line y, between row y - 1 (above) and row y (below). Going +x, the zone
	// on the right is the one below.
	for (let y = 0; y <= h; y++) {
		const up = (y - 1) * w;
		const dn = y * w;
		const hasUp = y > 0;
		const hasDn = y < h;
		let open = false;
		let x0 = 0;
		let pa = 0;
		let pb = 0;
		for (let x = 0; x < w; x++) {
			const a = hasUp ? data[up + x] : OUT;
			const b = hasDn ? data[dn + x] : OUT;
			if (a !== b) {
				if (open) {
					if (a === pa && b === pb) continue;
					push(x0, y, x, y, pb, pa);
				}
				open = true;
				x0 = x;
				pa = a;
				pb = b;
			} else if (open) {
				push(x0, y, x, y, pb, pa);
				open = false;
			}
		}
		if (open) push(x0, y, w, y, pb, pa);
	}
	// Vertical lattice line x, between column x - 1 (left) and column x (right). Going +y (south),
	// the zone on the right is the one on the left (west).
	const openY = new Int32Array(w + 1).fill(-1);
	const openR = new Int16Array(w + 1);
	const openL = new Int16Array(w + 1);
	for (let y = 0; y < h; y++) {
		const row = y * w;
		for (let x = 0; x <= w; x++) {
			const l = x > 0 ? data[row + x - 1] : OUT;
			const r = x < w ? data[row + x] : OUT;
			if (l !== r) {
				if (openY[x] >= 0) {
					if (openR[x] === l && openL[x] === r) continue;
					push(x, openY[x], x, y, openR[x], openL[x]);
				}
				openY[x] = y;
				openR[x] = l;
				openL[x] = r;
			} else if (openY[x] >= 0) {
				push(x, openY[x], x, y, openR[x], openL[x]);
				openY[x] = -1;
			}
		}
	}
	for (let x = 0; x <= w; x++) if (openY[x] >= 0) push(x, openY[x], x, h, openR[x], openL[x]);
	return out.view();
}

/** Indices 0..n-1 sorted by `keys` (stable, two 16-bit radix passes). */
function argsortU32(keys: Uint32Array): Uint32Array {
	const n = keys.length;
	let src = new Uint32Array(n);
	let dst = new Uint32Array(n);
	for (let i = 0; i < n; i++) src[i] = i;
	const count = new Uint32Array(65537);
	for (let shift = 0; shift < 32; shift += 16) {
		count.fill(0);
		for (let i = 0; i < n; i++) count[((keys[src[i]] >>> shift) & 0xffff) + 1]++;
		for (let k = 1; k <= 65536; k++) count[k] += count[k - 1];
		for (let i = 0; i < n; i++) {
			const d = (keys[src[i]] >>> shift) & 0xffff;
			dst[count[d]++] = src[i];
		}
		const t = src;
		src = dst;
		dst = t;
	}
	return src;
}

/** Builds the arc graph of a grid (steps 1 and 2) and links each zone's arc uses at the nodes. */
export function traceTopology(grid: ZoneGrid): Topology {
	const { width: w, height: h } = grid;
	if (w < 1 || h < 1 || w > 65535 || h > 65535 || (w + 1) * (h + 1) >= 2 ** 31) throw new Error(`zone-trace: grid ${w} x ${h} out of range`);
	if (grid.data.length !== w * h) throw new Error("zone-trace: grid data length differs from width x height");
	const runs = extractRuns(grid);
	const R = runs.length / 6;
	const E = 2 * R;
	const W1 = w + 1;
	// Run end e = run * 2 + (0 at a | 1 at b).
	const key = new Uint32Array(E);
	for (let r = 0; r < R; r++) {
		key[2 * r] = runs[6 * r + 1] * W1 + runs[6 * r];
		key[2 * r + 1] = runs[6 * r + 3] * W1 + runs[6 * r + 2];
	}
	const perm = argsortU32(key);
	const partner = new Int32Array(E).fill(-1);
	const isNode = new Uint8Array(E);
	const groups = new IntList();
	for (let i = 0; i < E; ) {
		const k = key[perm[i]];
		let j = i + 1;
		while (j < E && key[perm[j]] === k) j++;
		const size = j - i;
		if (size === 2) {
			partner[perm[i]] = perm[i + 1];
			partner[perm[i + 1]] = perm[i];
		} else if (size >= 3) {
			for (let t = i; t < j; t++) isNode[perm[t]] = 1;
			groups.push2(i, j);
		} else {
			throw new Error("zone-trace: a boundary run ends nowhere (internal error)");
		}
		i = j;
	}

	const X = (e: number): number => runs[6 * (e >> 1) + ((e & 1) === 0 ? 0 : 2)];
	const Y = (e: number): number => runs[6 * (e >> 1) + ((e & 1) === 0 ? 1 : 3)];
	const visited = new Uint8Array(R);
	const pts = new IntList(1 << 16);
	const aStart = new IntList();
	const aLen = new IntList();
	const aRight = new IntList();
	const aLeft = new IntList();
	const aShape = new IntList();
	const aN0 = new IntList();
	const aN1 = new IntList();
	const arcOfEnd = new Int32Array(E).fill(-1);

	const walk = (e0: number, fromNode: boolean): void => {
		const arc = aStart.n;
		const s = pts.n >> 1;
		const r0 = e0 >> 1;
		const fwd0 = (e0 & 1) === 0;
		const right = runs[6 * r0 + (fwd0 ? 4 : 5)];
		const left = runs[6 * r0 + (fwd0 ? 5 : 4)];
		pts.push2(X(e0), Y(e0));
		let e = e0;
		let endEnd = -1;
		for (;;) {
			const r = e >> 1;
			visited[r] = 1;
			if (runs[6 * r + ((e & 1) === 0 ? 4 : 5)] !== right) throw new Error("zone-trace: arc changes zones (internal error)");
			const o = e ^ 1;
			pts.push2(X(o), Y(o));
			if (isNode[o]) {
				endEnd = o;
				break;
			}
			e = partner[o];
			if (!fromNode && e === e0) {
				pts.n -= 2;
				break;
			}
		}
		aStart.push(s);
		aLen.push((pts.n >> 1) - s);
		aRight.push(right);
		aLeft.push(left);
		if (fromNode) {
			aShape.push(key[e0] === key[endEnd] ? LOOP : OPEN);
			aN0.push(key[e0]);
			aN1.push(key[endEnd]);
			arcOfEnd[e0] = arc * 2;
			arcOfEnd[endEnd] = arc * 2 + 1;
		} else {
			aShape.push(CLOSED);
			aN0.push(-1);
			aN1.push(-1);
		}
	};
	for (let g = 0; g < groups.n; g += 2) {
		for (let t = groups.a[g]; t < groups.a[g + 1]; t++) {
			const e = perm[t];
			if (!visited[e >> 1]) walk(e, true);
		}
	}
	for (let r = 0; r < R; r++) if (!visited[r]) walk(2 * r, false);

	const A = aStart.n;
	const P = pts.view();
	const start = aStart.view();
	const len = aLen.view();
	const shape = Uint8Array.from(aShape.view());
	const shoe = new Float64Array(A);
	const box = new Int32Array(4 * A);
	for (let a = 0; a < A; a++) {
		const s = start[a];
		const n = len[a];
		let sum = 0;
		let x0 = Infinity;
		let y0 = Infinity;
		let x1 = -Infinity;
		let y1 = -Infinity;
		for (let k = 0; k < n; k++) {
			const x = P[2 * (s + k)];
			const y = P[2 * (s + k) + 1];
			if (x < x0) x0 = x;
			if (y < y0) y0 = y;
			if (x > x1) x1 = x;
			if (y > y1) y1 = y;
			if (k + 1 < n) sum += x * P[2 * (s + k + 1) + 1] - P[2 * (s + k + 1)] * y;
		}
		if (shape[a] === CLOSED) sum += P[2 * (s + n - 1)] * P[2 * s + 1] - P[2 * s] * P[2 * (s + n - 1) + 1];
		shoe[a] = sum;
		box.set([x0, y0, x1, y1], 4 * a);
	}

	// Link the uses at the nodes: for each zone, an incoming use continues with the outgoing use of
	// the same zone; at a corner-only touch (two choices) the sharpest right turn wins.
	const next = new Int32Array(2 * A).fill(-1);
	for (let a = 0; a < A; a++) {
		if (shape[a] === CLOSED) {
			next[2 * a] = 2 * a;
			next[2 * a + 1] = 2 * a + 1;
		}
	}
	const nodeCount = groups.n / 2;
	const nodeOff = new Int32Array(nodeCount + 1);
	const nodeEnds = new Int32Array(groups.n === 0 ? 0 : E);
	let ne = 0;
	const outUse: number[] = [];
	const outZone: number[] = [];
	const outDir: number[] = [];
	const inUse: number[] = [];
	const inZone: number[] = [];
	const inDir: number[] = [];
	for (let g = 0; g < nodeCount; g++) {
		nodeOff[g] = ne;
		outUse.length = outZone.length = outDir.length = inUse.length = inZone.length = inDir.length = 0;
		for (let t = groups.a[2 * g]; t < groups.a[2 * g + 1]; t++) {
			const ae = arcOfEnd[perm[t]];
			nodeEnds[ne++] = ae;
			const a = ae >> 1;
			const s = start[a];
			const n = len[a];
			if ((ae & 1) === 0) {
				const d = dirOf(P[2 * (s + 1)] - P[2 * s], P[2 * (s + 1) + 1] - P[2 * s + 1]);
				outUse.push(2 * a);
				outZone.push(aRight.a[a]);
				outDir.push(d);
				inUse.push(2 * a + 1);
				inZone.push(aLeft.a[a]);
				inDir.push((d + 2) & 3);
			} else {
				const d = dirOf(P[2 * (s + n - 1)] - P[2 * (s + n - 2)], P[2 * (s + n - 1) + 1] - P[2 * (s + n - 2) + 1]);
				inUse.push(2 * a);
				inZone.push(aRight.a[a]);
				inDir.push(d);
				outUse.push(2 * a + 1);
				outZone.push(aLeft.a[a]);
				outDir.push((d + 2) & 3);
			}
		}
		for (let i = 0; i < inUse.length; i++) {
			const pref = [(inDir[i] + 1) & 3, inDir[i], (inDir[i] + 3) & 3];
			let best = -1;
			let bestRank = 9;
			for (let o = 0; o < outUse.length; o++) {
				if (outZone[o] !== inZone[i]) continue;
				const rank = pref.indexOf(outDir[o]);
				const rk = rank < 0 ? 8 : rank;
				if (rk < bestRank) {
					bestRank = rk;
					best = o;
				}
			}
			if (best < 0) throw new Error("zone-trace: a ring has no way on at a node (internal error)");
			next[inUse[i]] = outUse[best];
		}
	}
	nodeOff[nodeCount] = ne;

	return {
		width: w,
		height: h,
		runs: R,
		nodes: nodeCount,
		arcs: A,
		pts: P,
		start,
		len,
		right: Int16Array.from(aRight.view()),
		left: Int16Array.from(aLeft.view()),
		shape,
		node0: aN0.view(),
		node1: aN1.view(),
		shoe,
		box,
		next,
		nodeOff,
		nodeEnds: nodeEnds.subarray(0, ne),
	};
}

// ---------------------------------------------------------------------------------------------
// 3. Rings and polygons
// ---------------------------------------------------------------------------------------------

/** A ring as a cycle of arc uses (all with `zone` on the right). `area2` is twice its signed area. */
export interface TopoRing {
	zone: number;
	uses: Int32Array;
	area2: number;
}

export interface TopoPolygon {
	zone: number;
	outer: TopoRing;
	holes: TopoRing[];
}

function useZone(t: Topology, u: number): number {
	return (u & 1) === 0 ? t.right[u >> 1] : t.left[u >> 1];
}
function useStartNode(t: Topology, u: number): number {
	return (u & 1) === 0 ? t.node0[u >> 1] : t.node1[u >> 1];
}

/** The first two points of an arc use, in its direction: x0, y0, x1, y1. */
function useFirstSegment(t: Topology, u: number): [number, number, number, number] {
	const a = u >> 1;
	const s = t.start[a];
	const n = t.len[a];
	const i = (u & 1) === 0 ? s : s + n - 1;
	const j = (u & 1) === 0 ? s + 1 : s + n - 2;
	return [t.pts[2 * i], t.pts[2 * i + 1], t.pts[2 * j], t.pts[2 * j + 1]];
}

/** Flat x, y of a ring from per-arc point lists (the staircase or a simplified set). */
function ringCoords(
	uses: Int32Array,
	shape: Uint8Array,
	P: Int32Array,
	start: Int32Array,
	len: Int32Array,
): Int32Array {
	let total = 0;
	for (const u of uses) total += shape[u >> 1] === CLOSED ? len[u >> 1] : len[u >> 1] - 1;
	const out = new Int32Array(2 * total);
	let o = 0;
	for (const u of uses) {
		const a = u >> 1;
		const s = start[a];
		const n = len[a];
		const closed = shape[a] === CLOSED;
		if ((u & 1) === 0) {
			const last = closed ? n - 1 : n - 2;
			for (let k = 0; k <= last; k++) {
				out[o++] = P[2 * (s + k)];
				out[o++] = P[2 * (s + k) + 1];
			}
		} else {
			const last = closed ? 0 : 1;
			for (let k = n - 1; k >= last; k--) {
				out[o++] = P[2 * (s + k)];
				out[o++] = P[2 * (s + k) + 1];
			}
		}
	}
	return out;
}

/** Even-odd point in ring; `py` must not be an integer (no vertex on the ray). */
function insideRing(ring: ArrayLike<number>, px: number, py: number): boolean {
	let inside = false;
	const n = ring.length >> 1;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		const xi = ring[2 * i];
		const yi = ring[2 * i + 1];
		const xj = ring[2 * j];
		const yj = ring[2 * j + 1];
		if (yi > py !== yj > py && px < xi + ((py - yi) * (xj - xi)) / (yj - yi)) inside = !inside;
	}
	return inside;
}

function ringBox(ring: ArrayLike<number>): ZoneBox {
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (let k = 0; k < ring.length; k += 2) {
		if (ring[k] < x0) x0 = ring[k];
		if (ring[k] > x1) x1 = ring[k];
		if (ring[k + 1] < y0) y0 = ring[k + 1];
		if (ring[k + 1] > y1) y1 = ring[k + 1];
	}
	return [x0, y0, x1, y1];
}

/**
 * The polygons of every zone `include` accepts (step 3): rings per zone, split where they touch
 * themselves, outers and holes, each hole under the smallest outer of its zone that holds it.
 */
export function topologyPolygons(t: Topology, include: (zone: number) => boolean = () => true): TopoPolygon[] {
	const seen = new Uint8Array(2 * t.arcs);
	const rings: TopoRing[] = [];
	const cycle: number[] = [];
	const stack: number[] = [];
	const at = new Map<number, number>();
	for (let u0 = 0; u0 < 2 * t.arcs; u0++) {
		if (seen[u0]) continue;
		const zone = useZone(t, u0);
		if (zone === OUT || !include(zone)) continue;
		cycle.length = 0;
		let u = u0;
		do {
			if (seen[u]) throw new Error("zone-trace: rings overlap (internal error)");
			seen[u] = 1;
			cycle.push(u);
			u = t.next[u];
			if (u < 0) throw new Error("zone-trace: an open ring (internal error)");
		} while (u !== u0);
		// Split at nodes the cycle passes twice: each loop between two passes is a ring of its own.
		stack.length = 0;
		at.clear();
		const emit = (uses: number[]): void => {
			let area2 = 0;
			for (const v of uses) area2 += (v & 1) === 0 ? t.shoe[v >> 1] : -t.shoe[v >> 1];
			rings.push({ zone, uses: Int32Array.from(uses), area2 });
		};
		for (const v of cycle) {
			const s = useStartNode(t, v);
			if (s >= 0) {
				const p = at.get(s);
				if (p !== undefined) {
					const loop = stack.splice(p);
					for (const w of loop) at.delete(useStartNode(t, w));
					emit(loop);
				}
				at.set(s, stack.length);
			}
			stack.push(v);
		}
		if (stack.length) emit(stack.slice());
	}
	const byZone = new Map<number, { outers: TopoRing[]; holes: TopoRing[] }>();
	for (const r of rings) {
		if (r.area2 === 0) throw new Error("zone-trace: a ring without area (internal error)");
		let z = byZone.get(r.zone);
		if (!z) {
			z = { outers: [], holes: [] };
			byZone.set(r.zone, z);
		}
		(r.area2 > 0 ? z.outers : z.holes).push(r);
	}
	const polys: TopoPolygon[] = [];
	for (const zone of [...byZone.keys()].sort((a, b) => a - b)) {
		const { outers, holes } = byZone.get(zone)!;
		outers.sort((a, b) => b.area2 - a.area2);
		const out: TopoPolygon[] = outers.map((outer) => ({ zone, outer, holes: [] }));
		if (out.length === 1) {
			out[0].holes.push(...holes);
		} else if (holes.length) {
			const coords = outers.map((o) => ringCoords(o.uses, t.shape, t.pts, t.start, t.len));
			const boxes = coords.map(ringBox);
			for (const hole of holes) {
				// A point just inside a zone pixel beside the hole's first unit edge (the zone is on the right).
				const c = useFirstSegment(t, hole.uses[0]);
				const d = dirOf(c[2] - c[0], c[3] - c[1]);
				const ux = [1, 0, -1, 0][d];
				const uy = [0, 1, 0, -1][d];
				const px = c[0] + 0.5 * ux - 0.25 * uy;
				const py = c[1] + 0.5 * uy + 0.25 * ux;
				let best = -1;
				for (let k = 0; k < outers.length; k++) {
					const b = boxes[k];
					if (px < b[0] || px > b[2] || py < b[1] || py > b[3]) continue;
					if (!insideRing(coords[k], px, py)) continue;
					if (best < 0 || outers[k].area2 < outers[best].area2) best = k;
				}
				if (best < 0) throw new Error("zone-trace: a hole outside every outer ring (internal error)");
				out[best].holes.push(hole);
			}
		}
		polys.push(...out);
	}
	return polys;
}

// ---------------------------------------------------------------------------------------------
// 4. Shared-arc simplification with a repair loop
// ---------------------------------------------------------------------------------------------

/** Simplified points per arc (only arcs that border a drawn zone are filled in). */
export interface SimplifiedArcs {
	pts: Int32Array;
	start: Int32Array;
	len: Int32Array;
	/** 0 = the tolerance, 1 = half, 2 = a quarter, 3 = exact. */
	level: Uint8Array;
	rounds: number;
}

/** Marks the points Douglas-Peucker keeps between `a` and `b` (both kept by the caller). */
function dp(P: Int32Array, a: number, b: number, tol2: number, keep: Uint8Array, force: boolean): void {
	const stack = [a, b];
	let first = true;
	while (stack.length) {
		const j = stack.pop()!;
		const i = stack.pop()!;
		if (j <= i + 1) {
			first = false;
			continue;
		}
		const ax = P[2 * i];
		const ay = P[2 * i + 1];
		const vx = P[2 * j] - ax;
		const vy = P[2 * j + 1] - ay;
		const l2 = vx * vx + vy * vy;
		let best = -1;
		let bestD = -1;
		for (let k = i + 1; k < j; k++) {
			const dx = P[2 * k] - ax;
			const dy = P[2 * k + 1] - ay;
			let d: number;
			if (l2 > 0) {
				const c = vx * dy - vy * dx;
				d = (c * c) / l2;
			} else d = dx * dx + dy * dy;
			if (d > bestD) {
				bestD = d;
				best = k;
			}
		}
		if (bestD > tol2 || (force && first)) {
			keep[best] = 1;
			stack.push(i, best, best, j);
		}
		first = false;
	}
}

/** Kept points of one arc at a tolerance, appended to `out` (x, y pairs). Returns the count. */
function simplifyArc(t: Topology, a: number, tol: number, out: IntList): number {
	const s = t.start[a];
	const n = t.len[a];
	const src = t.pts.subarray(2 * s, 2 * (s + n));
	if (tol <= 0 || n <= 2) {
		out.reserve(2 * n);
		for (let k = 0; k < 2 * n; k++) out.a[out.n++] = src[k];
		return n;
	}
	const tol2 = tol * tol;
	if (t.shape[a] === OPEN) {
		const keep = new Uint8Array(n);
		keep[0] = keep[n - 1] = 1;
		dp(src, 0, n - 1, tol2, keep, false);
		let c = 0;
		for (let k = 0; k < n; k++) {
			if (keep[k]) {
				out.push2(src[2 * k], src[2 * k + 1]);
				c++;
			}
		}
		return c;
	}
	// Loop or closed: anchor at point 0 (the node of a loop), split at the point farthest from it,
	// and keep the farthest point of each half whatever the tolerance, so a ring keeps at least 4.
	const m = t.shape[a] === LOOP ? n - 1 : n;
	const Q = new Int32Array(2 * (m + 1));
	Q.set(src.subarray(0, 2 * m));
	Q[2 * m] = src[0];
	Q[2 * m + 1] = src[1];
	let f = 1;
	let fd = -1;
	for (let k = 1; k < m; k++) {
		const dx = Q[2 * k] - Q[0];
		const dy = Q[2 * k + 1] - Q[1];
		const d = dx * dx + dy * dy;
		if (d > fd) {
			fd = d;
			f = k;
		}
	}
	const keep = new Uint8Array(m + 1);
	keep[0] = keep[f] = keep[m] = 1;
	dp(Q, 0, f, tol2, keep, true);
	dp(Q, f, m, tol2, keep, true);
	let c = 0;
	const last = t.shape[a] === LOOP ? m : m - 1;
	for (let k = 0; k <= last; k++) {
		if (keep[k]) {
			out.push2(Q[2 * k], Q[2 * k + 1]);
			c++;
		}
	}
	return c;
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
	const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
	return v > 0 ? 1 : v < 0 ? -1 : 0;
}
function onSegment(ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean {
	return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(ay, by) <= py && py <= Math.max(ay, by);
}

/**
 * True when two segments meet anywhere but at one shared end point: crossing, touching, overlapping,
 * or folding back along each other from a shared point. Exact on integer coordinates.
 */
export function segmentsConflict(
	a1x: number,
	a1y: number,
	a2x: number,
	a2y: number,
	b1x: number,
	b1y: number,
	b2x: number,
	b2y: number,
): boolean {
	const s1 = (a1x === b1x && a1y === b1y) || (a1x === b2x && a1y === b2y);
	const s2 = (a2x === b1x && a2y === b1y) || (a2x === b2x && a2y === b2y);
	if (s1 && s2) return true;
	if (s1 || s2) {
		const cx = s1 ? a1x : a2x;
		const cy = s1 ? a1y : a2y;
		const ux = s1 ? a2x : a1x;
		const uy = s1 ? a2y : a1y;
		const bShared1 = b1x === cx && b1y === cy;
		const vx = bShared1 ? b2x : b1x;
		const vy = bShared1 ? b2y : b1y;
		if (orient(cx, cy, ux, uy, vx, vy) !== 0) return false;
		return (ux - cx) * (vx - cx) + (uy - cy) * (vy - cy) > 0;
	}
	const o1 = orient(a1x, a1y, a2x, a2y, b1x, b1y);
	const o2 = orient(a1x, a1y, a2x, a2y, b2x, b2y);
	const o3 = orient(b1x, b1y, b2x, b2y, a1x, a1y);
	const o4 = orient(b1x, b1y, b2x, b2y, a2x, a2y);
	if (o1 !== o2 && o3 !== o4) return true;
	if (o1 === 0 && onSegment(a1x, a1y, a2x, a2y, b1x, b1y)) return true;
	if (o2 === 0 && onSegment(a1x, a1y, a2x, a2y, b2x, b2y)) return true;
	if (o3 === 0 && onSegment(b1x, b1y, b2x, b2y, a1x, a1y)) return true;
	if (o4 === 0 && onSegment(b1x, b1y, b2x, b2y, a2x, a2y)) return true;
	return false;
}

const CELL = 64;

/**
 * Calls `hit(i, j)` for every pair of segments (stride 4 in `seg`) that conflict and that
 * `consider(i, j)` accepts, using a uniform grid of 64 px cells. A pair may be reported more than once.
 */
function forConflicts(
	seg: Int32Array,
	consider: (i: number, j: number) => boolean,
	hit: (i: number, j: number) => void,
): void {
	const n = seg.length >> 2;
	const cells = new Map<number, number[]>();
	const COLS = 2048;
	for (let i = 0; i < n; i++) {
		const cx0 = Math.floor(Math.min(seg[4 * i], seg[4 * i + 2]) / CELL);
		const cx1 = Math.floor(Math.max(seg[4 * i], seg[4 * i + 2]) / CELL);
		const cy0 = Math.floor(Math.min(seg[4 * i + 1], seg[4 * i + 3]) / CELL);
		const cy1 = Math.floor(Math.max(seg[4 * i + 1], seg[4 * i + 3]) / CELL);
		for (let cy = cy0; cy <= cy1; cy++) {
			for (let cx = cx0; cx <= cx1; cx++) {
				const k = cy * COLS + cx;
				const list = cells.get(k);
				if (list) list.push(i);
				else cells.set(k, [i]);
			}
		}
	}
	for (const list of cells.values()) {
		for (let p = 0; p < list.length; p++) {
			const i = list[p];
			for (let q = p + 1; q < list.length; q++) {
				const j = list[q];
				if (!consider(i, j)) continue;
				if (
					segmentsConflict(
						seg[4 * i],
						seg[4 * i + 1],
						seg[4 * i + 2],
						seg[4 * i + 3],
						seg[4 * j],
						seg[4 * j + 1],
						seg[4 * j + 2],
						seg[4 * j + 3],
					)
				) {
					hit(i, j);
				}
			}
		}
	}
}

/**
 * Simplifies every arc that borders a drawn zone once, at `tolerance` map px, then repairs: arcs in
 * a conflict are redone at a lower level until nothing conflicts (step 4).
 */
export function simplifyTopology(t: Topology, polys: readonly TopoPolygon[], tolerance: number): SimplifiedArcs {
	const A = t.arcs;
	const relevant = new Uint8Array(A);
	for (const p of polys) for (const r of [p.outer, ...p.holes]) for (const u of r.uses) relevant[u >> 1] = 1;
	const level = new Uint8Array(A);
	for (let a = 0; a < A; a++) {
		if (tolerance <= 0 || t.right[a] === OUT || t.left[a] === OUT) level[a] = EXACT;
	}
	const tolAt = (l: number): number => (l >= EXACT ? 0 : tolerance / (1 << l));
	const pool = new IntList(1 << 14);
	const sStart = new Int32Array(A);
	const sLen = new Int32Array(A);
	const redo = (a: number): void => {
		sStart[a] = pool.n >> 1;
		sLen[a] = simplifyArc(t, a, tolAt(level[a]), pool);
	};
	for (let a = 0; a < A; a++) if (relevant[a]) redo(a);

	const rings = polys.flatMap((p) => [p.outer, ...p.holes]);
	let changed: Uint8Array | null = null;
	let rounds = 0;
	for (;;) {
		rounds++;
		const P = pool.view();
		const conflict = new Uint8Array(A);
		// (a) segments
		const segs = new IntList(1 << 14);
		const segArc = new IntList(1 << 12);
		for (let a = 0; a < A; a++) {
			if (!relevant[a]) continue;
			const s = sStart[a];
			const k = sLen[a];
			const count = t.shape[a] === CLOSED ? k : k - 1;
			for (let j = 0; j < count; j++) {
				const j2 = (j + 1) % k;
				segs.push2(P[2 * (s + j)], P[2 * (s + j) + 1]);
				segs.push2(P[2 * (s + j2)], P[2 * (s + j2) + 1]);
				segArc.push(a);
			}
		}
		const sa = segArc.view();
		const ch = changed;
		forConflicts(
			segs.view(),
			(i, j) => ch === null || ch[sa[i]] === 1 || ch[sa[j]] === 1,
			(i, j) => {
				conflict[sa[i]] = 1;
				conflict[sa[j]] = 1;
			},
		);
		// (b) every ring keeps the sign of its area
		const sShoe = new Float64Array(A);
		for (let a = 0; a < A; a++) {
			if (!relevant[a]) continue;
			const s = sStart[a];
			const k = sLen[a];
			let sum = 0;
			for (let j = 0; j + 1 < k; j++) sum += P[2 * (s + j)] * P[2 * (s + j + 1) + 1] - P[2 * (s + j + 1)] * P[2 * (s + j) + 1];
			if (t.shape[a] === CLOSED) sum += P[2 * (s + k - 1)] * P[2 * s + 1] - P[2 * s] * P[2 * (s + k - 1) + 1];
			sShoe[a] = sum;
		}
		for (const r of rings) {
			let s2 = 0;
			for (const u of r.uses) s2 += (u & 1) === 0 ? sShoe[u >> 1] : -sShoe[u >> 1];
			if (s2 === 0 || Math.sign(s2) !== Math.sign(r.area2)) for (const u of r.uses) conflict[u >> 1] = 1;
		}
		// (c) the order of the arcs around each node
		for (let g = 0; g < t.nodes; g++) {
			const ends: { dir: number; ang: number; arc: number }[] = [];
			for (let q = t.nodeOff[g]; q < t.nodeOff[g + 1]; q++) {
				const ae = t.nodeEnds[q];
				const a = ae >> 1;
				if (!relevant[a]) continue;
				const s0 = t.start[a];
				const n0 = t.len[a];
				const s = sStart[a];
				const k = sLen[a];
				let dir: number;
				let vx: number;
				let vy: number;
				if ((ae & 1) === 0) {
					dir = dirOf(t.pts[2 * (s0 + 1)] - t.pts[2 * s0], t.pts[2 * (s0 + 1) + 1] - t.pts[2 * s0 + 1]);
					vx = P[2 * (s + 1)] - P[2 * s];
					vy = P[2 * (s + 1) + 1] - P[2 * s + 1];
				} else {
					dir = dirOf(
						t.pts[2 * (s0 + n0 - 2)] - t.pts[2 * (s0 + n0 - 1)],
						t.pts[2 * (s0 + n0 - 2) + 1] - t.pts[2 * (s0 + n0 - 1) + 1],
					);
					vx = P[2 * (s + k - 2)] - P[2 * (s + k - 1)];
					vy = P[2 * (s + k - 2) + 1] - P[2 * (s + k - 1) + 1];
				}
				let ang = Math.atan2(vy, vx);
				if (ang < 0) ang += 2 * Math.PI;
				ends.push({ dir, ang, arc: a });
			}
			if (ends.length < 3) continue;
			ends.sort((p, q) => p.dir - q.dir);
			let descents = 0;
			for (let k = 0; k < ends.length; k++) {
				const nx = ends[(k + 1) % ends.length].ang;
				if (nx < ends[k].ang) descents++;
				else if (nx === ends[k].ang) descents += 2;
			}
			if (descents !== 1) for (const e of ends) conflict[e.arc] = 1;
		}
		// lower the failing arcs one level and go again
		let any = false;
		let lowered = false;
		const nowChanged = new Uint8Array(A);
		for (let a = 0; a < A; a++) {
			if (!conflict[a]) continue;
			any = true;
			if (level[a] < EXACT) {
				level[a]++;
				redo(a);
				nowChanged[a] = 1;
				lowered = true;
			}
		}
		if (!any) break;
		if (!lowered) throw new Error("zone-trace: the exact borders conflict (internal error)");
		changed = nowChanged;
	}
	return { pts: pool.view(), start: sStart, len: sLen, level, rounds };
}

// ---------------------------------------------------------------------------------------------
// The whole step, labels and statistics
// ---------------------------------------------------------------------------------------------

/** Twice the signed area of a flat ring (positive = clockwise on screen, y down). */
export function ringArea2(ring: ArrayLike<number>): number {
	let s = 0;
	const n = ring.length >> 1;
	for (let i = 0, j = n - 1; i < n; j = i++) s += ring[2 * j] * ring[2 * i + 1] - ring[2 * i] * ring[2 * j + 1];
	return s;
}

export interface TraceOptions {
	/** Douglas-Peucker tolerance in map px; 0 = the exact staircase. */
	tolerance: number;
	/** Zones that get polygons (water); default every zone. */
	include?: (zone: number) => boolean;
	/** Length of the returned lists; default the highest zone index in the grid + 1. */
	zoneCount?: number;
	/** Label point precision in map px; default 1. */
	labelPrecision?: number;
}

export interface TraceStats {
	runs: number;
	nodes: number;
	arcs: number;
	rings: number;
	polygons: number;
	/** Points of the drawn rings before and after simplification. */
	exactPoints: number;
	keptPoints: number;
	/** Arcs that border a drawn zone, by their final level (tolerance, half, quarter, exact). */
	levels: [number, number, number, number];
	rounds: number;
}

export interface TraceResult {
	/** Per zone index; empty for zones not included or absent. */
	shapes: ZoneShape[];
	/** The pole of inaccessibility of the zone's largest polygon; null without polygons. */
	labels: ([number, number] | null)[];
	stats: TraceStats;
}

/** Steps 1 to 4 and the label points: the polygons the build writes to `zone-polygons.bin`. */
export function traceZones(grid: ZoneGrid, opts: TraceOptions): TraceResult {
	const include = opts.include ?? (() => true);
	const t = traceTopology(grid);
	const polys = topologyPolygons(t, include);
	const s = simplifyTopology(t, polys, opts.tolerance);
	let maxZone = -1;
	for (let a = 0; a < t.arcs; a++) {
		if (t.right[a] !== OUT) maxZone = Math.max(maxZone, t.right[a]);
		if (t.left[a] !== OUT) maxZone = Math.max(maxZone, t.left[a]);
	}
	const zoneCount = opts.zoneCount ?? maxZone + 1;
	const shapes: ZoneShape[] = Array.from({ length: zoneCount }, () => []);
	const largest: (ZonePolygon | null)[] = Array.from({ length: zoneCount }, () => null);
	const largestArea: number[] = new Array(zoneCount).fill(0);
	let exactPoints = 0;
	let keptPoints = 0;
	let rings = 0;
	for (const p of polys) {
		if (p.zone >= zoneCount) throw new Error(`zone-trace: zone ${p.zone} past zoneCount ${zoneCount}`);
		const poly: ZonePolygon = [p.outer, ...p.holes].map((r) => {
			const c = ringCoords(r.uses, t.shape, s.pts, s.start, s.len);
			exactPoints += ringCoords(r.uses, t.shape, t.pts, t.start, t.len).length >> 1;
			keptPoints += c.length >> 1;
			rings++;
			return Uint16Array.from(c);
		});
		shapes[p.zone].push(poly);
		if (p.outer.area2 > largestArea[p.zone]) {
			largestArea[p.zone] = p.outer.area2;
			largest[p.zone] = poly;
		}
	}
	const levels: [number, number, number, number] = [0, 0, 0, 0];
	const counted = new Uint8Array(t.arcs);
	for (const p of polys) {
		for (const r of [p.outer, ...p.holes]) {
			for (const u of r.uses) {
				if (counted[u >> 1]) continue;
				counted[u >> 1] = 1;
				levels[s.level[u >> 1]]++;
			}
		}
	}
	const labels = largest.map((poly) => (poly ? labelPoint(poly, opts.labelPrecision ?? 1) : null));
	return {
		shapes,
		labels,
		stats: {
			runs: t.runs,
			nodes: t.nodes,
			arcs: t.arcs,
			rings,
			polygons: polys.length,
			exactPoints,
			keptPoints,
			levels,
			rounds: s.rounds,
		},
	};
}

/** Signed distance from a point to a polygon's border: positive inside (even-odd over all rings). */
function signedDistance(poly: ZonePolygon, px: number, py: number): number {
	let inside = false;
	let min = Infinity;
	for (const ring of poly) {
		const n = ring.length >> 1;
		for (let i = 0, j = n - 1; i < n; j = i++) {
			const ax = ring[2 * j];
			const ay = ring[2 * j + 1];
			const bx = ring[2 * i];
			const by = ring[2 * i + 1];
			if (by > py !== ay > py && px < ((ax - bx) * (py - by)) / (ay - by) + bx) inside = !inside;
			let dx = bx - ax;
			let dy = by - ay;
			let x = ax;
			let y = ay;
			if (dx !== 0 || dy !== 0) {
				const k = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy);
				if (k > 1) {
					x = bx;
					y = by;
				} else if (k > 0) {
					x += dx * k;
					y += dy * k;
				}
			}
			dx = px - x;
			dy = py - y;
			const d = dx * dx + dy * dy;
			if (d < min) min = d;
		}
	}
	return (inside ? 1 : -1) * Math.sqrt(min);
}

/**
 * The pole of inaccessibility of a polygon (outer ring and holes): the inside point farthest from
 * every edge, to within `precision` map px (the "polylabel" method).
 */
export function labelPoint(poly: ZonePolygon, precision = 1): [number, number] {
	const [x0, y0, x1, y1] = ringBox(poly[0]);
	const size = Math.min(x1 - x0, y1 - y0);
	if (!(size > 0)) return [x0, y0];
	type Cell = { x: number; y: number; h: number; d: number; max: number };
	const cell = (x: number, y: number, h: number): Cell => {
		const d = signedDistance(poly, x, y);
		return { x, y, h, d, max: d + h * Math.SQRT2 };
	};
	// a max-heap on `max`
	const heap: Cell[] = [];
	const push = (c: Cell): void => {
		heap.push(c);
		let i = heap.length - 1;
		while (i > 0) {
			const p = (i - 1) >> 1;
			if (heap[p].max >= heap[i].max) break;
			[heap[p], heap[i]] = [heap[i], heap[p]];
			i = p;
		}
	};
	const pop = (): Cell => {
		const top = heap[0];
		const last = heap.pop()!;
		if (heap.length) {
			heap[0] = last;
			let i = 0;
			for (;;) {
				const l = 2 * i + 1;
				const r = l + 1;
				let m = i;
				if (l < heap.length && heap[l].max > heap[m].max) m = l;
				if (r < heap.length && heap[r].max > heap[m].max) m = r;
				if (m === i) break;
				[heap[m], heap[i]] = [heap[i], heap[m]];
				i = m;
			}
		}
		return top;
	};
	const h = size / 2;
	for (let x = x0; x < x1; x += size) for (let y = y0; y < y1; y += size) push(cell(x + h, y + h, h));
	// start from the centroid of the outer ring when it is inside, else the box centre
	const ring = poly[0];
	let cx = 0;
	let cy = 0;
	let a2 = 0;
	const n = ring.length >> 1;
	for (let i = 0, j = n - 1; i < n; j = i++) {
		const f = ring[2 * j] * ring[2 * i + 1] - ring[2 * i] * ring[2 * j + 1];
		cx += (ring[2 * j] + ring[2 * i]) * f;
		cy += (ring[2 * j + 1] + ring[2 * i + 1]) * f;
		a2 += f;
	}
	let best = a2 !== 0 ? cell(cx / (3 * a2), cy / (3 * a2), 0) : cell(x0, y0, 0);
	const mid = cell((x0 + x1) / 2, (y0 + y1) / 2, 0);
	if (mid.d > best.d) best = mid;
	while (heap.length) {
		const c = pop();
		if (c.d > best.d) best = c;
		if (c.max - best.d <= precision) continue;
		const q = c.h / 2;
		push(cell(c.x - q, c.y - q, q));
		push(cell(c.x + q, c.y - q, q));
		push(cell(c.x - q, c.y + q, q));
		push(cell(c.x + q, c.y + q, q));
	}
	return [best.x, best.y];
}

/** Pixel count and pixel-edge box of every zone value 0..255 (null box when absent). */
export function zoneStats(grid: ZoneGrid): { area: number[]; bbox: (ZoneBox | null)[] } {
	const { width: w, height: h, data } = grid;
	const area = new Array<number>(256).fill(0);
	const bbox: (ZoneBox | null)[] = new Array(256).fill(null);
	for (let y = 0; y < h; y++) {
		const row = y * w;
		let x = 0;
		while (x < w) {
			const z = data[row + x];
			let e = x + 1;
			while (e < w && data[row + e] === z) e++;
			area[z] += e - x;
			const b = bbox[z];
			if (!b) bbox[z] = [x, y, e, y + 1];
			else {
				if (x < b[0]) b[0] = x;
				if (e > b[2]) b[2] = e;
				b[3] = y + 1;
			}
			x = e;
		}
	}
	return { area, bbox };
}

// ---------------------------------------------------------------------------------------------
// Checks: the scanline fill and ring self-intersections
// ---------------------------------------------------------------------------------------------

/** No zone's polygon covers the sample. */
export const FILL_NONE = -1;
/** More than one zone's polygons cover the sample (an overlap). */
export const FILL_OVERLAP = -2;

/**
 * Fills the polygons at the sample points of an index with `pxPerTexel` (1 = every map px): texel
 * (i, j) samples the centre of map px (min(p * i + p / 2, width - 1), same for j), as the index
 * does. Each zone's rings fill even-odd. Returns the zone per texel, FILL_NONE or FILL_OVERLAP.
 */
export function scanlineFill(
	shapes: readonly ZoneShape[],
	width: number,
	height: number,
	pxPerTexel = 1,
): { width: number; height: number; data: Int16Array } {
	const p = pxPerTexel;
	const tw = Math.ceil(width / p);
	const th = Math.ceil(height / p);
	const half = p >> 1;
	const sx = (i: number): number => Math.min(p * i + half, width - 1) + 0.5;
	const rowsX: number[][] = Array.from({ length: th }, () => []);
	const rowsZ: number[][] = Array.from({ length: th }, () => []);
	const rowOf = (yc: number): number => Math.ceil((yc - 0.5 - half) / p);
	shapes.forEach((shape, zone) => {
		for (const poly of shape) {
			for (const ring of poly) {
				const n = ring.length >> 1;
				for (let i = 0, j = n - 1; i < n; j = i++) {
					// canonical order (lower y first) so a shared edge crosses at the same x for both zones
					let ax = ring[2 * j];
					let ay = ring[2 * j + 1];
					let bx = ring[2 * i];
					let by = ring[2 * i + 1];
					if (ay === by) continue;
					if (ay > by || (ay === by && ax > bx)) {
						[ax, bx] = [bx, ax];
						[ay, by] = [by, ay];
					}
					for (let r = Math.max(0, rowOf(ay)); r < th; r++) {
						const yc = Math.min(p * r + half, height - 1) + 0.5;
						if (yc < ay) continue;
						if (yc >= by) break;
						rowsX[r].push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
						rowsZ[r].push(zone);
					}
				}
			}
		}
	});
	const data = new Int16Array(tw * th);
	const parity = new Uint8Array(257);
	for (let r = 0; r < th; r++) {
		const xs = rowsX[r];
		const zs = rowsZ[r];
		const order = xs.map((_, k) => k).sort((a, b) => xs[a] - xs[b]);
		parity.fill(0);
		let odd = 0;
		let sum = 0;
		let k = 0;
		for (let i = 0; i < tw; i++) {
			const xc = sx(i);
			while (k < order.length && xs[order[k]] <= xc) {
				const z = zs[order[k]];
				parity[z] ^= 1;
				if (parity[z]) {
					odd++;
					sum += z;
				} else {
					odd--;
					sum -= z;
				}
				k++;
			}
			data[r * tw + i] = odd === 0 ? FILL_NONE : odd === 1 ? sum : FILL_OVERLAP;
		}
	}
	return { width: tw, height: th, data };
}

/**
 * Agreement of a fill with an index of the same size: per zone of the index, how many of its
 * texels the fill gives the same zone.
 */
export function compareFill(
	fill: { width: number; height: number; data: Int16Array },
	index: Pick<ZoneIndex, "width" | "height" | "data">,
): { total: number; agree: number; perZone: Map<number, { texels: number; agree: number }> } {
	if (fill.width !== index.width || fill.height !== index.height) throw new Error("zone-trace: fill and index sizes differ");
	const perZone = new Map<number, { texels: number; agree: number }>();
	let agree = 0;
	for (let k = 0; k < index.data.length; k++) {
		const z = index.data[k];
		let e = perZone.get(z);
		if (!e) {
			e = { texels: 0, agree: 0 };
			perZone.set(z, e);
		}
		e.texels++;
		if (fill.data[k] === z) {
			e.agree++;
			agree++;
		}
	}
	return { total: index.data.length, agree, perZone };
}

/**
 * Self-check: the zones whose rings cross, touch or overlap themselves or each other anywhere but
 * at a shared corner. Neighbouring zones are not compared (they share their borders by design).
 */
export function ringConflicts(shapes: readonly ZoneShape[]): { zone: number; conflicts: number }[] {
	const out: { zone: number; conflicts: number }[] = [];
	shapes.forEach((shape, zone) => {
		const segs = new IntList(1 << 10);
		for (const poly of shape) {
			for (const ring of poly) {
				const n = ring.length >> 1;
				for (let i = 0; i < n; i++) {
					const j = (i + 1) % n;
					segs.push2(ring[2 * i], ring[2 * i + 1]);
					segs.push2(ring[2 * j], ring[2 * j + 1]);
				}
			}
		}
		let conflicts = 0;
		const pairs = new Set<string>();
		forConflicts(
			segs.view(),
			() => true,
			(i, j) => {
				// Adjacent segments of one ring share their joint, which segmentsConflict accepts
				// unless they fold back along each other.
				const key = i < j ? `${i},${j}` : `${j},${i}`;
				if (pairs.has(key)) return;
				pairs.add(key);
				conflicts++;
			},
		);
		if (conflicts) out.push({ zone, conflicts });
	});
	return out;
}

// ---------------------------------------------------------------------------------------------
// Grid-side writers of the binary files (the readers are in fishing-zones.ts)
// ---------------------------------------------------------------------------------------------

/** Row spans of a grid by zone, equal neighbours merged. */
export function spansFromGrid(grid: ZoneGrid): ZoneSpans {
	const { width: w, height: h, data } = grid;
	const ends = new IntList(1 << 16);
	const zones = new IntList(1 << 16);
	const rowStart = new Uint32Array(h + 1);
	for (let y = 0; y < h; y++) {
		rowStart[y] = ends.n;
		const row = y * w;
		let x = 0;
		while (x < w) {
			const z = data[row + x];
			let e = x + 1;
			while (e < w && data[row + e] === z) e++;
			ends.push(e);
			zones.push(z);
			x = e;
		}
	}
	rowStart[h] = ends.n;
	return { width: w, height: h, rowStart, end: Uint16Array.from(ends.view()), zone: Uint8Array.from(zones.view()) };
}

function magicInto(u8: Uint8Array, magic: string): void {
	for (let k = 0; k < magic.length; k++) u8[k] = magic.charCodeAt(k);
}

/** `zone-spans.bin`, before deflating. */
export function encodeSpans(s: ZoneSpans): Uint8Array {
	const n = s.end.length;
	const u8 = new Uint8Array(16 + 4 * (s.height + 1) + 3 * n);
	const dv = new DataView(u8.buffer);
	magicInto(u8, "BLFZSP01");
	dv.setUint16(8, s.width, true);
	dv.setUint16(10, s.height, true);
	dv.setUint32(12, n, true);
	let at = 16;
	for (let y = 0; y <= s.height; y++, at += 4) dv.setUint32(at, s.rowStart[y], true);
	for (let k = 0; k < n; k++, at += 2) dv.setUint16(at, s.end[k], true);
	u8.set(s.zone, at);
	return u8;
}

/** The centre sample of every `pxPerTexel` block (never rasterised from polygons). */
export function indexFromGrid(grid: ZoneGrid, pxPerTexel: number): ZoneIndex {
	const p = pxPerTexel;
	if (!Number.isInteger(p) || p < 1 || p > 255) throw new Error(`zone-trace: pxPerTexel ${p}`);
	const tw = Math.ceil(grid.width / p);
	const th = Math.ceil(grid.height / p);
	const data = new Uint8Array(tw * th);
	const half = p >> 1;
	for (let j = 0; j < th; j++) {
		const y = Math.min(p * j + half, grid.height - 1);
		for (let i = 0; i < tw; i++) data[j * tw + i] = grid.data[y * grid.width + Math.min(p * i + half, grid.width - 1)];
	}
	return { width: tw, height: th, pxPerTexel: p, data };
}

/** `zone-index.bin`, before deflating. */
export function encodeIndex(index: ZoneIndex): Uint8Array {
	const u8 = new Uint8Array(16 + index.data.length);
	const dv = new DataView(u8.buffer);
	magicInto(u8, "BLFZIX01");
	dv.setUint16(8, index.width, true);
	dv.setUint16(10, index.height, true);
	u8[12] = index.pxPerTexel;
	u8.set(index.data, 16);
	return u8;
}

/** `zone-polygons.bin`, before deflating: one entry per zone in index order. */
export function encodePolygons(shapes: readonly ZoneShape[]): Uint8Array {
	let size = 12;
	for (const shape of shapes) {
		size += 2;
		for (const poly of shape) {
			size += 2;
			for (const ring of poly) size += 4 + 2 * ring.length;
		}
	}
	const u8 = new Uint8Array(size);
	const dv = new DataView(u8.buffer);
	magicInto(u8, "BLFZPG01");
	if (shapes.length > 65535) throw new Error("zone-trace: too many zones for zone-polygons.bin");
	dv.setUint16(8, shapes.length, true);
	let at = 12;
	for (const shape of shapes) {
		dv.setUint16(at, shape.length, true);
		at += 2;
		for (const poly of shape) {
			dv.setUint16(at, poly.length, true);
			at += 2;
			for (const ring of poly) {
				dv.setUint32(at, ring.length >> 1, true);
				at += 4;
				for (let k = 0; k < ring.length; k++, at += 2) dv.setUint16(at, ring[k], true);
			}
		}
	}
	return u8;
}
