/**
 * Processing import: the pure rules behind `scripts/import_processing.mjs`
 * (docs/CRAFTING_DATA_DESIGN.md, sections 4 and 9).
 *
 * Reads the rows of the bdocodex `mrecipes` list (13 cells per row, see section 9) and builds
 * the recipes of `static/data/recipes/processing.json`. No IO, no network. Node runs this file
 * directly, so it keeps to erasable TypeScript: no enums, no imports, no parameter properties.
 *
 * Decisions (owner, 2026-12-14):
 *  - ids are `<method>_<output slug>`, never built from a source id, so they stay stable across
 *    re-imports; the first recipe of a (method, output) keeps that id, later ones add the slug of
 *    their sorted input names (and a counter in the last resort);
 *  - a range output `a~b` becomes `outputAmount` = a (the Planner never under-counts raw
 *    materials) and `outputAmountMax` = b, for display only; a second output is a byproduct and
 *    is never counted (its range is kept as `amount` and `amountMax`, for display);
 *  - `sourceId` is the row's own id: a trace, never a key.
 */

export type ProcessingMethodId =
	| "heating"
	| "chopping"
	| "drying"
	| "filtering"
	| "grinding"
	| "shaking"
	| "simple-alchemy"
	| "simple-cooking";

/** Method code (cell 11) -> the id we keep, the source's English name and whether P1 keeps it. */
export const METHOD_BY_CODE: Record<number, { id: ProcessingMethodId | null; name: string }> = {
	1: { id: "simple-alchemy", name: "Simple Alchemy" },
	2: { id: "simple-cooking", name: "Simple Cooking" },
	3: { id: "drying", name: "Drying" },
	4: { id: "chopping", name: "Chopping" },
	5: { id: "grinding", name: "Grinding" },
	6: { id: null, name: "Guild Processing" },
	7: { id: "heating", name: "Heating" },
	8: { id: null, name: "Imperial Alchemy" },
	9: { id: null, name: "Imperial Cuisine" },
	10: { id: "shaking", name: "Shaking" },
	11: { id: "filtering", name: "Filtering" },
	12: { id: null, name: "Manufacture" },
};

export const METHOD_IDS: ProcessingMethodId[] = [
	"heating",
	"chopping",
	"drying",
	"filtering",
	"grinding",
	"shaking",
	"simple-alchemy",
	"simple-cooking",
];

export type SkipReason =
	| "other-method"
	| "no-inputs"
	| "enchanted-input"
	| "enchanted-output"
	| "no-outputs"
	| "unknown-item"
	| "amount-unreadable"
	| "unnameable"
	| "duplicate";

export interface ImportedRecipe {
	id: string;
	name: string;
	category: "processing";
	method: ProcessingMethodId;
	/** `gameId` is the item id the export uses (first one seen when an item repeats among the inputs). */
	ingredients: { itemId: string; amount: number; gameId: number }[];
	/** The export's id for the main output item. */
	outputGameId: number;
	outputAmount?: number;
	outputAmountMax?: number;
	byproducts?: { itemId: string; amount: number; amountMax?: number; gameId: number }[];
	primary?: true;
	/** An input is an equipment piece (judged by icon folder): the Planner never defaults to this recipe. */
	meltsGear?: true;
	sourceId: number;
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeHtml(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
		if (body[0] === "#") {
			const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
		}
		return ENTITIES[body.toLowerCase()] ?? whole;
	});
}

