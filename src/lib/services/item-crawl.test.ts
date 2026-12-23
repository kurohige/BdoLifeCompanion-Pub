import { describe, it, expect } from "vitest";
import {
	buildPlan,
	checkUnverified,
	estimateMinutes,
	findGameOnly,
	parseChangedIds,
	parseIdList,
	softRefusalStep,
	tierOfIds,
	type Lang,
	type Tier,
} from "./item-crawl";

const ids = { "mineral water": 1, beer: 2, silver: 3, "sea bream": 4, "black stone": 5, "iron ore": 6, "melted iron shard": 7 };
const tiers = tierOfIds(ids, {
	recipes: [
		{ name: "Beer", ingredients: [{ itemId: "Mineral Water", alternatives: [{ itemId: "Purified Water" }] }] },
		{ name: "Melted Iron Shard", ingredients: [{ itemId: "Iron Ore", gameId: 6 }] },
	],
	gatheringNames: ["Sea Bream"],
});

const none = (): Record<Lang, Set<number>> => ({ us: new Set(), es: new Set() });
const base = { tiers, scope: "all" as const, langs: ["us", "es"] as Lang[], haveText: none(), cached: none(), force: false };

describe("tierOfIds", () => {
	it("puts recipe names, ingredients and game ids first, gathering next, the rest last", () => {
		expect(tiers.get(2)).toBe("crafting");
		expect(tiers.get(1)).toBe("crafting");
		expect(tiers.get(6)).toBe("crafting");
		expect(tiers.get(4)).toBe("gathering");
		expect(tiers.get(3)).toBe("other");
		expect(tiers.get(5)).toBe("other");
	});
});

