/**
 * Planning for the item tooltip crawl and the substitution check (docs/ITEM_DATA_DESIGN.md, C2).
 * Pure and offline: `scripts/fetch_item_tooltips.mjs` (owner-run) and `scripts/build_item_text.mjs`
 * run this file directly under Node (type stripping), so it keeps to erasable TypeScript.
 *
 * Nothing here touches the network or the disk: the scripts read the files and pass the data in.
 */
import type { SubstitutionOption } from "./item-tooltip.ts";

export type Lang = "us" | "es";
export type Tier = "crafting" | "gathering" | "other";
export type Scope = "crafting" | "all";

/** Owner's data priority (2026-12-13): crafting first, gathering and hunting next, everything else last. */
export const TIER_ORDER: Tier[] = ["crafting", "gathering", "other"];

export const normalizeName = (name: string): string =>
	name
		.toLowerCase()
		.replace(/['‘’`´]/g, "")
		.replace(/\s+/g, " ")
		.trim();

// ── Tiers ──

interface RecipeLike {
	name: string;
	outputGameId?: number;
	ingredients?: Array<{ itemId: string; gameId?: number; alternatives?: unknown[] }>;
	byproducts?: Array<{ itemId: string; gameId?: number }>;
}

export interface TierInput {
	/** Every recipe of every recipe file (alchemy, cooking, draughts, processing, furniture). */
	recipes: RecipeLike[];
	/** Display names of gathering items and hunting loot. */
	gatheringNames: string[];
}

/** The lower-cased names and game ids of crafting items: outputs, ingredients, alternatives, byproducts. */
export function collectCrafting(recipes: RecipeLike[]): { keys: Set<string>; gameIds: Set<number> } {
	const keys = new Set<string>();
	const gameIds = new Set<number>();
	for (const r of recipes) {
		keys.add(r.name.toLowerCase());
		if (typeof r.outputGameId === "number") gameIds.add(r.outputGameId);
		for (const ing of r.ingredients ?? []) {
			keys.add(ing.itemId.toLowerCase());
			if (typeof ing.gameId === "number") gameIds.add(ing.gameId);
			for (const alt of ing.alternatives ?? []) {
				const name = (alt as { itemId?: unknown } | null)?.itemId;
				if (typeof name === "string") keys.add(name.toLowerCase());
			}
		}
		for (const b of r.byproducts ?? []) {
			keys.add(b.itemId.toLowerCase());
			if (typeof b.gameId === "number") gameIds.add(b.gameId);
		}
	}
	return { keys, gameIds };
}

/** Tier of every game id in `ids` (name key -> id). A name's best tier wins when several share an id. */
export function tierOfIds(ids: Record<string, number>, input: TierInput): Map<number, Tier> {
	const crafting = collectCrafting(input.recipes);
	const gathering = new Set(input.gatheringNames.map((n) => n.toLowerCase()));
	const rank = (t: Tier) => TIER_ORDER.indexOf(t);
	const out = new Map<number, Tier>();
	const put = (id: number, tier: Tier) => {
		const old = out.get(id);
		if (!old || rank(tier) < rank(old)) out.set(id, tier);
	};
	for (const [key, id] of Object.entries(ids)) {
		put(id, crafting.keys.has(key) ? "crafting" : gathering.has(key) ? "gathering" : "other");
	}
	const known = new Set(Object.values(ids));
	for (const id of crafting.gameIds) if (known.has(id)) put(id, "crafting");
	return out;
}

// ── The request plan ──

export interface PlanInput {
	tiers: Map<number, Tier>;
	scope: Scope;
	langs: Lang[];
	/** Ids that already have game text, per language (`text.en.json` / `text.es.json`). */
	haveText: Record<Lang, Set<number>>;
	/** Ids with a page in the cache, per language. */
	cached: Record<Lang, Set<number>>;
	/** Refetch pages that are already cached. */
	force: boolean;
	/** Ids to fetch even when cached (`--changed`); they join the normal plan. */
	changed?: Set<number> | null;
	/** Restrict to these ids (`--ids`). */
	only?: Set<number> | null;
	/** At most this many requests per language. */
	limit?: number;
}

export interface Request {
	id: number;
	lang: Lang;
	tier: Tier;
}

export interface Plan {
	requests: Request[];
	/** Explicitly requested ids with a pending request outside the scope in a selected language. */
	outOfScopeIds: number[];
	/** Requests per scope, language and tier, before `--limit` (what the dry run prints). */
	counts: Record<Scope, Record<Lang, { total: number; byTier: Record<Tier, number> }>>;
	/** Ids skipped because the cache already holds them. */
	alreadyCached: Record<Lang, number>;
}

const tiersIn = (scope: Scope): Tier[] => (scope === "crafting" ? ["crafting"] : TIER_ORDER);

/**
 * An id is wanted in a language when it has no game text yet, or when its text came from a
 * tooltip (a cache file exists). Cached pages are skipped unless `force`; `changed` ids are
 * always refetched. Order: tier, then language, then id, so a stopped run resumes where it was.
 */
export function buildPlan(input: PlanInput): Plan {
	const only = input.only ?? null;
	const outOfScopeIds = new Set<number>();
	const selectedTiers = tiersIn(input.scope);
	const counts = {} as Plan["counts"];
	const alreadyCached: Record<Lang, number> = { us: 0, es: 0 };
	const make = (): Plan["counts"][Scope][Lang] => ({ total: 0, byTier: { crafting: 0, gathering: 0, other: 0 } });
	for (const scope of ["crafting", "all"] as Scope[]) counts[scope] = { us: make(), es: make() };

	const wanted = (id: number, lang: Lang): boolean => {
		if (only && !only.has(id)) return false;
		return !input.haveText[lang].has(id) || input.cached[lang].has(id);
	};
	const pending = (id: number, lang: Lang): boolean =>
		input.force || !input.cached[lang].has(id) || !!input.changed?.has(id);

	for (const [id, tier] of input.tiers) {
		for (const lang of ["us", "es"] as Lang[]) {
			if (!wanted(id, lang)) continue;
			if (!pending(id, lang)) {
				if (selectedTiers.includes(tier)) alreadyCached[lang]++;
				continue;
			}
			if (only && !selectedTiers.includes(tier) && input.langs.includes(lang)) outOfScopeIds.add(id);
			for (const scope of ["crafting", "all"] as Scope[]) {
				if (!tiersIn(scope).includes(tier)) continue;
				counts[scope][lang].total++;
				counts[scope][lang].byTier[tier]++;
			}
		}
	}

	let requests: Request[] = [];
	for (const tier of selectedTiers) {
		for (const lang of input.langs) {
			const ids = [...input.tiers].filter(([, t]) => t === tier).map(([id]) => id).sort((a, b) => a - b);
			for (const id of ids) if (wanted(id, lang) && pending(id, lang)) requests.push({ id, lang, tier });
		}
	}
	if (input.limit !== undefined && Number.isFinite(input.limit)) {
		// Per language, so `--limit 5 --lang both` is a sample of both, not five English pages.
		const taken: Record<Lang, number> = { us: 0, es: 0 };
		requests = requests.filter((r) => taken[r.lang]++ < (input.limit as number));
	}
	return { requests, counts, alreadyCached, outOfScopeIds: [...outOfScopeIds].sort((a, b) => a - b) };
}

/** The ids `item-changes.md` lists as added or renamed and used by the app (removed ones need no page). */
export function parseChangedIds(markdown: string): number[] {
	const ids = new Set<number>();
	let reading = false;
	for (const line of markdown.split("\n")) {
		if (line.startsWith("## ")) reading = /^## (Added|Renamed), used by the app/.test(line);
		else if (reading) {
			const m = line.match(/^- id (\d+):/);
			if (m) ids.add(Number(m[1]));
		}
	}
	return [...ids].sort((a, b) => a - b);
}

/** `--ids` takes a file (one id or a JSON array) or a comma / space separated list. */
export function parseIdList(raw: string): number[] {
	const trimmed = raw.trim();
	if (trimmed.startsWith("[")) return (JSON.parse(trimmed) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
	return trimmed
		.split(/[\s,]+/)
		.map(Number)
		.filter((n) => Number.isInteger(n) && n > 0);
}

/** Estimated run time: one request per `delayMs` plus the time the server takes. */
export function estimateMinutes(requests: number, delayMs: number, serverMs = 250): number {
	return Math.ceil((requests * (delayMs + serverMs)) / 60_000);
}

// ── The substitution check ──

export interface UnverifiedAlternative {
	file: string;
	recipeId: string;
	recipe: string;
	ingredient: string;
	amount: number;
	alternative: string;
}

export type Verdict = "confirmed" | "not-listed" | "same-item" | "no-tooltip" | "no-output-id";

export interface CheckedAlternative {
	entry: UnverifiedAlternative;
	verdict: Verdict;
	/** The tooltip's own line, when it shows the pair. */
	line?: string;
}

/** Same item despite hyphen vs space and case ("X-y Z" and "X y Z"). Local on purpose: normalizeName is shared with the crawl plan and the tooltip cache. */
const foldName = (name: string): string => normalizeName(name).replace(/-/g, " ").replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string) => foldName(a) === foldName(b);
const showLine = (options: SubstitutionOption[]) => options.map((o) => `${o.name} x${o.amount}`).join(" OR ");

/**
 * Checks each unverified plain-name alternative against the "A xN OR B xM" lines of its
 * recipe's output tooltip. `confirmed` only when one line holds both the ingredient and the
 * alternative. Nothing is added to the recipes here: the report is for the owner.
 */
export function checkUnverified(
	entries: UnverifiedAlternative[],
	outputIdOf: (recipeName: string) => number | undefined,
	substitutionsOf: (id: number) => SubstitutionOption[][] | undefined,
): CheckedAlternative[] {
	return entries.map((entry) => {
		if (sameName(entry.ingredient, entry.alternative)) return { entry, verdict: "same-item" as Verdict };
		const id = outputIdOf(entry.recipe);
		if (id === undefined) return { entry, verdict: "no-output-id" as Verdict };
		const groups = substitutionsOf(id);
		if (groups === undefined) return { entry, verdict: "no-tooltip" as Verdict };
		const hit = groups.find(
			(g) => g.some((o) => sameName(o.name, entry.ingredient)) && g.some((o) => sameName(o.name, entry.alternative)),
		);
		return hit ? { entry, verdict: "confirmed" as Verdict, line: showLine(hit) } : { entry, verdict: "not-listed" as Verdict };
	});
}

export interface RecipeSlots {
	recipe: string;
	slots: Array<{ ingredient: string; alternatives: string[] }>;
}

export interface GameOnlySubstitution {
	recipe: string;
	ingredient: string;
	option: SubstitutionOption;
	line: string;
}

/**
 * Names the game uses for a family, not an item ("Coral of the same grade", "Wild Herb": its tooltip lists the members). No recipe slot
 * can hold one, and the family's members are already separate recipes or variants, so the report skips them.
 */
const FAMILY_NAMES = ["coral of the same grade", "wild herb"];

/**
 * Game substitutions the recipe file does not list: an option beside one of the recipe's ingredients that is no known alternative of it.
 * `siblingNames` are the ingredient and alternative names of the other recipes that share this recipe's name (variants): an option a
 * variant already uses as its own ingredient is covered, not a gap.
 */
export function findGameOnly(recipe: RecipeSlots, groups: SubstitutionOption[][], siblingNames: string[] = []): GameOnlySubstitution[] {
	const out: GameOnlySubstitution[] = [];
	for (const group of groups) {
		for (const slot of recipe.slots) {
			if (!group.some((o) => sameName(o.name, slot.ingredient))) continue;
			for (const option of group) {
				if (sameName(option.name, slot.ingredient)) continue;
				if (slot.alternatives.some((a) => sameName(a, option.name))) continue;
				if (siblingNames.some((n) => sameName(n, option.name))) continue;
				if (FAMILY_NAMES.includes(foldName(option.name))) continue;
				out.push({ recipe: recipe.recipe, ingredient: slot.ingredient, option, line: showLine(group) });
			}
		}
	}
	return out;
}

/** After this many 200 answers in a row that are not a tooltip, the crawl stops: the site is probably throttling (a 2026-12-15 run was served 57 minutes of them without a 403 or 429). */
export const SOFT_REFUSAL_LIMIT = 5;

export type Answer = "tooltip" | "not-tooltip" | "other";

/** One step of the soft-refusal guard: `run` is the count of consecutive non-tooltip 200s so far. Any other answer (a tooltip, a 404, a refusal) ends the run. */
export function softRefusalStep(run: number, answer: Answer, limit = SOFT_REFUSAL_LIMIT): { run: number; stop: boolean } {
	const next = answer === "not-tooltip" ? run + 1 : 0;
	return { run: next, stop: next >= limit };
}

// ── The x256 weight fault ──

type WeightLanguage = "us" | "es";

/**
 * On 2026-12-17 the source site served every tooltip "Weight" multiplied by 256 (25.61 for a 0.10 item, 3,225.60 for 12.60).
 * Evidence: 3,340 of 3,340 items with a faulty English page and a good Spanish page from 2026-12-15 satisfy
 * round(faulty / 256, 2) = good. In the 2026-12-22 batch, the same correction matched all four Spanish-only weights
 * against trusted local facts, and all 21 English weights had the same x256 pattern. On December 23, the Spanish pages
 * for 50806 and 50810 again showed 25.61 against trusted weights of 0.10. The later Spanish crawl matched
 * the existing weights of all 464 items at two-decimal precision. Each UTC fetch window is [from, until).
 */
export const WEIGHT_FAULT = {
	factor: 256,
	windows: [
		{ from: "2026-12-16T00:00:00Z", until: "2026-12-18T00:00:00Z" },
		{ from: "2026-12-22T09:29:49.694Z", until: "2026-12-22T09:30:13.154Z" },
		{ from: "2026-12-22T10:46:48.126Z", until: "2026-12-22T10:56:26.978Z", lang: "us", barterOverflow: true },
		{ from: "2026-12-22T10:56:30.001Z", until: "2026-12-22T11:07:10.725Z", lang: "es", barterOverflow: true },
		{ from: "2026-12-22T11:17:04.233Z", until: "2026-12-22T11:17:16.188Z", lang: "us" },
		{ from: "2026-12-22T11:17:19.151Z", until: "2026-12-22T11:17:37.260Z", lang: "es" },
		{ from: "2026-12-23T20:54:11.320Z", until: "2026-12-23T20:54:15.945Z", lang: "us" },
		{ from: "2026-12-23T20:54:16.959Z", until: "2026-12-23T20:54:25.200Z", lang: "es" },
		{ from: "2026-12-23T20:54:28.076Z", until: "2026-12-23T20:54:33.107Z", lang: "us" },
		{ from: "2026-12-23T20:54:35.109Z", until: "2026-12-23T20:54:40.166Z", lang: "es" },
		{ from: "2026-12-23T21:06:57.313Z", until: "2026-12-23T21:14:44.793Z", lang: "es" },
	],
} as const;

const weightFaultWindow = (fetchedAt: string | undefined, lang?: WeightLanguage) => {
	if (!fetchedAt) return undefined;
	const t = Date.parse(fetchedAt);
	return WEIGHT_FAULT.windows.find((window) =>
		(!("lang" in window) || window.lang === lang) &&
		t >= Date.parse(window.from) && t < Date.parse(window.until),
	);
};

export const inWeightFault = (fetchedAt: string | undefined, lang?: WeightLanguage): boolean =>
	weightFaultWindow(fetchedAt, lang) !== undefined;

/** Divide by 256 and round to two decimals during a verified fault window. */
export function correctWeight(weight: number, fetchedAt: string | undefined, id?: number, lang?: WeightLanguage): number {
	const window = weightFaultWindow(fetchedAt, lang);
	if (!window) return weight;
	// Barter tiers 6 and 7 weigh 2,000 LT. Their x256 fixed-point value wrapped to 82,503.27 LT.
	if ("barterOverflow" in window && window.barterOverflow &&
		weight === 82503.27 && id !== undefined && id >= 800201 && id <= 800248) return 2000;
	return Math.round((weight / WEIGHT_FAULT.factor) * 100) / 100;
}

export interface PageWeight {
	weight?: number;
	fetchedAt?: string;
}

/**
 * The weight for an item from its English and Spanish pages. A page outside the fault windows is trusted as it is, and
 * preferred (English first); otherwise the English page, then the Spanish one, corrected. `source` says which was used.
 */
export function resolveWeight(us?: PageWeight, es?: PageWeight, id?: number): { weight?: number; source: "us" | "es" | "us-corrected" | "es-corrected" | "none" } {
	const good = (p: PageWeight | undefined, lang: WeightLanguage): p is PageWeight & { weight: number } =>
		p?.weight !== undefined && !inWeightFault(p.fetchedAt, lang);
	if (good(us, "us")) return { weight: us.weight, source: "us" };
	if (good(es, "es")) return { weight: es.weight, source: "es" };
	if (us?.weight !== undefined) return { weight: correctWeight(us.weight, us.fetchedAt, id, "us"), source: "us-corrected" };
	if (es?.weight !== undefined) return { weight: correctWeight(es.weight, es.fetchedAt, id, "es"), source: "es-corrected" };
	return { source: "none" };
}

/** True when the English and Spanish weights (after correction) differ by more than the site's rounding: a future fault shows here. */
export function weightsDisagree(us?: PageWeight, es?: PageWeight, id?: number): boolean {
	if (us?.weight === undefined || es?.weight === undefined) return false;
	return Math.abs(correctWeight(us.weight, us.fetchedAt, id, "us") - correctWeight(es.weight, es.fetchedAt, id, "es")) > 0.005;
}