/** The text of the first `<b>...</b>` in a list cell, tags stripped, entities decoded, trimmed. */
export function boldText(html: unknown): string | null {
	if (typeof html !== "string") return null;
	const m = /<b>([\s\S]*?)<\/b>/i.exec(html);
	if (!m) return null;
	const text = decodeHtml(m[1].replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
	return text || null;
}

export interface CellItem {
	id: number;
	amount: number;
	/** Upper end of a range `a~b`; absent for a plain amount. */
	amountMax?: number;
	/** An enchanted equipment piece: it has an enchant level and no amount. */
	enchanted: boolean;
	/** The cell showed a quantity that is not a number or a range. */
	badQuantity: boolean;
}

/** Every item of an inputs or outputs cell, in order. */
export function parseItemCell(html: unknown): CellItem[] {
	if (typeof html !== "string" || html === "") return [];
	const out: CellItem[] = [];
	const re = /<a\s[^>]*href="\/us\/item\/(\d+)\/"[^>]*>([\s\S]*?)<\/a>/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html))) {
		const tag = m[0].slice(0, m[0].indexOf(">") + 1);
		const inner = m[2];
		const enchantAttr = /data-enchant="([^"]*)"/i.exec(tag)?.[1] ?? "";
		const enchanted = (enchantAttr !== "" && enchantAttr !== "0") || /enchant_level/.test(inner);
		const q = /class="quantity_small[^"]*"[^>]*>([^<]*)</i.exec(inner)?.[1]?.replace(/[,\s]/g, "");
		let amount = 1;
		let amountMax: number | undefined;
		let badQuantity = false;
		if (q === undefined) {
			// No quantity: only an enchanted piece is allowed to have none.
			badQuantity = !enchanted;
		} else if (/^\d+$/.test(q)) {
			amount = parseInt(q, 10);
		} else if (/^\d+~\d+$/.test(q)) {
			const [lo, hi] = q.split("~").map((x) => parseInt(x, 10));
			amount = Math.min(lo, hi);
			if (Math.max(lo, hi) > amount) amountMax = Math.max(lo, hi);
		} else {
			badQuantity = true;
		}
		out.push({ id: parseInt(m[1], 10), amount, amountMax, enchanted, badQuantity });
	}
	return out;
}

/** An item list row as `{ id, name }`: cell 0 is the id, the name sits in `<b>` of cell 2 (or 1). */
export function itemNameOf(row: unknown): { id: number; name: string } | null {
	if (!Array.isArray(row)) return null;
	const id = typeof row[0] === "number" ? row[0] : Number(row[0]);
	if (!Number.isInteger(id) || id <= 0) return null;
	const name = boldText(row[2]) ?? boldText(row[1]);
	return name ? { id, name } : null;
}