describe("buildPlan", () => {
	it("orders by tier, then language, then id, and counts per scope", () => {
		const plan = buildPlan(base);
		expect(plan.requests.map((r) => `${r.tier}:${r.lang}:${r.id}`)).toEqual([
			"crafting:us:1", "crafting:us:2", "crafting:us:6", "crafting:us:7",
			"crafting:es:1", "crafting:es:2", "crafting:es:6", "crafting:es:7",
			"gathering:us:4", "gathering:es:4",
			"other:us:3", "other:us:5", "other:es:3", "other:es:5",
		]);
		expect(plan.counts.crafting.us.total).toBe(4);
		expect(plan.counts.all.us.total).toBe(7);
		expect(plan.counts.all.es.byTier).toEqual({ crafting: 4, gathering: 1, other: 2 });
	});

	it("scope crafting leaves the other tiers out", () => {
		const plan = buildPlan({ ...base, scope: "crafting" });
		expect(new Set(plan.requests.map((r) => r.tier))).toEqual(new Set<Tier>(["crafting"]));
		expect(plan.requests).toHaveLength(8);
		expect(plan.outOfScopeIds).toEqual([]);
	});

	it("reports pending explicit ids excluded by scope, including a partial match", () => {
		const input = { ...base, only: new Set([2, 4, 5]) };
		const crafting = buildPlan({ ...input, scope: "crafting" });
		expect(crafting.requests.map((r) => r.id)).toEqual([2, 2]);
		expect(crafting.outOfScopeIds).toEqual([4, 5]);
		expect(buildPlan(input).outOfScopeIds).toEqual([]);
	});

	it("ignores cached or fulfilled ids and pending requests in unselected languages", () => {
		const plan = buildPlan({
			...base,
			scope: "crafting",
			langs: ["us"],
			only: new Set([3, 4, 5]),
			cached: { us: new Set([3]), es: new Set() },
			haveText: { us: new Set([4, 5]), es: new Set() },
		});
		expect(plan.requests).toEqual([]);
		expect(plan.outOfScopeIds).toEqual([]);
	});

	it("ignores explicit crafting ids omitted by the limit alone", () => {
		const plan = buildPlan({ ...base, scope: "crafting", langs: ["us"], only: new Set([1, 2]), limit: 1 });
		expect(plan.requests.map((r) => r.id)).toEqual([1]);
		expect(plan.outOfScopeIds).toEqual([]);
	});

	it("skips ids that already have English text but still wants them in Spanish", () => {
		const plan = buildPlan({ ...base, haveText: { us: new Set([1, 2]), es: new Set() } });
		expect(plan.requests.filter((r) => r.lang === "us" && r.tier === "crafting").map((r) => r.id)).toEqual([6, 7]);
		expect(plan.requests.filter((r) => r.lang === "es" && r.tier === "crafting")).toHaveLength(4);
	});

	it("resumes from the cache and refetches with force", () => {
		const cached = { us: new Set([1, 2, 6, 7]), es: new Set<number>() };
		const resumed = buildPlan({ ...base, cached });
		expect(resumed.requests.filter((r) => r.lang === "us" && r.tier === "crafting")).toHaveLength(0);
		expect(resumed.alreadyCached.us).toBe(4);
		const forced = buildPlan({ ...base, cached, force: true });
		expect(forced.requests.filter((r) => r.lang === "us" && r.tier === "crafting")).toHaveLength(4);
	});

	it("keeps a cached page's id wanted when its text came from a tooltip (force must refetch it)", () => {
		const plan = buildPlan({ ...base, haveText: { us: new Set([2]), es: new Set() }, cached: { us: new Set([2]), es: new Set() }, force: true });
		expect(plan.requests.some((r) => r.lang === "us" && r.id === 2)).toBe(true);
	});

	it("--changed refetches those ids even when cached", () => {
		const plan = buildPlan({ ...base, langs: ["us"], cached: { us: new Set([1, 2, 3]), es: new Set() }, changed: new Set([2]) });
		expect(plan.requests.some((r) => r.id === 2)).toBe(true);
		expect(plan.requests.some((r) => r.id === 1)).toBe(false);
	});

	it("--ids and --limit narrow the plan; --lang us leaves Spanish out", () => {
		const plan = buildPlan({ ...base, langs: ["us"], only: new Set([2, 3, 4]), limit: 2 });
		expect(plan.requests.map((r) => r.id)).toEqual([2, 4]);
		expect(plan.requests.every((r) => r.lang === "us")).toBe(true);
	});

	it("--limit counts per language, so a sample covers both", () => {
		const plan = buildPlan({ ...base, limit: 2 });
		expect(plan.requests.map((r) => `${r.lang}:${r.id}`)).toEqual(["us:1", "us:2", "es:1", "es:2"]);
	});
});

describe("parseChangedIds", () => {
	const md = [
		"# Item list changes",
		"## Added, used by the app (2)",
		"- id 10: New Thing (g1)",
		"- id 11: Another (g0)",
		"## Added, other (1; first 200)",
		"- 99: Not Ours",
		"## Removed, used by the app (1)",
		"- id 20: Gone",
		"## Renamed, used by the app (1)",
		"- id 30: Old -> New",
	].join("\n");
	it("reads added and renamed ids used by the app only", () => {
		expect(parseChangedIds(md)).toEqual([10, 11, 30]);
	});
	it("reads nothing from the first-run note", () => {
		expect(parseChangedIds("# Item list changes\n\nNo previous list: first run.")).toEqual([]);
	});
});

describe("parseIdList / estimateMinutes", () => {
	it("reads lists and JSON arrays", () => {
		expect(parseIdList("9213, 9059 4001")).toEqual([9213, 9059, 4001]);
		expect(parseIdList("[1, 2, \"3\"]")).toEqual([1, 2, 3]);
	});
	it("estimates from the delay", () => {
		expect(estimateMinutes(600, 1500, 0)).toBe(15);
	});
});

