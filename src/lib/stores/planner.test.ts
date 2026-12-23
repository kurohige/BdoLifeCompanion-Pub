import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

vi.mock("$lib/stores/settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("./settings", async () => {
	const { writable } = await import("svelte/store");
	return { settingsStore: writable({ favorites: [] }) };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("$lib/services/persistence", () => ({
	loadInventory: vi.fn(),
	saveInventory: vi.fn(),
}));

import { RecipeCatalog } from "$lib/models/recipe-catalog";
import { catalogsStore } from "./recipes";
import { inventoryStore } from "./inventory";
import {
	plannerPlansStore,
	activePlanIdStore,
	inventoryAwareStore,
	includeProcessingStore,
	plannerTreeStore,
	shoppingListStore,
	craftingStepsStore,
	recipeIndexStore,
	allRecipesStore,
} from "./planner";

function recipe(id: string, name: string, ingredients: Array<[string, number]>) {
	return {
		id,
		name,
		category: "cooking",
		ingredients: ingredients.map(([itemId, amount]) => ({ itemId, amount })),
	};
}

function setup(
	recipes: ReturnType<typeof recipe>[],
	inv: Record<string, number>,
	goal: [string, string],
	quantity = 1,
) {
	catalogsStore.set(
		new Map([["cooking", new RecipeCatalog("cooking", recipes as never, new Map())]]),
	);
	inventoryStore.set(new Map(Object.entries(inv)));
	plannerPlansStore.set([
		{
			id: "p1",
			goalRecipeId: goal[0],
			goalRecipeName: goal[1],
			goalCategory: "cooking",
			goalQuantity: quantity,
			completedSteps: [],
			createdAt: "",
			updatedAt: "",
		} as never,
	]);
	activePlanIdStore.set("p1");
	inventoryAwareStore.set(true);
}

const need = (name: string) =>
	get(shoppingListStore).find((i) => i.name.toLowerCase() === name.toLowerCase());

const step = (id: string) => get(craftingStepsStore).find((entry) => entry.recipeId === id);

const base = () => [
	recipe("goal", "Goal", [["A", 1], ["B", 1]]),
	recipe("a", "A", [["X", 1]]),
	recipe("b", "B", [["X", 1]]),
	recipe("x", "X", [["Raw x", 10]]),
];

describe("planner substitutes", () => {
	function withOptions(id: string, name: string, primary = "Starch", amount = 5) {
		const r = recipe(id, name, []);
		return { ...r, ingredients: [{ itemId: primary, amount, alternatives: [
			{ itemId: "Wheat", amount: 5 }, { itemId: "Barley", amount: 5 },
		] }] };
	}

	it("uses complete batches only and keeps Have tied to the listed stock", () => {
		const beer = withOptions("beer", "Beer");
		setup([beer], { wheat: 2, barley: 3 }, ["beer", "Beer"]);
		expect(need("Starch")?.deficit).toBe(5);
		setup([beer], { wheat: 7, barley: 8, starch: 2 }, ["beer", "Beer"], 3);
		const substitutes = [{ name: "Wheat", quantity: 5 }, { name: "Barley", quantity: 5 }];
		expect(need("Starch")).toMatchObject({ inventoryQuantity: 2, quantityNeeded: 15, deficit: 3, substitutes });
		expect(step("beer")?.ingredients[0].substitutes).toEqual(substitutes);
		expect(get(inventoryStore).get("wheat")).toBe(7);
		inventoryAwareStore.set(false);
		expect(need("Starch")?.deficit).toBe(13);
		expect(need("Starch")?.substitutes).toBeUndefined();
	});

	it("prefers direct batches, spends substitutes once and aggregates repeated leaves", () => {
		const plan = [recipe("goal", "Goal", [["A", 1], ["B", 1]]), withOptions("a", "A"), withOptions("b", "B")];
		setup(plan, { starch: 5, wheat: 10 }, ["goal", "Goal"], 2);
		expect(need("Starch")).toMatchObject({ deficit: 5, substitutes: [{ name: "Wheat", quantity: 10 }] });
		const branches = get(plannerTreeStore)!.children;
		expect(branches.map((node) => node.children[0].substitutes)).toEqual([
			[{ name: "Wheat", quantity: 5 }], [{ name: "Wheat", quantity: 5 }],
		]);
		expect(need("Starch")?.substitutes?.[0].quantity).toBe(10);
	});

	it("applies the slot ratio before expanding an intermediate and leaves the remainder for later needs", () => {
		const goal = withOptions("goal", "Goal", "Mix", 3);
		const mix = recipe("mix", "Mix", [["Wheat", 2]]);
		setup([goal, mix], { wheat: 6, mix: 1 }, ["goal", "Goal"], 2);
		expect(step("mix")?.quantity).toBe(2);
		expect(need("Wheat")?.deficit).toBe(3);
		expect(step("goal")?.ingredients[0].substitutes).toEqual([{ name: "Wheat", quantity: 5 }]);
		setup([goal, mix], { wheat: 5 }, ["goal", "Goal"]);
		expect(step("mix")).toBeUndefined();
		expect(need("Wheat")?.deficit ?? 0).toBe(0);
	});

	it("never invents a rate from a group display list", () => {
		setup([recipe("goal", "Goal", [["Meat", 3]])], { "deer meat": 50 }, ["goal", "Goal"]);
		expect(need("Meat")?.deficit).toBe(3);
	});
});

describe("planner held-stock deduction", () => {
	beforeEach(() => {
		plannerPlansStore.set([]);
		activePlanIdStore.set(null);
	});

	it("deducts a shared intermediate once (hunter repro)", () => {
		setup(base(), { x: 1 }, ["goal", "Goal"]);
		expect(need("Raw x")?.quantityNeeded).toBe(10);
		expect(need("Raw x")?.deficit).toBe(10);
	});

	it("held stock covering both branches needs no raw", () => {
		setup(base(), { x: 2 }, ["goal", "Goal"]);
		expect(need("Raw x")?.deficit ?? 0).toBe(0);
	});

	it("held stock covering one and a half branches", () => {
		setup(base(), { x: 1.5 }, ["goal", "Goal"]);
		// X needed 2, held 1.5 -> 0.5 X to craft -> 5 raw
		expect(need("Raw x")?.deficit).toBeCloseTo(5);
	});

	it("goal quantity 3, held 4 of X, needs 6 X total -> 2 X to craft", () => {
		setup(base(), { x: 4 }, ["goal", "Goal"], 3);
		expect(need("Raw x")?.deficit).toBe(20);
		expect(step("x")?.quantity).toBe(2);
	});

	it("shows the goal deficit and gross ingredients only when inventory awareness is on", () => {
		setup([recipe("goal", "Goal", [["Raw", 2]])], { goal: 3, raw: 1 }, ["goal", "Goal"], 5);
		expect(step("goal")).toMatchObject({ quantity: 2, ingredients: [{ totalAmount: 4 }] });
		expect(need("Raw")?.deficit).toBe(3);

		inventoryAwareStore.set(false);
		expect(step("goal")).toMatchObject({ quantity: 5, ingredients: [{ totalAmount: 10 }] });
	});

	it("omits crafting steps fully covered by inventory", () => {
		setup(base(), { x: 2 }, ["goal", "Goal"]);
		expect(step("x")).toBeUndefined();
		setup(base(), { goal: 1 }, ["goal", "Goal"]);
		expect(get(craftingStepsStore)).toEqual([]);
	});

	it("preserves quantities for repeated ingredient slots across branches", () => {
		const recipes = base();
		recipes[3] = recipe("x", "X", [["Raw x", 2], ["Raw x", 5]]);
		setup(recipes, {}, ["goal", "Goal"]);
		expect(step("x")?.ingredients.map(({ totalAmount }) => totalAmount)).toEqual([4, 10]);
	});

	it("a held raw leaf shared by two branches is counted once", () => {
		const recipes = [
			recipe("goal", "Goal", [["A", 1], ["B", 1]]),
			recipe("a", "A", [["Raw y", 3]]),
			recipe("b", "B", [["Raw y", 3]]),
		];
		setup(recipes, { "raw y": 4 }, ["goal", "Goal"]);
		const item = need("Raw y");
		expect(item?.quantityNeeded).toBe(6);
		expect(item?.deficit).toBe(2);
	});

	it("matches a crafted intermediate stored under its name key", () => {
		setup(base(), { x: 2 }, ["goal", "Goal"]);
		expect(get(plannerTreeStore)).not.toBeNull();
	});

	it("still flags circular recipes", () => {
		const recipes = [
			recipe("c1", "C1", [["C2", 1]]),
			recipe("c2", "C2", [["C1", 1]]),
		];
		setup(recipes, {}, ["c1", "C1"]);
		const tree = get(plannerTreeStore)!;
		expect(JSON.stringify(tree)).toContain("(circular)");
	});

	it("a three-step cycle (A -> B -> C -> A) is still flagged", () => {
		const recipes = [
			recipe("a", "A", [["B", 1]]),
			recipe("b", "B", [["C", 1]]),
			recipe("c", "C", [["A", 1]]),
		];
		setup(recipes, {}, ["a", "A"]);
		expect(JSON.stringify(get(plannerTreeStore))).toContain("(circular)");
	});

	it.each([
		{ mode: "inventory-aware", inventoryAware: true, deficits: [2, 3], total: 5 },
		{ mode: "gross", inventoryAware: false, deficits: [4, 6], total: 10 },
	])("adds the allocated leaf deficits across cyclic branches in $mode mode", ({ inventoryAware, deficits, total }) => {
		const recipes = [
			recipe("goal", "Goal", [["A", 1]]),
			recipe("a", "A", [["B", 1], ["C", 1]]),
			recipe("b", "B", [["A", 2]]),
			recipe("c", "C", [["A", 3]]),
		];
		setup(recipes, { a: 1 }, ["goal", "Goal"], 2);
		inventoryAwareStore.set(inventoryAware);

		const intermediate = get(plannerTreeStore)!.children[0];
		expect(intermediate.deficit).toBe(1);
		const leaves = intermediate.children.map((branch) => branch.children[0]);
		expect(leaves.map(({ isLeaf, deficit }) => ({ isLeaf, deficit }))).toEqual(
			deficits.map((deficit) => ({ isLeaf: true, deficit })),
		);
		expect(get(shoppingListStore)).toMatchObject([
			{ itemId: "a", quantityNeeded: total, inventoryQuantity: 1, deficit: total },
		]);
	});

	it("a [Party] recipe whose ingredient is the plain item gets a leaf, not (circular)", () => {
		const recipes = [
			recipe("agile_seal_elixir", "[Party] Agile Seal Elixir", [
				["Agile Seal Elixir", 2],
				["Aal's Tear", 1],
			]),
		];
		setup(recipes, {}, ["agile_seal_elixir", "[Party] Agile Seal Elixir"]);
		const tree = get(plannerTreeStore)!;
		expect(JSON.stringify(tree)).not.toContain("(circular)");
		const leaf = tree.children.find((c) => c.name === "Agile Seal Elixir")!;
		expect(leaf.isLeaf).toBe(true);
		expect(leaf.quantityNeeded).toBe(2);
		expect(need("Agile Seal Elixir")?.quantityNeeded).toBe(2);
		expect(need("Aal's Tear")?.quantityNeeded).toBe(1);
	});
});

// ---------------------------------------------------------------------------
// Processing (docs/CRAFTING_DATA_DESIGN.md, P1)
// ---------------------------------------------------------------------------

function proc(
	id: string,
	name: string,
	method: string,
	ingredients: Array<[string, number]>,
	extra: Record<string, unknown> = {},
) {
	return {
		id,
		name,
		category: "processing",
		method,
		ingredients: ingredients.map(([itemId, amount]) => ({ itemId, amount })),
		...extra,
	};
}

type AnyRecipe = ReturnType<typeof recipe> | ReturnType<typeof proc>;

function load(files: Record<string, AnyRecipe[]>) {
	catalogsStore.set(
		new Map(Object.entries(files).map(([cat, recipes]) => [cat, new RecipeCatalog(cat as never, recipes as never, new Map())])),
	);
}

function setupMulti(files: Record<string, AnyRecipe[]>, inv: Record<string, number>, goal: [string, string], quantity = 1) {
	load(files);
	inventoryStore.set(new Map(Object.entries(inv)));
	plannerPlansStore.set([
		{
			id: "p1",
			goalRecipeId: goal[0],
			goalRecipeName: goal[1],
			goalCategory: "cooking",
			goalQuantity: quantity,
			completedSteps: [],
			createdAt: "",
			updatedAt: "",
		} as never,
	]);
	activePlanIdStore.set("p1");
	inventoryAwareStore.set(true);
	includeProcessingStore.set(true);
}

describe("planner processing", () => {
	beforeEach(() => {
		plannerPlansStore.set([]);
		activePlanIdStore.set(null);
	});

	const meal = () => recipe("meal", "Meal", [["Melted Iron Shard", 2], ["Salt", 1]]);
	const shardFile = () => ({
		cooking: [meal()],
		processing: [proc("heating_melted_iron_shard", "Melted Iron Shard", "heating", [["Iron Ore", 5]])],
	});

	it("a processed material becomes a recipe node with its method, and the list goes down to raw materials", () => {
		setupMulti(shardFile(), {}, ["meal", "Meal"]);
		const tree = get(plannerTreeStore)!;
		const shard = tree.children.find((c) => c.name === "Melted Iron Shard")!;
		expect(shard.isRecipe).toBe(true);
		expect(shard.method).toBe("heating");
		expect(need("Iron Ore")?.quantityNeeded).toBe(10);
		expect(need("Melted Iron Shard")).toBeUndefined();
		expect(need("Salt")?.quantityNeeded).toBe(1);
		const step = get(craftingStepsStore).find((s) => s.recipeId === "heating_melted_iron_shard")!;
		expect(step.method).toBe("heating");
		expect(step.category).toBe("processing");
	});

	it("crafts = ceil(needed / outputAmount): 7 needed at 4 per craft is 2 crafts", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Flour", 7]])],
				processing: [proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]], { outputAmount: 4, outputAmountMax: 9 })],
			},
			{},
			["meal", "Meal"],
		);
		expect(need("Wheat")?.quantityNeeded).toBe(6); // 2 crafts x 3
		const flour = get(plannerTreeStore)!.children[0];
		expect(flour.crafts).toBe(2);
		expect(flour.quantityNeeded).toBe(7);
	});

	describe("a processed input shared by two branches", () => {
		// Meal -> Dough (2 Flour) + Pie (2 Flour); Flour yields 5 per craft (3 Wheat).
		// Per branch 2/5 = 0.4 craft. Pooled: 4 Flour = 1 craft, not 1 + 1.
		const shared = () => ({
			cooking: [
				recipe("meal", "Meal", [["Dough", 1], ["Pie", 1]]),
				recipe("dough", "Dough", [["Flour", 2]]),
				recipe("pie", "Pie", [["Flour", 2]]),
			],
			processing: [proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]], { outputAmount: 5 })],
		});
		const totalCrafts = () =>
			get(craftingStepsStore).find((s) => s.recipeId === "grinding_flour")!.crafts;

		it("pools crafts across branches before rounding up", () => {
			setupMulti(shared(), {}, ["meal", "Meal"]);
			expect(totalCrafts()).toBe(1);
			expect(need("Wheat")?.quantityNeeded).toBe(3);
		});

		it("still rounds up the pooled total (12 flour = 3 crafts, per-branch gave 2 + 2)", () => {
			setupMulti(shared(), {}, ["meal", "Meal"], 3);
			expect(totalCrafts()).toBe(3);
			expect(need("Wheat")?.quantityNeeded).toBe(9);
		});

		it("held processed stock is deducted once and never goes negative", () => {
			setupMulti(shared(), { flour: 10 }, ["meal", "Meal"]);
			expect(need("Wheat")?.quantityNeeded ?? 0).toBe(0);
			expect(step("grinding_flour")).toBeUndefined();
			setupMulti(shared(), { flour: 1 }, ["meal", "Meal"]); // 3 of 4 still needed -> 1 craft
			expect(totalCrafts()).toBe(1);
			expect(need("Wheat")?.quantityNeeded).toBe(3);
			expect(step("grinding_flour")).toMatchObject({ quantity: 3, ingredients: [{ totalAmount: 3 }] });
		});
	});

	it("an exact multiple needs no extra craft; one more item needs one", () => {
		const files = (n: number) => ({
			cooking: [recipe("meal", "Meal", [["Flour", n]])],
			processing: [proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]], { outputAmount: 4 })],
		});
		setupMulti(files(8), {}, ["meal", "Meal"]);
		expect(need("Wheat")?.quantityNeeded).toBe(6);
		setupMulti(files(9), {}, ["meal", "Meal"]);
		expect(need("Wheat")?.quantityNeeded).toBe(9);
	});

	it("a goal of 3 meals multiplies before the ceil", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Flour", 2]])],
				processing: [proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]], { outputAmount: 4 })],
			},
			{},
			["meal", "Meal"],
			3,
		);
		expect(need("Wheat")?.quantityNeeded).toBe(6); // 6 flour -> 2 crafts
	});

	it("byproducts are never counted: a second output does not reduce the raw materials", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Melted Iron Shard", 2]])],
				processing: [
					proc("heating_melted_iron_shard", "Melted Iron Shard", "heating", [["Iron Ore", 5]], {
						outputAmount: 1,
						outputAmountMax: 4,
						byproducts: [{ itemId: "Iron Ingot", amount: 1 }],
					}),
				],
			},
			{},
			["meal", "Meal"],
		);
		expect(need("Iron Ore")?.quantityNeeded).toBe(10);
		expect(need("Iron Ingot")).toBeUndefined();
	});

	it("with Include processing off, a processed material is a plain leaf again", () => {
		setupMulti(shardFile(), {}, ["meal", "Meal"]);
		includeProcessingStore.set(false);
		const tree = get(plannerTreeStore)!;
		const shard = tree.children.find((c) => c.name === "Melted Iron Shard")!;
		expect(shard.isLeaf).toBe(true);
		expect(need("Melted Iron Shard")?.quantityNeeded).toBe(2);
		expect(need("Iron Ore")).toBeUndefined();
		includeProcessingStore.set(true);
		expect(need("Iron Ore")?.quantityNeeded).toBe(10);
	});

	it("the toggle defaults to on", () => {
		expect(get(includeProcessingStore)).toBe(true);
	});

	it("inventory-aware: stock of the processed material stops the expansion", () => {
		setupMulti(shardFile(), { "melted iron shard": 2 }, ["meal", "Meal"]);
		expect(need("Iron Ore")?.deficit ?? 0).toBe(0);
		setupMulti(shardFile(), { "melted iron shard": 1 }, ["meal", "Meal"]);
		expect(need("Iron Ore")?.deficit).toBe(5);
	});

	it("a processing cycle (A -> B -> A) is still flagged", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Wheat", 1]])],
				processing: [
					proc("grinding_wheat", "Wheat", "grinding", [["Flour", 1]]),
					proc("grinding_flour", "Flour", "grinding", [["Wheat", 2]]),
				],
			},
			{},
			["meal", "Meal"],
		);
		expect(JSON.stringify(get(plannerTreeStore))).toContain("(circular)");
	});

	it("a processing recipe whose input is its own output is a leaf, not (circular)", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Barley", 1]])],
				processing: [proc("drying_barley", "Barley", "drying", [["Barley", 3]])],
			},
			{},
			["meal", "Meal"],
		);
		expect(JSON.stringify(get(plannerTreeStore))).not.toContain("(circular)");
		expect(need("Barley")?.quantityNeeded).toBe(3);
	});

	it("processing recipes are not offered as plan goals", () => {
		setupMulti({ cooking: [meal()], processing: [proc("heating_x", "X", "heating", [["Y", 1]])] }, {}, ["meal", "Meal"]);
		expect(get(allRecipesStore).map((r) => r.recipe.name)).toEqual(["Meal"]);
	});
});

