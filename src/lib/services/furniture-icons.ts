/**
 * Furniture icon download: the pure rules behind scripts/fetch_furniture_icons.mjs.
 *
 * Node runs the script directly, so this file keeps to erasable TypeScript (no enums,
 * no imports, no parameter properties).
 *
 * `RecipeRepository.convertItemIdToImagePath` (recipe-repository.ts) calls `iconFileName`, so the
 * script and the app share one rule. The test pins that on real furniture names.
 */

/**
 * App rule: item name -> file name inside static/items/. Spaces become underscores, apostrophes
 * and colons are dropped (a colon is illegal in a Windows file name: "Design: X" -> "Design_X").
 */
export function iconFileName(name: string): string {
	return name.replace(/ /g, "_").replace(/['’:]/g, "") + ".png";
}

/** Why a file name cannot exist on Windows, or null when it is legal. */
export function illegalFileNameReason(fileName: string): string | null {
	const bad = fileName.match(/[<>:"/\\|?*\u0000-\u001f]/);
	if (bad) return `contains "${bad[0]}"`;
	if (/[. ]$/.test(fileName)) return "ends with a dot or space";
	const stem = fileName.replace(/\.[^.]*$/, "");
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) return "reserved device name";
	return null;
}

/** RIFF....WEBP magic bytes. An incendar 404 is an HTML page, so this must be checked. */
export function isWebp(buf: Uint8Array): boolean {
	if (buf.length < 12) return false;
	const s = (from: number, to: number) => String.fromCharCode(...buf.slice(from, to));
	return s(0, 4) === "RIFF" && s(8, 12) === "WEBP";
}

export function incendarUrl(id: number): string {
	return `https://incendar.com/images/bdo/${String(id).padStart(8, "0")}.webp`;
}

export interface ItemIdsFile {
	ids: Record<string, number>;
	groups: Record<string, unknown>;
	unresolved: string[];
}

export type IdLookup = { kind: "id"; id: number } | { kind: "group" } | { kind: "unresolved" };

/** name -> game id through item-ids.json (keys are lowercased names). */
export function lookupId(name: string, file: ItemIdsFile): IdLookup {
	const key = name.toLowerCase();
	const id = file.ids[key];
	if (typeof id === "number") return { kind: "id", id };
	if (key in file.groups) return { kind: "group" };
	return { kind: "unresolved" };
}

interface FurnitureRecipeLike {
	name: string;
	ingredients: { itemId: string; alternatives?: unknown[] }[];
}

/**
 * Names that appear as an ingredient (or an object-format alternative) of some recipe.
 * A name that is also a recipe output still counts: the rule is "appears as an ingredient".
 */
export function collectMaterialNames(recipes: FurnitureRecipeLike[]): string[] {
	const seen = new Map<string, string>();
	const add = (n: unknown) => {
		if (typeof n === "string" && n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
	};
	for (const r of recipes) {
		for (const i of r.ingredients) {
			add(i.itemId);
			for (const a of i.alternatives ?? []) {
				add(typeof a === "string" ? a : (a as { itemId?: string } | null)?.itemId);
			}
		}
	}
	return [...seen.values()];
}

/** Every distinct output and material name (first spelling wins, case-insensitive). */
export function collectNames(recipes: FurnitureRecipeLike[]): string[] {
	const seen = new Map<string, string>();
	const add = (n: unknown) => {
		if (typeof n === "string" && n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
	};
	for (const r of recipes) {
		add(r.name);
		for (const i of r.ingredients) {
			add(i.itemId);
			for (const a of i.alternatives ?? []) {
				add(typeof a === "string" ? a : (a as { itemId?: string } | null)?.itemId);
			}
		}
	}
	return [...seen.values()];
}

// ---- bdocodex output icons (scripts/fetch_furniture_output_icons.mjs) ----

/** Every distinct recipe output name (first spelling wins, case-insensitive). */
export function collectOutputNames(recipes: FurnitureRecipeLike[]): string[] {
	const seen = new Map<string, string>();
	for (const r of recipes) if (r.name && !seen.has(r.name.toLowerCase())) seen.set(r.name.toLowerCase(), r.name);
	return [...seen.values()];
}

/**
 * The icon path inside a bdocodex item-list icon cell or tooltip: "/items/new_icon/<...>.webp".
 * Accepts a relative or absolute src. Null when there is none (a bare-id placeholder such as
 * "/items/00002204.png" is NOT a match: it is the dead placeholder).
 */
export function extractIconPath(html: unknown): string | null {
	if (typeof html !== "string") return null;
	const m = html.match(/(?:https?:\/\/[^/"'\s]+)?(\/items\/new_icon\/[^"'\s<>)]+?\.(?:webp|png))/i);
	return m ? m[1] : null;
}

/** First cell of an item-list row as a game id: a number, or "12345" inside markup. */
export function rowItemId(row: unknown): number | null {
	if (!Array.isArray(row)) return null;
	const cell = row[0];
	const n = typeof cell === "number" ? cell : Number(String(cell ?? "").replace(/<[^>]*>/g, "").trim());
	return Number.isInteger(n) && n > 0 ? n : null;
}

/** id -> icon path for the wanted ids, from item-list rows [id, iconHtml, ...]. */
export function iconPathsForIds(rows: unknown[], wanted: Set<number>, iconIndex = 1): Map<number, string> {
	const out = new Map<number, string>();
	for (const row of rows) {
		const id = rowItemId(row);
		if (id === null || !wanted.has(id) || out.has(id)) continue;
		const p = extractIconPath((row as unknown[])[iconIndex]);
		if (p) out.set(id, p);
	}
	return out;
}

/** Share of rows whose icon cell yields a path: the "column confirmed" check (1 = all). */
export function iconColumnHitRate(rows: unknown[], iconIndex = 1): number {
	if (rows.length === 0) return 0;
	let hits = 0;
	for (const row of rows) if (Array.isArray(row) && extractIconPath(row[iconIndex])) hits++;
	return hits / rows.length;
}

/** Smallest id in the rows (the list runs id-descending), or null. */
export function minRowId(rows: unknown[]): number | null {
	let min: number | null = null;
	for (const row of rows) {
		const id = rowItemId(row);
		if (id !== null && (min === null || id < min)) min = id;
	}
	return min;
}

export function bdocodexIconUrl(iconPath: string): string {
	return `https://bdocodex.com${iconPath}`;
}

/** Largest id in the rows, or null. */
export function maxRowId(rows: unknown[]): number | null {
	let max: number | null = null;
	for (const row of rows) {
		const id = rowItemId(row);
		if (id !== null && (max === null || id > max)) max = id;
	}
	return max;
}

export interface ListEstimate {
	/** Pages to read in total, page 0 included. */
	pages: number;
	/** Estimated bytes for those pages (page 0 as the sample). */
	bytes: number;
}

/**
 * Rough size of an id-descending list read from the top down to `minWanted`.
 * Assumes ids are spread evenly between 0 and the largest id on page 0, so the share of the
 * list to read is (maxId - minWanted) / maxId, never less than page 0 and never more than the
 * whole list. A guess, not a measurement: it exists to warn before a very large download.
 */
export function estimateListDownload(recordsTotal: number, page0Bytes: number, pageSize: number, maxId: number, minWanted: number): ListEstimate {
	const allPages = Math.max(1, Math.ceil(recordsTotal / pageSize));
	const share = maxId > 0 ? Math.min(1, Math.max(0, (maxId - minWanted) / maxId)) : 1;
	const pages = Math.min(allPages, Math.max(1, Math.ceil(allPages * share)));
	return { pages, bytes: pages * page0Bytes };
}