/** The icon path of an item list row (`/items/new_icon/<folder>/<file>.webp`), or null. */
export function iconPathOf(row: unknown): string | null {
	if (!Array.isArray(row) || typeof row[1] !== "string") return null;
	const m = /(\/items\/new_icon\/[^"'\s<>)]+?\.(?:webp|png))/i.exec(row[1]);
	return m ? m[1] : null;
}

/** Items under the equipment icon folder (weapons, armour, accessories): a proxy, the list has no kind column. */
export function isEquipmentIcon(iconPath: string | null | undefined): boolean {
	return !!iconPath && /\/06_pc_equipitem\//i.test(iconPath);
}

/**
 * The results of a row, with a list stated twice kept once. The export repeats the whole list for
 * 15 rows (Grain Juice, Herbal Juice, Splendid Helix Elixir, one imperial box): 12 juice and 4
 * concentrated, then the same again. Taken as a slip of the source (owner, 2026-12-16): it made the
 * product its own byproduct, and the recipes built like Splendid Helix Elixir state their list once.
 * Only an exact repeat goes: same ids, amounts, ranges and order.
 */
export function dropRepeatedHalf(outputs: CellItem[]): CellItem[] {
	const half = outputs.length / 2;
	if (half < 1 || !Number.isInteger(half)) return outputs;
	const same = (a: CellItem, b: CellItem) =>
		a.id === b.id && a.amount === b.amount && a.amountMax === b.amountMax && a.enchanted === b.enchanted && a.badQuantity === b.badQuantity;
	return outputs.slice(0, half).every((o, k) => same(o, outputs[half + k])) ? outputs.slice(0, half) : outputs;
}

// ---------------------------------------------------------------------------
// Slugs and ids
// ---------------------------------------------------------------------------

/** "Melted Iron Shard" -> "melted_iron_shard". Accents dropped, apostrophes removed. */
export function slug(name: string): string {
	return name
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/['‘’`´]/g, "")
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

export interface BuildInput {
	rows: unknown[];
	/** Game id -> item name, from the saved item list. */
	itemNames: Map<number, string>;
	/** `{ "<output name lowercased>": "<recipe id>" }` */
	primaryOverrides?: Record<string, string>;
	/** Lowercased names of equipment items; a recipe taking one is flagged `meltsGear`. */
	equipmentNames?: Set<string>;
	/** Corrections the export lacks (scripts/processing-patch-overrides.json), applied before ids settle into the primary pick. */
	patch?: PatchOverrides;
}

export interface BuildResult {
	recipes: ImportedRecipe[];
	rowsSeen: number;
	/** Rows kept, per method id. */
	byMethod: Record<string, number>;
	/** Rows skipped, per reason; `other-method` is split by method name in `otherMethods`. */
	skipped: Record<SkipReason, number>;
	otherMethods: Record<string, number>;
	/** Source row ids per skip reason (first 20), for the report. */
	skippedSamples: Record<string, number[]>;
	rangeRows: number;
	byproductRows: number;
	/** Rows whose result list the export states twice; one copy is kept. */
	repeatedOutputRows: number;
	/** Rows whose title (cell 2) is not the name of the first output item; the item's name is used. */
	nameMismatches: { sourceId: number; recipe: string; item: string }[];
	/** Ids that needed more than the plain id: (method, output) used by several recipes. */
	collisions: { id: string; base: string; sourceId: number }[];
	/** Rows with the same item twice among the inputs (summed). */
	mergedInputs: number;
	/** name key -> export item ids seen for it, over all kept rows (inputs, outputs, byproducts). */
	idsByName: Map<string, { name: string; ids: Set<number> }>;
	/** The chosen primary recipe per output name key (override, else first in source order). */
	primaryByName: Map<string, string>;
	/** Output names with more than one recipe, and how many. */
	multiRecipeNames: { name: string; count: number }[];
	/** Output names whose every recipe melts gear and that no override pins: plain materials in the Planner. */
	gearOnlyNames: string[];
	/** What the patch overrides did, when the build was given any. */
	patch?: PatchResult;
}

function pushSample(res: BuildResult, key: string, sourceId: number) {
	const list = (res.skippedSamples[key] ??= []);
	if (list.length < 20) list.push(sourceId);
}

/** Header row of the layout: throws on a row that does not look like cell map section 9. */
function checkRow(row: unknown, index: number): unknown[] {
	if (!Array.isArray(row) || row.length < 12) throw new Error(`row ${index}: expected 13 cells, got ${Array.isArray(row) ? row.length : typeof row}`);
	if (typeof row[0] !== "number") throw new Error(`row ${index}: cell 0 is not a number (${JSON.stringify(row[0])})`);
	if (typeof row[11] !== "number" || !(row[11] in METHOD_BY_CODE)) throw new Error(`row ${index}: unknown method code ${JSON.stringify(row[11])}`);
	return row;
}

export function buildProcessing(input: BuildInput): BuildResult {
	const res: BuildResult = {
		recipes: [],
		rowsSeen: 0,
		byMethod: {},
		skipped: {
			"other-method": 0,
			"no-inputs": 0,
			"enchanted-input": 0,
			"enchanted-output": 0,
			"no-outputs": 0,
			"unknown-item": 0,
			"amount-unreadable": 0,
			unnameable: 0,
			duplicate: 0,
		},
		otherMethods: {},
		skippedSamples: {},
		rangeRows: 0,
		byproductRows: 0,
		repeatedOutputRows: 0,
		nameMismatches: [],
		collisions: [],
		mergedInputs: 0,
		idsByName: new Map(),
		primaryByName: new Map(),
		multiRecipeNames: [],
		gearOnlyNames: [],
	};
	const skip = (reason: SkipReason, sourceId: number) => {
		res.skipped[reason]++;
		pushSample(res, reason, sourceId);
	};
	const noteId = (name: string, id: number) => {
		const key = name.toLowerCase();
		const e = res.idsByName.get(key);
		if (e) e.ids.add(id);
		else res.idsByName.set(key, { name, ids: new Set([id]) });
	};

	interface Candidate {
		recipe: ImportedRecipe;
		inputKey: string;
		fingerprint: string;
	}
	const candidates: Candidate[] = [];

	input.rows.forEach((raw, index) => {
		const row = checkRow(raw, index);
		res.rowsSeen++;
		const sourceId = row[0] as number;
		const code = row[11] as number;
		const method = METHOD_BY_CODE[code];
		// The English name in cell 3 must agree with the code: a mismatch means the layout moved.
		if (typeof row[3] === "string" && row[3].trim() !== method.name) {
			throw new Error(`row ${index} (source ${sourceId}): method code ${code} is "${method.name}" but cell 3 says "${row[3]}"`);
		}
		if (method.id === null) {
			res.skipped["other-method"]++;
			res.otherMethods[method.name] = (res.otherMethods[method.name] ?? 0) + 1;
			return;
		}

		const inputs = parseItemCell(row[6]);
		const statedOutputs = parseItemCell(row[8]);
		const outputs = dropRepeatedHalf(statedOutputs);
		if (inputs.length === 0) return skip("no-inputs", sourceId);
		if (inputs.some((i) => i.enchanted)) return skip("enchanted-input", sourceId);
		if (outputs.length === 0) return skip("no-outputs", sourceId);
		if (outputs.some((o) => o.enchanted)) return skip("enchanted-output", sourceId);
		if (inputs.some((i) => i.badQuantity || i.amountMax !== undefined) || outputs.some((o) => o.badQuantity)) return skip("amount-unreadable", sourceId);

		const inputNames: string[] = [];
		for (const i of inputs) {
			const n = input.itemNames.get(i.id);
			if (!n) return skip("unknown-item", sourceId);
			inputNames.push(n);
		}
		const outputNames: string[] = [];
		for (const o of outputs) {
			const n = input.itemNames.get(o.id);
			if (!n) return skip("unknown-item", sourceId);
			outputNames.push(n);
		}

		// The recipe is named after the item it makes (its first output), because `outputAmount`
		// counts that item. Cell 2 sometimes names another item (93 rows: a weapon melted into
		// "Trace of Nature" is titled "Trace of Savagery"); those are listed in the report.
		const recipeName = outputNames[0];
		if (slug(recipeName) === "") return skip("unnameable", sourceId);
		const title = boldText(row[2]);
		if (title && title.toLowerCase() !== recipeName.toLowerCase()) {
			res.nameMismatches.push({ sourceId, recipe: title, item: recipeName });
		}

		// One slot per material: the same item twice is summed.
		const slots: { itemId: string; amount: number; gameId: number }[] = [];
		inputs.forEach((i, k) => {
			const existing = slots.find((s) => s.itemId.toLowerCase() === inputNames[k].toLowerCase());
			if (existing) {
				existing.amount += i.amount;
				res.mergedInputs++;
			} else slots.push({ itemId: inputNames[k], amount: i.amount, gameId: i.id });
		});

		const main = outputs[0];
		const recipe: ImportedRecipe = {
			id: "",
			name: recipeName,
			category: "processing",
			method: method.id,
			ingredients: slots,
			outputGameId: main.id,
			sourceId,
		};
		if (input.equipmentNames && slots.some((s) => input.equipmentNames!.has(s.itemId.toLowerCase()))) recipe.meltsGear = true;
		if (main.amount > 1) recipe.outputAmount = main.amount;
		if (main.amountMax !== undefined) {
			recipe.outputAmount = main.amount;
			recipe.outputAmountMax = main.amountMax;
			res.rangeRows++;
		}
		if (outputs.length < statedOutputs.length) res.repeatedOutputRows++;
		if (outputs.length > 1) {
			recipe.byproducts = outputs.slice(1).map((o, k) => ({
				itemId: outputNames[k + 1],
				amount: o.amount,
				...(o.amountMax !== undefined ? { amountMax: o.amountMax } : {}),
				gameId: o.id,
			}));
			res.byproductRows++;
		}

		inputs.forEach((i, k) => noteId(inputNames[k], i.id));
		outputs.forEach((o, k) => noteId(outputNames[k], o.id));

		const inputKey = slots.map((s) => s.itemId.toLowerCase()).sort().join("|");
		const fingerprint = JSON.stringify([
			method.id,
			recipeName.toLowerCase(),
			[...slots].map((s) => [s.itemId.toLowerCase(), s.amount]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
			recipe.outputAmount ?? 1,
			recipe.outputAmountMax ?? 0,
			(recipe.byproducts ?? []).map((b) => [b.itemId.toLowerCase(), b.amount]),
		]);
		candidates.push({ recipe, inputKey, fingerprint });
		res.byMethod[method.id] = (res.byMethod[method.id] ?? 0) + 1;
	});

	// Exact duplicates (same method, output, inputs, amounts and yield) are dropped: the later copy.
	const seen = new Set<string>();
	const unique: Candidate[] = [];
	for (const c of candidates) {
		if (seen.has(c.fingerprint)) {
			skip("duplicate", c.recipe.sourceId);
			res.byMethod[c.recipe.method]--;
			continue;
		}
		seen.add(c.fingerprint);
		unique.push(c);
	}

	// Ids. The first recipe of a (method, output) keeps the plain id. A later one adds the slug of
	// its sorted input names; if that is taken too (same inputs, other amounts) a counter follows.
	const taken = new Set<string>();
	for (const c of unique) {
		const base = `${c.recipe.method}_${slug(c.recipe.name)}`;
		let id = base;
		if (taken.has(id)) {
			id = `${base}__${slug(c.inputKey.replace(/\|/g, " ")) || "x"}`;
			let n = 2;
			while (taken.has(id)) id = `${base}__${slug(c.inputKey.replace(/\|/g, " ")) || "x"}_${n++}`;
			res.collisions.push({ id, base, sourceId: c.recipe.sourceId });
		}
		taken.add(id);
		c.recipe.id = id;
	}
	res.recipes = unique.map((c) => c.recipe);
	if (input.patch) {
		const { recipes: patched, ...done } = applyPatchOverrides(res.recipes, input.patch);
		res.recipes = patched;
		res.patch = done;
		res.byMethod = {};
		for (const r of patched) res.byMethod[r.method] = (res.byMethod[r.method] ?? 0) + 1;
	}

	// Primary per output name: the override (wins even for a gear recipe), else the first recipe
	// that does not melt gear, else none (the name is a plain material in the Planner).
	const overrides: Record<string, string> = {};
	for (const [k, v] of Object.entries(input.primaryOverrides ?? {})) {
		if (k.startsWith("_")) continue;
		overrides[k.toLowerCase()] = v;
	}
	const byName = new Map<string, ImportedRecipe[]>();
	for (const r of res.recipes) {
		const key = r.name.toLowerCase();
		const list = byName.get(key);
		if (list) list.push(r);
		else byName.set(key, [r]);
	}
	for (const [key, list] of byName) {
		const first = list.find((r) => !r.meltsGear);
		if (first) res.primaryByName.set(key, first.id);
		else res.gearOnlyNames.push(list[0].name);
		if (list.length > 1) res.multiRecipeNames.push({ name: list[0].name, count: list.length });
	}
	for (const [key, id] of Object.entries(overrides)) {
		const list = byName.get(key);
		const hit = list?.find((r) => r.id === id);
		if (!list || !hit) {
			throw new Error(`primary override "${key}" -> "${id}": no imported processing recipe with that id makes "${key}"`);
		}
		const defaultId = list.find((r) => !r.meltsGear)?.id;
		res.primaryByName.set(key, id);
		if (defaultId !== id) hit.primary = true;
		if (!defaultId) res.gearOnlyNames = res.gearOnlyNames.filter((n) => n.toLowerCase() !== key);
	}
	res.gearOnlyNames.sort((a, b) => a.localeCompare(b));
	res.multiRecipeNames.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	return res;
}

// ---------------------------------------------------------------------------
// Patch overrides: corrections the export lags behind on
// ---------------------------------------------------------------------------

/**
 * Hand-kept corrections from the game's patch notes (scripts/processing-patch-overrides.json), applied
 * to every fresh import so a rebuild does not bring back what a patch changed. Ids are the ids the
 * import assigns, so an override stays valid only while the export lists its rows in the same order.
 */
export interface PatchOverrides {
	/** Recipe ids the game removed. An id the export no longer lists is fine (the game caught up). */
	remove?: string[];
	/** Recipe id -> items made per action, where the export's number is wrong. */
	outputAmount?: Record<string, number>;
	/** Recipes the export lacks. The id must be new; no `outputGameId` or `sourceId` unless known. */
	add?: PatchRecipe[];
}

/** A recipe added by hand from the patch notes: no output item id and no source row to give. */
export type PatchRecipe = Omit<ImportedRecipe, "outputGameId" | "sourceId"> & { outputGameId?: number; sourceId?: number };

export interface PatchResult {
	removed: string[];
	amountSet: string[];
	added: string[];
	/** Ids named by `remove` that the export no longer lists. */
	removeMissing: string[];
	/** Ids named by `outputAmount` that no recipe has: the ids shifted, check the file. */
	amountMissing: string[];
}

/** Returns the patched list (a new array) and what was done. Throws when an added id is already taken. */
export function applyPatchOverrides(recipes: ImportedRecipe[], patch: PatchOverrides): PatchResult & { recipes: ImportedRecipe[] } {
	const ids = new Set(recipes.map((r) => r.id));
	const removeSet = new Set(patch.remove ?? []);
	const removeMissing = [...removeSet].filter((id) => !ids.has(id));
	const removed = [...removeSet].filter((id) => ids.has(id));
	let out = recipes.filter((r) => !removeSet.has(r.id));
	const amountSet: string[] = [];
	const amountMissing: string[] = [];
	for (const [id, n] of Object.entries(patch.outputAmount ?? {})) {
		if (id.startsWith("_")) continue;
		const hit = out.find((r) => r.id === id);
		if (!hit) {
			amountMissing.push(id);
			continue;
		}
		if (!Number.isInteger(n) || n < 1) throw new Error(`patch outputAmount "${id}": ${n} is not a whole number of at least 1`);
		if (n === 1) delete hit.outputAmount;
		else hit.outputAmount = n;
		amountSet.push(id);
	}
	const added: string[] = [];
	for (const r of patch.add ?? []) {
		if (out.some((o) => o.id === r.id)) throw new Error(`patch add "${r.id}": a processing recipe with that id already exists`);
		out = [...out, r as ImportedRecipe]; // the two fields it may lack are optional everywhere the app reads a recipe
		added.push(r.id);
	}
	return { recipes: out, removed, amountSet, added, removeMissing, amountMissing };
}

// ---------------------------------------------------------------------------
// Overlaps and cycles (for the report)
// ---------------------------------------------------------------------------

export interface ExistingRecipe {
	category: string;
	name: string;
}

/** Output names (lowercased) that an existing recipe also makes. The Planner prefers the existing one. */
export function findOverlaps(recipes: ImportedRecipe[], existing: ExistingRecipe[]): { name: string; categories: string[]; processing: number }[] {
	const byName = new Map<string, Set<string>>();
	for (const e of existing) {
		const key = e.name.toLowerCase();
		if (!byName.has(key)) byName.set(key, new Set());
		byName.get(key)!.add(e.category);
	}
	const counts = new Map<string, { name: string; n: number }>();
	for (const r of recipes) {
		const key = r.name.toLowerCase();
		if (!byName.has(key)) continue;
		const c = counts.get(key);
		if (c) c.n++;
		else counts.set(key, { name: r.name, n: 1 });
	}
	return [...counts.entries()]
		.map(([key, c]) => ({ name: c.name, categories: [...byName.get(key)!].sort(), processing: c.n }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Cycles among the primary processing recipes (the ones the Planner expands): a recipe whose
 * input is made, directly or through others, from its own output. `skipNames` are output names an
 * existing recipe wins (never expanded as processing). A self loop is a one-name cycle.
 */
export function findCycles(
	recipes: ImportedRecipe[],
	primaryByName: Map<string, string>,
	skipNames: Set<string> = new Set(),
): string[][] {
	const byId = new Map(recipes.map((r) => [r.id, r]));
	const nodes = [...primaryByName.entries()].filter(([k]) => !skipNames.has(k));
	const edges = new Map<string, string[]>();
	const known = new Set(nodes.map(([k]) => k));
	for (const [key, id] of nodes) {
		const r = byId.get(id);
		if (!r) continue;
		edges.set(key, r.ingredients.map((i) => i.itemId.toLowerCase()).filter((n) => known.has(n)));
	}
	// Tarjan's strongly connected components, iterative.
	let counter = 0;
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const cycles: string[][] = [];
	const nameOf = (key: string) => byId.get(primaryByName.get(key) ?? "")?.name ?? key;
	for (const [start] of nodes) {
		if (index.has(start)) continue;
		const work: { v: string; i: number }[] = [{ v: start, i: 0 }];
		index.set(start, counter);
		low.set(start, counter++);
		stack.push(start);
		onStack.add(start);
		while (work.length > 0) {
			const frame = work[work.length - 1];
			const out = edges.get(frame.v) ?? [];
			if (frame.i < out.length) {
				const w = out[frame.i++];
				if (!index.has(w)) {
					index.set(w, counter);
					low.set(w, counter++);
					stack.push(w);
					onStack.add(w);
					work.push({ v: w, i: 0 });
				} else if (onStack.has(w)) {
					low.set(frame.v, Math.min(low.get(frame.v)!, index.get(w)!));
				}
			} else {
				work.pop();
				if (work.length > 0) {
					const parent = work[work.length - 1].v;
					low.set(parent, Math.min(low.get(parent)!, low.get(frame.v)!));
				}
				if (low.get(frame.v) === index.get(frame.v)) {
					const scc: string[] = [];
					let w: string;
					do {
						w = stack.pop()!;
						onStack.delete(w);
						scc.push(w);
					} while (w !== frame.v);
					if (scc.length > 1 || (edges.get(scc[0]) ?? []).includes(scc[0])) {
						cycles.push(scc.map(nameOf).sort((a, b) => a.localeCompare(b)));
					}
				}
			}
		}
	}
	return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}
