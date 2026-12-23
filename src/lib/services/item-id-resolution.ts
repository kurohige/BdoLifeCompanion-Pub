/**
 * Item id resolution: turns every item name the app uses into a game id.
 *
 * Pure and build-time only. Used by `scripts/build_item_ids.mjs` (which Node runs
 * directly, so this file keeps to erasable TypeScript: no enums or
 * parameter properties) and by its tests. The app itself does not import it.
 *
 * Resolution order for a name, first hit wins (docs/ITEM_DATA_DESIGN.md, section 1):
 *  1. override        an entry in item-id-overrides.json: an id pin, or a group pin
 *                     ("group-override", for category names such as Flour). A group pin
 *                     beats an id pin and any group the slots would have derived; both are
 *                     noted on the decision so the report can show what was replaced.
 *  2. file-id         an id one of our own data files carries for this name, when the
 *                     item list knows it and its game name agrees (apostrophes and case
 *                     ignored). "tiebreak-file-id" when the name also belongs to other ids.
 *                     Several agreeing file ids: the lowest, but a knowledge entry loses to a real
 *                     item. Processing recipes carry the bdocodex export's ids (`outputGameId`,
 *                     `gameId` on ingredients and byproducts); they count as file ids like any other.
 *                     An id whose game name does NOT agree is used only when no item has
 *                     our name at all ("file-id-renamed"). Explicit barter and treasure IDs
 *                     identify specific variants even when the display name names another item.
 *  3. name            the only item with that name
 *  4. tiebreak-lowest several items share the name and no data file settles it: lowest id,
 *                     skipping knowledge entries (`knowledge: true`) when a real item shares the name
 *  5. group           no item has the name, but its slots list alternatives
 *  6. unresolved      none of the above
 */
import type { BarterItemsData, LandGoodsData, ShipMaterialRecipesData, ShipUpgradesData } from "$lib/models/bartering";
import type { TreasuresData } from "$lib/stores/treasure";
import { shipMaterialName, shipStageName } from "./ship-item-names.ts";

export interface ItemListEntry {
	id: number;
	name: string;
	grade?: number;
	/** A knowledge entry (bdocodex icon `know_icon`): shares the name of the real item, never the one to pick. */
	knowledge?: boolean;
}

/** An id one of our data files carries, with the file it came from (for the report). */
export interface FileId {
	id: number;
	file: string;
	explicit?: true;
}

/** One distinct item name used by the app, with everything the data says about it. */
export interface NameEntry {
	/** inventoryKey(name): lowercased display name. */
	key: string;
	/** First spelling seen. */
	name: string;
	fileIds: FileId[];
	/** Names of object-format alternatives on slots that name this item (group members). */
	alternativeNames: string[];
}

export type ResolutionRule =
	| "override"
	| "file-id"
	| "tiebreak-file-id"
	| "file-id-renamed"
	| "explicit-file-id"
	| "name"
	| "tiebreak-lowest"
	| "group"
	| "group-override"
	| "unresolved";

export interface Decision {
	key: string;
	name: string;
	rule: ResolutionRule;
	id?: number;
	/** Every id that was in play (name matches and file ids), for the report. */
	candidates: number[];
	/** Plain-language remarks (a file id that disagrees, an override for an unknown id). */
	notes: string[];
}

/** A hand-written group in item-id-overrides.json: members are item names. */
export interface GroupOverride {
	label: string;
	members: string[];
}

export interface ResolvedGroup {
	label: string;
	members: string[];
	/**
	 * Only on override groups: lowercased member name -> game id, for every member. A member
	 * need not be an item the app uses elsewhere (a Wheat Flour that no recipe names), so its
	 * id lives here instead of in `ids`.
	 */
	memberIds?: Record<string, number>;
}

export interface Resolution {
	ids: Record<string, number>;
	groups: Record<string, ResolvedGroup>;
	unresolved: string[];
	decisions: Decision[];
	/** Override-group members no item in the list matches: the override needs fixing. */
	problems: string[];
}

