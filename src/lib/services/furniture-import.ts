/**
 * Furniture workshop import: parses the published "Craftable Furniture of Black Desert"
 * spreadsheet (one CSV per region tab) into the furniture recipe file
 * (docs/WORKSHOP_CRAFTING_DESIGN.md, "Data model" and "Algorithm", sections 1 and 2).
 *
 * Pure and build-time only. Used by `scripts/import_furniture_sheet.mjs` (which Node runs
 * directly, so this file keeps to erasable TypeScript: no enums, no imports, no parameter
 * properties) and by its tests. The app itself does not import it.
 *
 * Sheet layout, per tab:
 *   <workshop title>                  "Furniture Workshop", "Old Moon ...", "Florin Workshop"
 *   <house>                           "Altinova 10-4 OR Altinova 3-5" = one workshop each
 *   Building Cost: x CP | Total Cost: y CP    (an OR line lists one value per house)
 *   Level N
 *   Item,,,Qty,Material 1,...         header, skipped
 *   ,,<item>,<amount>,,<material>,<amount>,,<material>,...   recipe rows
 *
 * Anything the parser does not understand throws with the tab name and line number: the
 * import never writes a half file.
 */

export type WorkshopType = "furniture" | "old-moon" | "specialty";

export interface SheetMaterial {
	name: string;
	amount: number;
}

export interface SheetRow {
	item: string;
	materials: SheetMaterial[];
	line: number;
}

export interface SheetHouse {
	house: string;
	town?: string;
	cpBuilding: number;
	cpTotal: number;
}

export interface SheetSection {
	tab: string;
	region: string;
	title: string;
	type: WorkshopType;
	label?: string;
	houses: SheetHouse[];
	levels: Array<{ level: number; rows: SheetRow[] }>;
}

export interface Workshop {
	id: string;
	house: string;
	region: string;
	town?: string;
	type: WorkshopType;
	label?: string;
	cpBuilding: number;
	cpTotal: number;
	maxLevel: number;
}

export interface FurnitureIngredient {
	itemId: string;
	amount: number;
}

export interface FurnitureRecipe {
	id: string;
	name: string;
	category: "furniture";
	ingredients: FurnitureIngredient[];
	craftedAt: Array<{ workshop: string; level: number }>;
	tags?: string[];
}

export interface FurnitureFile {
	version: number;
	category: "furniture";
	source: { name: string; fetched: string };
	workshops: Workshop[];
	recipes: FurnitureRecipe[];
}

/** Tab name (as saved and as in the gid list) -> region shown in the data. Order = output order. */
export const TAB_REGIONS: Array<{ tab: string; gid: number; region: string }> = [
	{ tab: "Home", gid: 1971945493, region: "Home" },
	{ tab: "Balenos", gid: 1239245113, region: "Balenos" },
	{ tab: "Serendia", gid: 1725028114, region: "Serendia" },
	{ tab: "Calpheon", gid: 1392712584, region: "Calpheon" },
	{ tab: "Mediah", gid: 2071222538, region: "Mediah" },
	{ tab: "Valencia", gid: 754266777, region: "Valencia" },
	{ tab: "Kamasylvia", gid: 618008320, region: "Kamasylvia" },
	{ tab: "Drieghan", gid: 1249067801, region: "Drieghan" },
	{ tab: "Odyllita", gid: 673037419, region: "Odyllita" },
	{ tab: "Everfrost", gid: 930131319, region: "Everfrost" },
	{ tab: "LotML", gid: 1710641220, region: "Land of the Morning Light" },
	{ tab: "Edania", gid: 769638770, region: "Edania" },
];

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF. Returns rows of cells. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let inQuotes = false;
	const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (inQuotes) {
			if (ch === '"') {
				if (src[i + 1] === '"') {
					cell += '"';
					i++;
				} else inQuotes = false;
			} else cell += ch;
			continue;
		}
		if (ch === '"') inQuotes = true;
		else if (ch === ",") {
			row.push(cell);
			cell = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i++;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
		} else cell += ch;
	}
	if (cell !== "" || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}

// ---------------------------------------------------------------------------
// One tab
// ---------------------------------------------------------------------------

const clean = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

function isTitle(text: string): boolean {
	return /^Old Moon\b/i.test(text) || /\bWorkshop$/i.test(text);
}

function titleInfo(title: string): { type: WorkshopType; label?: string } {
	if (/^Old Moon\b/i.test(title)) return { type: "old-moon" };
	if (/^Furniture Workshop$/i.test(title)) return { type: "furniture" };
	const label = title.replace(/\s*Workshop$/i, "").trim();
	return { type: "specialty", label };
}