describe("softRefusalStep", () => {
	it("stops on the fifth non-tooltip answer in a row", () => {
		let run = 0;
		const stops: boolean[] = [];
		for (let i = 0; i < 5; i++) {
			const s = softRefusalStep(run, "not-tooltip");
			run = s.run;
			stops.push(s.stop);
		}
		expect(stops).toEqual([false, false, false, false, true]);
	});

	it("starts again after a tooltip or any other answer", () => {
		expect(softRefusalStep(4, "tooltip")).toEqual({ run: 0, stop: false });
		expect(softRefusalStep(3, "other")).toEqual({ run: 0, stop: false });
		expect(softRefusalStep(4, "not-tooltip").stop).toBe(true);
		expect(softRefusalStep(0, "not-tooltip", 1).stop).toBe(true);
	});
});

describe("substitution check", () => {
	const entries = [
		{ file: "f", recipeId: "beer", recipe: "Beer", ingredient: "Mineral Water", amount: 6, alternative: "Purified Water" },
		{ file: "f", recipeId: "beer", recipe: "Beer", ingredient: "Mineral Water", amount: 6, alternative: "Honey" },
		{ file: "f", recipeId: "weenie", recipe: "Weenie Elixir", ingredient: "Monk's Branch", amount: 5, alternative: "Monk’s Branch" },
		{ file: "f", recipeId: "x", recipe: "Unknown Dish", ingredient: "A", amount: 1, alternative: "B" },
		{ file: "f", recipeId: "y", recipe: "Untouched", ingredient: "A", amount: 1, alternative: "B" },
	];
	const groups = new Map([[2, [[{ name: "Mineral Water", amount: 6 }, { name: "Purified Water", amount: 3 }]]]]);
	const result = checkUnverified(
		entries,
		(name) => ({ beer: 2, untouched: 99 })[name.toLowerCase()],
		(id) => groups.get(id),
	);
	it("confirms only a pair that shares one OR line", () => {
		expect(result.map((r) => r.verdict)).toEqual(["confirmed", "not-listed", "same-item", "no-output-id", "no-tooltip"]);
		expect(result[0].line).toBe("Mineral Water x6 OR Purified Water x3");
	});

	it("treats hyphen and case variants as the same item, other names as different", () => {
		const pair = (ingredient: string, alternative: string) => ({ file: "f", recipeId: "r", recipe: "R", ingredient, amount: 1, alternative });
		const out = checkUnverified(
			[pair("Blue Widget", "Blue-widget"), pair("Red-Spotted Gizmo", "red spotted gizmo"), pair("Blue Widget", "Green Widget")],
			() => undefined,
			() => undefined,
		);
		expect(out.map((r) => r.verdict)).toEqual(["same-item", "same-item", "no-output-id"]);
	});

	it("finds game substitutions the recipe file lacks", () => {
		const found = findGameOnly(
			{ recipe: "Beer", slots: [{ ingredient: "Mineral Water", alternatives: [] }, { ingredient: "Sugar", alternatives: [] }] },
			groups.get(2)!,
		);
		expect(found).toHaveLength(1);
		expect(found[0].option).toEqual({ name: "Purified Water", amount: 3 });
		expect(
			findGameOnly({ recipe: "Beer", slots: [{ ingredient: "Mineral Water", alternatives: ["purified water"] }] }, groups.get(2)!),
		).toEqual([]);
	});

	it("does not list an option that a same-named variant already uses as its own ingredient", () => {
		const line = [{ name: "Mystical Parchment", amount: 10 }, { name: "Supreme Hide", amount: 100 }];
		const slots = [{ ingredient: "Mystical Parchment", alternatives: [] }];
		expect(findGameOnly({ recipe: "Blessing", slots }, [line])).toHaveLength(1);
		expect(findGameOnly({ recipe: "Blessing", slots }, [line], ["supreme hide", "Gold"])).toEqual([]);
	});

	it("does not list a family name the game uses for a group of items", () => {
		const line = [{ name: "Prairie Green Coral", amount: 5 }, { name: "Coral of the same grade", amount: 5 }];
		expect(findGameOnly({ recipe: "Jade Coral Ingot", slots: [{ ingredient: "Prairie Green Coral", alternatives: [] }] }, [line])).toEqual([]);
	});
});