export function inventoryKeyOf(name: string): string {
	return name.toLowerCase();
}

/** Lowercase, apostrophes removed, spaces collapsed: "Hunters Salad" equals "Hunter's Salad". */
export function normalizeName(name: string): string {
	return name
		.toLowerCase()
		.replace(/['‘’`´]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

// ---------------------------------------------------------------------------
// Collecting the names the app uses
// ---------------------------------------------------------------------------

interface RecipeLike {
	name: string;
	bdolytics_id?: number;
	/** Processing: the export's id for the output item. */
	outputGameId?: number;
	ingredients?: Array<{ itemId: string; gameId?: number; alternatives?: unknown[] }>;
	byproducts?: Array<{ itemId: string; gameId?: number }>;
}
interface RecipeFileLike {
	recipes: RecipeLike[];
}
interface CatalogItemLike {
	name: string;
	source_id?: number;
}
interface CatalogFileLike {
	items: Record<string, CatalogItemLike>;
}

export interface ItemDataFiles {
	/** Every recipe file by name (cooking, alchemy, draughts, furniture, processing, ...). */
	recipes: Record<string, RecipeFileLike>;
	grinding: CatalogFileLike;
	hunting: CatalogFileLike;
	gathering: CatalogFileLike;
	barterItems?: BarterItemsData;
	landGoods?: LandGoodsData;
	shipUpgrades?: ShipUpgradesData;
	shipMaterials?: ShipMaterialRecipesData;
	treasures?: TreasuresData;
}

/**
 * Every distinct item name in recipes (outputs, ingredients, object alternatives),
 * grinding, hunting, gathering, barter, land goods, ship upgrades and treasure.
 */
export function collectItemNames(data: ItemDataFiles): NameEntry[] {
	const entries = new Map<string, NameEntry>();

	const touch = (name: string): NameEntry => {
		const key = inventoryKeyOf(name);
		let e = entries.get(key);
		if (!e) {
			e = { key, name, fileIds: [], alternativeNames: [] };
			entries.set(key, e);
		}
		return e;
	};
	const addId = (e: NameEntry, id: unknown, file: string, explicit?: true) => {
		if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return;
		if (!e.fileIds.some((f) => f.id === id && f.file === file)) e.fileIds.push({ id, file, ...(explicit && { explicit }) });
	};

	for (const [cat, file] of Object.entries(data.recipes)) {
		for (const recipe of file.recipes) {
			addId(touch(recipe.name), recipe.bdolytics_id, `recipes/${cat}.json bdolytics_id`);
			addId(touch(recipe.name), recipe.outputGameId, `recipes/${cat}.json outputGameId`);
			for (const ing of recipe.ingredients ?? []) {
				const e = touch(ing.itemId);
				addId(e, ing.gameId, `recipes/${cat}.json gameId`);
				for (const alt of ing.alternatives ?? []) {
					if (typeof alt === "object" && alt !== null && typeof (alt as { itemId?: unknown }).itemId === "string") {
						const altName = (alt as { itemId: string }).itemId;
						touch(altName);
						const altKey = inventoryKeyOf(altName);
						if (!e.alternativeNames.some((n) => inventoryKeyOf(n) === altKey)) e.alternativeNames.push(altName);
					}
				}
			}
		}
	}

	// Byproduct ids only enrich a name some other slot already uses: a byproduct never adds a name.
	for (const [cat, file] of Object.entries(data.recipes)) {
		for (const recipe of file.recipes) {
			for (const b of recipe.byproducts ?? []) {
				const e = entries.get(inventoryKeyOf(b.itemId));
				if (e) addId(e, b.gameId, `recipes/${cat}.json byproduct gameId`);
			}
		}
	}

	const catalogs: Array<[string, CatalogFileLike]> = [
		["grinding/grindspots.json source_id", data.grinding],
		["hunting/huntingspots.json source_id", data.hunting],
		["gathering/gathering-items.json source_id", data.gathering],
	];
	for (const [label, file] of catalogs) {
		for (const item of Object.values(file.items)) addId(touch(item.name), item.source_id, label);
	}

	for (const item of data.barterItems?.items ?? []) addId(touch(item.name), item.codexId, "bartering/barter-items.json codexId", true);
	for (const item of data.landGoods?.items ?? []) addId(touch(item.name), item.marketId, "bartering/land-goods.json marketId");
	for (const treasure of data.treasures?.treasures ?? []) {
		for (const piece of treasure.pieces) addId(touch(piece.name), piece.itemId, "treasures/treasures.json itemId", true);
	}
	for (const path of data.shipUpgrades?.paths ?? []) {
		touch(shipStageName(path.label));
		for (const stage of path.stages) {
			touch(shipStageName(stage.name));
			for (const item of stage.materials) touch(shipMaterialName(item.name, path.variant, stage.id));
		}
	}
	for (const recipe of Object.values(data.shipMaterials?.recipes ?? {})) {
		// Enhancement rows are aliases for stage material already collected with its variant.
		if (recipe.method !== "enhance") touch(recipe.name);
		for (const item of recipe.ingredients) touch(item.name);
		if (recipe.massProcess?.extra) touch(recipe.massProcess.extra.name);
		if (recipe.alternative) touch(recipe.alternative.exchangeWith);
	}

	return [...entries.values()];
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

export function resolveItemIds(
	entries: NameEntry[],
	list: ItemListEntry[],
	overrides: Record<string, number> = {},
	groupOverrides: Record<string, GroupOverride> = {},
): Resolution {
	const byId = new Map<number, ItemListEntry>();
	const byName = new Map<string, number[]>();
	for (const item of list) {
		byId.set(item.id, item);
		const n = normalizeName(item.name);
		const arr = byName.get(n);
		if (arr) arr.push(item.id);
		else byName.set(n, [item.id]);
	}
	for (const arr of byName.values()) arr.sort((a, b) => a - b);

	const overrideByKey = new Map<string, number>();
	for (const [k, v] of Object.entries(overrides)) overrideByKey.set(inventoryKeyOf(k), v);

	const groupOverrideByKey = new Map<string, GroupOverride>();
	for (const [k, v] of Object.entries(groupOverrides)) groupOverrideByKey.set(inventoryKeyOf(k), v);

	const result: Resolution = { ids: {}, groups: {}, unresolved: [], decisions: [], problems: [] };

	for (const e of entries) {
		const nameIds = byName.get(normalizeName(e.name)) ?? [];
		const knownFileIds = [...new Set(e.fileIds.map((f) => f.id).filter((id) => byId.has(id)))].sort((a, b) => a - b);
		const notes: string[] = [];
		const candidates = [...new Set([...nameIds, ...knownFileIds])].sort((a, b) => a - b);

		for (const f of e.fileIds) {
			if (!byId.has(f.id)) notes.push(`${f.file} carries id ${f.id}, which the item list does not know`);
		}

		const decide = (rule: ResolutionRule, id?: number): void => {
			result.decisions.push({ key: e.key, name: e.name, rule, id, candidates, notes });
			if (id !== undefined) result.ids[e.key] = id;
		};

		// 1a. group override
		const go = groupOverrideByKey.get(e.key);
		if (go !== undefined) {
			const memberIds: Record<string, number> = {};
			const members = go.members.map(inventoryKeyOf);
			for (const m of members) {
				const ids = byName.get(normalizeName(m)) ?? [];
				if (ids.length === 0) {
					result.problems.push(`group "${e.name}": member "${m}" matches no item in the list`);
					continue;
				}
				if (ids.length > 1) notes.push(`member "${m}" shares its name with ${ids.join(", ")}; lowest id ${ids[0]} chosen`);
				memberIds[m] = ids[0];
			}
			if (overrideByKey.has(e.key)) notes.push(`an id override for this name exists and was ignored: the group override wins`);
			if (e.alternativeNames.length > 0) {
				notes.push(`replaces the group derived from the slots (${e.alternativeNames.join(", ")})`);
			}
			if (nameIds.length > 0 || knownFileIds.length > 0) {
				notes.push(`replaces the item match (${[...new Set([...nameIds, ...knownFileIds])].join(", ")})`);
			}
			result.groups[e.key] = { label: go.label, members, memberIds };
			result.decisions.push({ key: e.key, name: e.name, rule: "group-override", candidates, notes });
			continue;
		}

		// 1b. id override
		const ov = overrideByKey.get(e.key);
		if (ov !== undefined) {
			if (!byId.has(ov)) notes.push(`override id ${ov} is not in the item list`);
			else if (normalizeName(byId.get(ov)!.name) !== normalizeName(e.name)) {
				notes.push(`override id ${ov} is "${byId.get(ov)!.name}" in the game`);
			}
			decide("override", ov);
			continue;
		}

		// Barter (tier) and treasure (drop location) files identify specific item variants.
		const explicit = [...new Set(e.fileIds.filter((f) => f.explicit && byId.has(f.id)).map((f) => f.id))];
		if (explicit.length === 1) {
			const [id] = explicit;
			if (!nameIds.includes(id)) notes.push(`game calls id ${id} "${byId.get(id)!.name}"`);
			decide("explicit-file-id", id);
			continue;
		}

		// 2. an id our own data already carries
		const agreeing = knownFileIds.filter((id) => nameIds.includes(id));
		if (agreeing.length > 0) {
			if (agreeing.length > 1) notes.push(`data files disagree: ${agreeing.join(", ")} all carry this name`);
			const chosen = agreeing.find((id) => !byId.get(id)!.knowledge) ?? agreeing[0];
			decide(nameIds.length > 1 ? "tiebreak-file-id" : "file-id", chosen);
			continue;
		}
		if (knownFileIds.length > 0 && nameIds.length === 0) {
			const id = knownFileIds[0];
			notes.push(`game calls id ${id} "${byId.get(id)!.name}"`);
			decide("file-id-renamed", id);
			continue;
		}
		if (knownFileIds.length > 0) {
			for (const id of knownFileIds) {
				notes.push(`our data says ${id} ("${byId.get(id)!.name}"), but that is a different item; the name match won`);
			}
		}

		// 3 + 4. exact name
		if (nameIds.length === 1) {
			decide("name", nameIds[0]);
			continue;
		}
		if (nameIds.length > 1) {
			// A knowledge entry shares the real item's name; skip it unless nothing else has the name.
			const real = nameIds.filter((id) => !byId.get(id)!.knowledge);
			decide("tiebreak-lowest", (real.length > 0 ? real : nameIds)[0]);
			continue;
		}

		// 5. group, else 6. unresolved
		if (e.alternativeNames.length > 0) {
			result.groups[e.key] = { label: e.name, members: e.alternativeNames.map(inventoryKeyOf) };
			decide("group");
			continue;
		}
		result.unresolved.push(e.key);
		decide("unresolved");
	}

	const used = new Set(entries.map((e) => e.key));
	for (const k of groupOverrideByKey.keys()) {
		if (!used.has(k)) result.problems.push(`group override "${k}" is not an item name the app uses`);
	}

	return result;
}

// ---------------------------------------------------------------------------
// Item list changes between two downloads
// ---------------------------------------------------------------------------

export interface ListChanges {
	added: ItemListEntry[];
	removed: ItemListEntry[];
	renamed: Array<{ id: number; from: string; to: string }>;
}

export function diffItemLists(previous: ItemListEntry[], next: ItemListEntry[]): ListChanges {
	const prev = new Map(previous.map((i) => [i.id, i]));
	const cur = new Map(next.map((i) => [i.id, i]));
	const added: ItemListEntry[] = [];
	const removed: ItemListEntry[] = [];
	const renamed: ListChanges["renamed"] = [];
	for (const item of next) {
		const old = prev.get(item.id);
		if (!old) added.push(item);
		else if (old.name !== item.name) renamed.push({ id: item.id, from: old.name, to: item.name });
	}
	for (const item of previous) if (!cur.has(item.id)) removed.push(item);
	return { added, removed, renamed };
}