function parseHouse(text: string): { house: string; town?: string } {
	const m = /^\(([^)]+)\)\s*(.+)$/.exec(text);
	if (m) return { town: clean(m[1]), house: clean(m[2]) };
	return { house: text };
}

/** "Building Cost: 2 CP OR 3 CP | Total Cost 6 CP OR 9 CP" -> { building: [2, 3], total: [6, 9] }. */
export function parseCostLine(text: string): { building: number[]; total: number[] } {
	const grab = (label: string): number[] => {
		const out: number[] = [];
		const re = new RegExp(`${label}:?\\s*(\\d+)\\s*CP(?:\\s*OR\\s*(\\d+)\\s*CP)?`, "gi");
		for (const m of text.matchAll(re)) {
			out.push(Number(m[1]));
			if (m[2] !== undefined) out.push(Number(m[2]));
		}
		return out;
	};
	return { building: grab("Building Cost"), total: grab("Total Cost") };
}

/**
 * Parse one region tab. `rename` maps a sheet item or material name to the game's name.
 * `dangling` collects amounts that have no material name beside them (a sheet typo): they
 * are skipped here and reported by the import, never silently.
 * `corrections` records owner-verified sheet corrections applied to the parsed rows.
 */
export function parseFurnitureTab(
	tab: string,
	region: string,
	csv: string,
	rename: (name: string) => string = (n) => n,
	dangling: string[] = [],
	corrections: string[] = [],
): SheetSection[] {
	const rows = parseCsv(csv);
	const sections: SheetSection[] = [];
	const fail = (line: number, msg: string): never => {
		throw new Error(`${tab}, line ${line}: ${msg}`);
	};
	let cur: SheetSection | null = null;
	let level: { level: number; rows: SheetRow[] } | null = null;
	// 0 = expect a title, 1 = expect the house row, 2 = expect the cost row, 3 = inside the levels
	let state = 0;

	for (let r = 0; r < rows.length; r++) {
		const line = r + 1;
		const cells = rows[r].map(clean);
		const first = cells[0] ?? "";
		const rest = cells.slice(1);
		const restEmpty = rest.every((c) => c === "");
		if (first === "" && restEmpty) continue;

		if (state === 0 || (state === 3 && first !== "" && restEmpty && isTitle(first) && !/^Level\s+\d+$/i.test(first))) {
			if (!(first !== "" && restEmpty && isTitle(first))) fail(line, `expected a workshop title, found "${cells.filter(Boolean).join(" | ")}"`);
			const info = titleInfo(first);
			cur = { tab, region, title: first, type: info.type, label: info.label, houses: [], levels: [] };
			sections.push(cur);
			level = null;
			state = 1;
			continue;
		}
		if (state === 1) {
			if (first === "" || !restEmpty) fail(line, `expected the house row, found "${cells.filter(Boolean).join(" | ")}"`);
			const parts = first.split(/\s+OR\s+/);
			cur!.houses = parts.map((p) => {
				const h = parseHouse(clean(p));
				return { house: h.house, town: h.town, cpBuilding: NaN, cpTotal: NaN };
			});
			state = 2;
			continue;
		}
		if (state === 2) {
			if (!/^Building Cost/i.test(first)) fail(line, `expected the Building Cost row, found "${first}"`);
			const cost = parseCostLine(first);
			if (cost.building.length !== cur!.houses.length || cost.total.length !== cur!.houses.length) {
				fail(line, `${cur!.houses.length} house(s) but cost row has ${cost.building.length} building and ${cost.total.length} total values`);
			}
			cur!.houses.forEach((h, i) => {
				h.cpBuilding = cost.building[i];
				h.cpTotal = cost.total[i];
			});
			state = 3;
			continue;
		}

		// state 3: levels, headers, recipe rows
		// The Level label sits in column 0, except once in Everfrost where it is in column 1.
		const filled = cells.filter((c) => c !== "");
		const lv = filled.length === 1 ? /^Level\s+(\d+)$/i.exec(filled[0]) : null;
		if (lv) {
			level = { level: Number(lv[1]), rows: [] };
			cur!.levels.push(level);
			continue;
		}
		if (first === "Item") continue; // column header
		if (first !== "" || cells[1] !== "" || cells[2] === "") fail(line, `unrecognised row "${cells.filter(Boolean).join(" | ")}"`);
		if (!level) fail(line, "recipe row before any Level row");

		const item = rename(cells[2]);
		const materials: SheetMaterial[] = [];
		for (let i = 3; i < cells.length; i += 3) {
			const amountText = cells[i] ?? "";
			const icon = cells[i + 1] ?? "";
			const name = cells[i + 2] ?? "";
			if (amountText === "" && icon === "" && name === "") continue;
			if (icon !== "") fail(line, `"${item}": expected an empty icon column at ${i + 2}, found "${icon}"`);
			if (name === "") {
				dangling.push(`${tab} line ${line}: "${item}" has an amount ${amountText} with no material name next to it`);
				continue;
			}
			if (!/^\d+$/.test(amountText) || Number(amountText) <= 0) fail(line, `"${item}": material "${name}" has no valid amount ("${amountText}")`);
			const amount = Number(amountText);
			// The owner checked the fourth slot in game on 2026-12-23.
			if (item === "Bandless Coral Carpet" && i === 12 && name === "Flax Fabric" && amount === 30) {
				materials.push({ name: "Flax Thread", amount });
				corrections.push(`${tab} line ${line}: ${item}, material 4: 30 Flax Fabric → 30 Flax Thread (verified in game on 2026-12-23).`);
			} else {
				materials.push({ name: rename(name), amount });
			}
		}
		if (materials.length === 0) fail(line, `"${item}" has no materials`);
		level!.rows.push({ item, materials, line });
	}
	if (state !== 3 && sections.length > 0) throw new Error(`${tab}: ended inside a workshop header`);
	for (const s of sections) {
		if (s.levels.length === 0) throw new Error(`${tab}: workshop "${s.title}" has no levels`);
	}
	return sections;
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

export interface MergeResult {
	file: FurnitureFile;
	conflicts: string[];
	warnings: string[];
}

export function slug(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/['‘’`´]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** snake_case id in the style of the existing recipe files. */
export function recipeId(name: string): string {
	return slug(name).replace(/-/g, "_");
}

const materialsKey = (m: SheetMaterial[]): string =>
	m
		.map((x) => `${x.name.toLowerCase()}=${x.amount}`)
		.sort()
		.join("; ");

/**
 * Merge parsed sections into the furniture file. Same item + same materials: one recipe with
 * several craftedAt entries. Same item + different materials: a conflict (the caller stops).
 */
export function mergeSections(sections: SheetSection[], source: { name: string; fetched: string }): MergeResult {
	const workshops: Workshop[] = [];
	const recipes = new Map<string, FurnitureRecipe>();
	const firstRow = new Map<string, SheetMaterial[]>();
	const conflicts: string[] = [];
	const warnings: string[] = [];
	const workshopIds = new Set<string>();

	for (const s of sections) {
		const maxLevel = Math.max(...s.levels.map((l) => l.level));
		const ids: string[] = [];
		for (const h of s.houses) {
			let id = slug(`${s.region} ${h.house}`);
			if (workshopIds.has(id)) id = `${id}-${s.type}`;
			if (workshopIds.has(id)) throw new Error(`${s.tab}: two workshops would get the id "${id}" ("${h.house}", ${s.type})`);
			workshopIds.add(id);
			ids.push(id);
			const w: Workshop = { id, house: h.house, region: s.region, type: s.type, cpBuilding: h.cpBuilding, cpTotal: h.cpTotal, maxLevel };
			if (h.town) w.town = h.town;
			if (s.label) w.label = s.label;
			workshops.push(w);
		}
		for (const lv of s.levels) {
			for (const row of lv.rows) {
				const key = row.item.toLowerCase();
				let rec = recipes.get(key);
				if (!rec) {
					rec = {
						id: recipeId(row.item),
						name: row.item,
						category: "furniture",
						ingredients: row.materials.map((m) => ({ itemId: m.name, amount: m.amount })),
						craftedAt: [],
					};
					if (/^\[Manor\]/i.test(row.item)) rec.tags = ["manor"];
					recipes.set(key, rec);
					firstRow.set(key, row.materials);
				} else if (materialsKey(firstRow.get(key)!) !== materialsKey(row.materials)) {
					conflicts.push(
						`${row.item}: [${materialsKey(firstRow.get(key)!)}] vs [${materialsKey(row.materials)}] (${s.tab} line ${row.line}, ${s.title} ${s.houses.map((h) => h.house).join(" OR ")})`,
					);
					continue;
				}
				for (const wid of ids) {
					const same = rec.craftedAt.find((c) => c.workshop === wid);
					if (same) {
						warnings.push(`${row.item}: listed at ${wid} at level ${same.level} and again at level ${lv.level}; the lower level is kept`);
						same.level = Math.min(same.level, lv.level);
					} else rec.craftedAt.push({ workshop: wid, level: lv.level });
				}
			}
		}
	}

	const list = [...recipes.values()];
	const seenIds = new Map<string, string>();
	for (const r of list) {
		const prev = seenIds.get(r.id);
		if (prev) conflicts.push(`recipe id "${r.id}" would be shared by "${prev}" and "${r.name}"`);
		seenIds.set(r.id, r.name);
	}

	return {
		file: { version: 1, category: "furniture", source, workshops, recipes: list },
		conflicts,
		warnings,
	};
}

// ---------------------------------------------------------------------------
// Counts and change list
// ---------------------------------------------------------------------------

export interface SheetStats {
	recipeRows: number;
	distinctItems: number;
	sections: number;
	/** Distinct spellings, case-sensitive (315 in the 2026-12-13 sheet: "OIl of Fortitude" counts apart). */
	distinctMaterials: number;
	/** Distinct names ignoring case (314). */
	distinctMaterialsNoCase: number;
	materialSlots: number;
	/** Recipe rows whose item is a [Manor] item (151). */
	manorRows: number;
	/** Distinct [Manor] items (71). */
	manorItems: number;
	designMaterials: number;
}

export function sheetStats(sections: SheetSection[]): SheetStats {
	const items = new Set<string>();
	const materials = new Set<string>();
	const materialsNoCase = new Set<string>();
	const designs = new Set<string>();
	let recipeRows = 0;
	let materialSlots = 0;
	let manorRows = 0;
	for (const s of sections) {
		for (const lv of s.levels) {
			for (const row of lv.rows) {
				recipeRows++;
				items.add(row.item.toLowerCase());
				if (/^\[Manor\]/i.test(row.item)) manorRows++;
				for (const m of row.materials) {
					materialSlots++;
					materials.add(m.name);
					materialsNoCase.add(m.name.toLowerCase());
					if (/^Design:/i.test(m.name)) designs.add(m.name.toLowerCase());
				}
			}
		}
	}
	let manorItems = 0;
	for (const i of items) if (i.startsWith("[manor]")) manorItems++;
	return {
		recipeRows,
		distinctItems: items.size,
		sections: sections.length,
		distinctMaterials: materials.size,
		distinctMaterialsNoCase: materialsNoCase.size,
		materialSlots,
		manorRows,
		manorItems,
		designMaterials: designs.size,
	};
}

export interface FurnitureChanges {
	added: string[];
	removed: string[];
	changed: string[];
	/** Workshop ids in the previous file that the new file no longer has, so a saved "My workshops"
	 *  entry (setting `my_workshops`) can be fixed by hand. */
	removedWorkshops: string[];
}

const recipeSignature = (r: FurnitureRecipe, workshops: Map<string, Workshop>): string =>
	JSON.stringify([
		r.ingredients.map((i) => `${i.itemId.toLowerCase()}=${i.amount}`).sort(),
		r.craftedAt.map((c) => `${workshops.get(c.workshop)?.house ?? c.workshop}@${c.level}`).sort(),
		(r.tags ?? []).slice().sort(),
	]);

/** Recipes added, removed or changed (materials, workshops, tags) between two imports. */
export function diffFurniture(prev: FurnitureFile | null, next: FurnitureFile): FurnitureChanges {
	const out: FurnitureChanges = { added: [], removed: [], changed: [], removedWorkshops: [] };
	const prevW = new Map((prev?.workshops ?? []).map((w) => [w.id, w]));
	const nextW = new Map(next.workshops.map((w) => [w.id, w]));
	const prevR = new Map((prev?.recipes ?? []).map((r) => [r.name.toLowerCase(), r]));
	const nextR = new Map(next.recipes.map((r) => [r.name.toLowerCase(), r]));
	for (const [k, r] of nextR) {
		const p = prevR.get(k);
		if (!p) out.added.push(r.name);
		else if (recipeSignature(p, prevW) !== recipeSignature(r, nextW)) out.changed.push(r.name);
	}
	for (const [k, r] of prevR) if (!nextR.has(k)) out.removed.push(r.name);
	for (const id of prevW.keys()) if (!nextW.has(id)) out.removedWorkshops.push(id);
	return out;
}