describe("recipe index precedence", () => {
	const idx = () => get(recipeIndexStore);

	it("an existing recipe beats a processing one for the same name, whatever the load order", () => {
		const existing = recipe("flour_cooking", "Flour", [["Wheat", 1]]);
		const processing = proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]]);
		load({ processing: [processing], cooking: [existing] });
		expect(idx().get("flour")?.recipe.id).toBe("flour_cooking");
		load({ cooking: [existing], processing: [processing] });
		expect(idx().get("flour")?.recipe.id).toBe("flour_cooking");
		// the processing recipe is still reachable by its own id
		expect(idx().get("grinding_flour")?.recipe.id).toBe("grinding_flour");
	});

	it("an existing recipe whose id equals the processing name also wins ([Party] recipes use the base name as id)", () => {
		const party = recipe("agile_seal_elixir", "[Party] Agile Seal Elixir", [["Agile Seal Elixir", 2]]);
		load({ cooking: [party], processing: [proc("simple-alchemy_agile_seal_elixir", "Agile Seal Elixir", "simple-alchemy", [["Herb", 4]])] });
		expect(idx().get("agile_seal_elixir")?.recipe.name).toBe("[Party] Agile Seal Elixir");
		// the base item itself resolves to the processing recipe: the Party elixir now expands to raw materials
		expect(idx().get("agile seal elixir")?.recipe.id).toBe("simple-alchemy_agile_seal_elixir");
	});

	it("among processing recipes the first in the file wins", () => {
		load({
			processing: [
				proc("grinding_bsp", "Black Stone Powder", "grinding", [["Black Stone", 1]]),
				proc("grinding_bsp__shard", "Black Stone Powder", "grinding", [["Shard", 1]]),
			],
		});
		expect(idx().get("black stone powder")?.recipe.id).toBe("grinding_bsp");
	});

	it("a recipe that melts gear is never the default: the first non-gear recipe wins, in either order", () => {
		const gear = proc("heating_trace", "Trace of Nature", "heating", [["Ain Longbow", 1]], { meltsGear: true });
		const plain = proc("heating_trace__ore", "Trace of Nature", "heating", [["Ore", 3]]);
		load({ processing: [gear, plain] });
		expect(idx().get("trace of nature")?.recipe.id).toBe("heating_trace__ore");
		load({ processing: [plain, gear] });
		expect(idx().get("trace of nature")?.recipe.id).toBe("heating_trace__ore");
		// the gear recipe stays reachable by its own id
		expect(idx().get("heating_trace")?.recipe.meltsGear).toBe(true);
	});

	it("a name made only by melting gear has no recipe under its name (a plain material)", () => {
		load({ processing: [proc("heating_trace", "Trace of Nature", "heating", [["Ain Longbow", 1]], { meltsGear: true })] });
		expect(idx().get("trace of nature")).toBeUndefined();
		expect(idx().get("heating_trace")).toBeDefined();
	});

	it("a primary pin on a gear recipe still wins", () => {
		const gear = proc("heating_trace", "Trace of Nature", "heating", [["Ain Longbow", 1]], { meltsGear: true, primary: true });
		const plain = proc("heating_trace__ore", "Trace of Nature", "heating", [["Ore", 3]]);
		load({ processing: [plain, gear] });
		expect(idx().get("trace of nature")?.recipe.id).toBe("heating_trace");
	});

	it("Trace of Nature resolves to a leaf: the shopping list asks for it, not for the weapon", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Trace of Nature", 4]])],
				processing: [proc("heating_trace", "Trace of Nature", "heating", [["Ain Longbow", 1]], { meltsGear: true })],
			},
			{},
			["meal", "Meal"],
		);
		const tree = get(plannerTreeStore)!;
		const trace = tree.children.find((c) => c.name === "Trace of Nature")!;
		expect(trace.isRecipe).toBe(false);
		expect(need("Trace of Nature")?.quantityNeeded).toBe(4);
		expect(need("Ain Longbow")).toBeUndefined();
	});

	it("a recipe flagged primary (the override file, applied by the import) wins over an earlier one", () => {
		load({
			processing: [
				proc("grinding_bsp", "Black Stone Powder", "grinding", [["Black Stone", 1]]),
				proc("grinding_bsp__shard", "Black Stone Powder", "grinding", [["Shard", 1]], { primary: true }),
			],
		});
		expect(idx().get("black stone powder")?.recipe.id).toBe("grinding_bsp__shard");
		// both stay reachable by id
		expect(idx().get("grinding_bsp")).toBeDefined();
	});

	it("the Planner follows the primary: the override recipe's inputs are the ones counted", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Black Stone Powder", 1]])],
				processing: [
					proc("grinding_bsp", "Black Stone Powder", "grinding", [["Black Stone", 1]]),
					proc("grinding_bsp__shard", "Black Stone Powder", "grinding", [["Shard", 1]], { primary: true }),
				],
			},
			{},
			["meal", "Meal"],
		);
		expect(need("Shard")?.quantityNeeded).toBe(1);
		expect(need("Black Stone")).toBeUndefined();
	});

	it("loading processing never replaces an existing recipe in the Planner's tree", () => {
		setupMulti(
			{
				cooking: [recipe("meal", "Meal", [["Flour", 1]]), recipe("flour_cooking", "Flour", [["Cooked wheat", 2]])],
				processing: [proc("grinding_flour", "Flour", "grinding", [["Wheat", 3]])],
			},
			{},
			["meal", "Meal"],
		);
		expect(need("Cooked wheat")?.quantityNeeded).toBe(2);
		expect(need("Wheat")).toBeUndefined();
	});
});
