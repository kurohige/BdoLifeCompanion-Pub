/**
 * Rules that match our barter islands to positions in the map data sources.
 * The ingest script (`scripts/build_barter_map.mjs`) imports this module; it holds the
 * rules only. The alias table and every real name live in the script, which is never
 * exported (docs/BARTER_REAL_MAP_DESIGN.md section 2b).
 *
 * Order, first hit wins:
 *   1. alias (the table gives the name to look for instead)
 *   2. primary source (barter NPC spawns)
 *   3. ship layer of the second source
 *   4. node list of the second source
 *   5. unresolved
 */

export type MatchRule = "alias" | "primary" | "ship" | "nodes" | "unresolved";

/** `fs` = primary source, `bw` = second source, the values written to `src`. */
export type PositionSrc = "fs" | "bw";

export interface IslandRef {
	id: string;
	name: string;
}

/** A spawn of a barter NPC in the primary source. */
export interface PrimarySpawn {
	/** Region name as the source writes it. */
	name: string;
	/** Identifies the NPC; spawns sharing a key are the same NPC. */
	npcKey: string | number;
	x: number;
	y?: number;
	z: number;
}

/** A named point of the second source (a ship, or a node). */
export interface NamedPoint {
	name: string;
	x: number;
	y?: number;
	z: number;
}

export interface MatchSources {
	/** Island id or normalised island name -> the name to look for instead. */
	alias?: Record<string, string>;
	primary: PrimarySpawn[];
	ships: NamedPoint[];
	nodes: NamedPoint[];
}

export interface MatchedPosition {
	x: number;
	y?: number;
	z: number;
	src: PositionSrc;
}

export interface MatchResult {
	id: string;
	name: string;
	rule: MatchRule;
	position: MatchedPosition | null;
	/** Spawns averaged into the position (1 = no averaging). */
	spawnsMeaned: number;
	/** Other NPC keys found on the same name; the first key was used. */
	otherNpcKeys: Array<string | number>;
}

export interface MatchReport {
	positions: Record<string, MatchedPosition>;
	results: MatchResult[];
	unresolved: string[];
	/** Primary-source names no island matched (e.g. a stop we do not have). */
	unusedPrimaryNames: string[];
}

/**
 * NFD, accents dropped, lower case, a trailing " island" / " islands" dropped, everything
 * that is not a letter or digit dropped.
 */
export function normalizeIslandName(name: string): string {
	const base = name
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.trim()
		.replace(/\s+islands?$/, "");
	return base.replace(/[^a-z0-9]/g, "");
}

function mean(values: number[]): number {
	return values.reduce((a, b) => a + b, 0) / values.length;
}

interface Found {
	position: Omit<MatchedPosition, "src">;
	spawnsMeaned: number;
	otherNpcKeys: Array<string | number>;
}

/** Mean of points; y is the mean of the points that have one, absent when none does. */
function meanPoint(points: Array<{ x: number; y?: number; z: number }>): Omit<MatchedPosition, "src"> {
	const ys = points.map((p) => p.y).filter((y): y is number => typeof y === "number");
	const out: Omit<MatchedPosition, "src"> = {
		x: mean(points.map((p) => p.x)),
		z: mean(points.map((p) => p.z)),
	};
	if (ys.length > 0) out.y = mean(ys);
	return out;
}

function findPrimary(spawns: PrimarySpawn[], key: string): Found | null {
	const hits = spawns.filter((s) => normalizeIslandName(s.name) === key);
	if (hits.length === 0) return null;
	const firstKey = hits[0].npcKey;
	const same = hits.filter((s) => s.npcKey === firstKey);
	const others: Array<string | number> = [];
	for (const h of hits) if (h.npcKey !== firstKey && !others.includes(h.npcKey)) others.push(h.npcKey);
	return { position: meanPoint(same), spawnsMeaned: same.length, otherNpcKeys: others };
}

function findNamed(points: NamedPoint[], key: string): Found | null {
	const hits = points.filter((p) => normalizeIslandName(p.name) === key);
	if (hits.length === 0) return null;
	return { position: meanPoint(hits), spawnsMeaned: hits.length, otherNpcKeys: [] };
}

/** Look a normalised name up through rules 2 to 4. */
function lookup(key: string, s: MatchSources): { rule: "primary" | "ship" | "nodes"; found: Found } | null {
	const primary = findPrimary(s.primary, key);
	if (primary) return { rule: "primary", found: primary };
	const ship = findNamed(s.ships, key);
	if (ship) return { rule: "ship", found: ship };
	const node = findNamed(s.nodes, key);
	if (node) return { rule: "nodes", found: node };
	return null;
}

export function matchIslands(islands: IslandRef[], sources: MatchSources): MatchReport {
	const positions: Record<string, MatchedPosition> = {};
	const results: MatchResult[] = [];
	const unresolved: string[] = [];
	const usedPrimary = new Set<string>();
	const alias = sources.alias ?? {};

	for (const island of islands) {
		const ownKey = normalizeIslandName(island.name);
		const aliasName = alias[island.id] ?? alias[ownKey];
		const aliased = aliasName !== undefined;
		const key = aliased ? normalizeIslandName(aliasName) : ownKey;
		const hit = lookup(key, sources);

		if (!hit) {
			unresolved.push(island.name);
			results.push({
				id: island.id,
				name: island.name,
				rule: "unresolved",
				position: null,
				spawnsMeaned: 0,
				otherNpcKeys: [],
			});
			continue;
		}
		if (hit.rule === "primary") usedPrimary.add(key);
		const position: MatchedPosition = { ...hit.found.position, src: hit.rule === "primary" ? "fs" : "bw" };
		positions[island.id] = position;
		results.push({
			id: island.id,
			name: island.name,
			rule: aliased ? "alias" : hit.rule,
			position,
			spawnsMeaned: hit.found.spawnsMeaned,
			otherNpcKeys: hit.found.otherNpcKeys,
		});
	}

	const unusedPrimaryNames: string[] = [];
	for (const s of sources.primary) {
		const k = normalizeIslandName(s.name);
		if (!usedPrimary.has(k) && !unusedPrimaryNames.includes(s.name)) unusedPrimaryNames.push(s.name);
	}
	return { positions, results, unresolved, unusedPrimaryNames };
}

/** Plain report lines for `scripts/.cache/barter-map-report.md`. */
export function reportLines(report: MatchReport): string[] {
	const counts: Record<MatchRule, number> = { alias: 0, primary: 0, ship: 0, nodes: 0, unresolved: 0 };
	for (const r of report.results) counts[r.rule]++;
	const lines: string[] = [];
	lines.push(`Islands: ${report.results.length}, resolved: ${report.results.length - counts.unresolved}`);
	lines.push(
		`By rule: alias ${counts.alias}, primary ${counts.primary}, ship ${counts.ship}, nodes ${counts.nodes}, unresolved ${counts.unresolved}`,
	);
	for (const r of report.results) {
		if (r.spawnsMeaned > 1) lines.push(`Mean of ${r.spawnsMeaned} spawns: ${r.name}`);
		if (r.otherNpcKeys.length > 0) {
			lines.push(`Several NPCs on ${r.name}: first used, others ${r.otherNpcKeys.join(", ")}`);
		}
	}
	for (const n of report.unresolved) lines.push(`Unresolved: ${n}`);
	for (const n of report.unusedPrimaryNames) lines.push(`In the source, not in our islands: ${n}`);
	return lines;
}
