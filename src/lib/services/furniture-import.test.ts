import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TAB_REGIONS, diffFurniture, mergeSections, parseCostLine, parseCsv, parseFurnitureTab, recipeId, sheetStats } from "./furniture-import";

/**
 * Parser and merge tests on small synthetic tabs, plus totals against the saved copy of the
 * sheet (data/raw/furniture/sheet-2026-12-13/, gitignored, so those tests skip on a fresh clone).
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const snapshot = path.join(repoRoot, "data", "raw", "furniture", "sheet-2026-12-13");
const aliasFile = path.join(repoRoot, "scripts", "furniture-name-aliases.json");
const variantsFile = path.join(repoRoot, "scripts", "furniture-result-variants.json");

const HEADER = "Item,,,Qty,Material 1,,Qty,Material 2,,Qty,Material 3,,Qty,Material 4,,Qty,Material 5,,Qty,Material 6,";
const tab = (...lines: string[]) => lines.join("\n") + "\n";

describe("csv and cost lines", () => {
	it("reads quoted cells with commas and doubled quotes, LF and CRLF", () => {
		expect(parseCsv('a,"b, c","say ""hi"""\r\nd,,e\n')).toEqual([
			["a", "b, c", 'say "hi"'],
			["d", "", "e"],
		]);
	});

	it("reads one cost, an OR cost and a cost row without colons", () => {
		expect(parseCostLine("Building Cost: 2 CP | Total Cost: 5 CP")).toEqual({ building: [2], total: [5] });
		expect(parseCostLine("Building Cost 1 CP | Total Cost 1 CP")).toEqual({ building: [1], total: [1] });
		expect(parseCostLine("Building Cost: 2 CP OR 3 CP | Total Cost 6 CP OR 9 CP")).toEqual({ building: [2, 3], total: [6, 9] });
		expect(parseCostLine("Building Cost: 1 CP | Total Cost 1 CP OR Building Cost: 1 CP | Total Cost 1 CP")).toEqual({
			building: [1, 1],
			total: [1, 1],
		});
	});
});

describe("parseFurnitureTab", () => {
	const csv = tab(
		"Furniture Workshop,,,,",
		'"(Calpheon City) Workshop District 2-3, 2F",,,,',
		"Building Cost: 2 CP | Total Cost: 5 CP,,,,",
		"   Level 1,,,,",
		HEADER,
		",,Calpheon Handcrafted Dining Table,2,,Birch Plywood,12,,Log,4,,Brass Ingot,1,,Black Stone Powder,,,",
		",,,,,,,,,,,,,,,,,,,,",
		"   Level 2,,,,",
		HEADER,
		",,[Manor] Olvian Bookshelf,1,,Design: Olvian Bookshelf,40,,Sturdy Maple Plywood,,,,,,,,,",
		"Florin Workshop,,,,",
		"Florin 1-3,,,,",
		"Building Cost: 2 CP | Total Cost 12 CP,,,,",
		",   Level 1,,,",
		HEADER,
		",,Florin Vase,3,,Clay,5,,Water,,,,,,,,,",
	);

	it("reads sections, house, town, costs, levels and amount-first material groups", () => {
		const s = parseFurnitureTab("Calpheon", "Calpheon", csv);
		expect(s).toHaveLength(2);
		expect(s[0]).toMatchObject({ type: "furniture", houses: [{ house: "Workshop District 2-3, 2F", town: "Calpheon City", cpBuilding: 2, cpTotal: 5 }] });
		expect(s[0].levels.map((l) => l.level)).toEqual([1, 2]);
		expect(s[0].levels[0].rows[0].materials).toEqual([
			{ name: "Birch Plywood", amount: 2 },
			{ name: "Log", amount: 12 },
			{ name: "Brass Ingot", amount: 4 },
			{ name: "Black Stone Powder", amount: 1 },
		]);
		expect(s[1]).toMatchObject({ type: "specialty", label: "Florin" });
		expect(s[1].levels[0].level).toBe(1); // the label may sit in column 1
	});

	it("stops with the tab and line on a missing amount", () => {
		const bad = csv.replace("Brass Ingot,1,,Black Stone Powder", "Brass Ingot,,,Black Stone Powder");
		expect(() => parseFurnitureTab("Calpheon", "Calpheon", bad)).toThrow(/Calpheon, line 6.*no valid amount/);
	});

	it("collects an amount with no name instead of dropping it silently", () => {
		const dangling: string[] = [];
		const withDangling = csv.replace("Sturdy Maple Plywood,,,,,,,,,", "Sturdy Maple Plywood,3,,,,,,,,");
		const s = parseFurnitureTab("Calpheon", "Calpheon", withDangling, undefined, dangling);
		expect(dangling).toHaveLength(1);
		expect(dangling[0]).toMatch(/Olvian Bookshelf.*amount 3/);
		expect(s[0].levels[1].rows[0].materials.map((m) => m.name)).toEqual(["Design: Olvian Bookshelf", "Sturdy Maple Plywood"]);
	});

	it("stops on a row it does not understand", () => {
		expect(() => parseFurnitureTab("Calpheon", "Calpheon", csv + "stray text,x,,,\n")).toThrow(/Calpheon, line \d+: unrecognised row/);
	});

	it("corrects the carpet's fourth material without changing the other slots or recipes", () => {
		const carpet = ",,Bandless Coral Carpet,4,,Mystical Parchment,200,,Flax Fabric,50,,Trace of Nature,30,,Flax Fabric,20,,Knitting Yarn";
		const repeated = carpet.replace("Bandless Coral Carpet", "Other Carpet");
		const corrected = carpet.replace("30,,Flax Fabric", "30,,Flax Thread");
		const input = csv.replace(HEADER + "\n", `${HEADER}\n${carpet}\n${repeated}\n${corrected}\n`);
		const corrections: string[] = [];
		const sections = parseFurnitureTab("Balenos", "Balenos", input, undefined, [], corrections);
		const rows = sections[0].levels[0].rows;
		expect(rows[0].materials).toEqual([
			{ name: "Mystical Parchment", amount: 4 },
			{ name: "Flax Fabric", amount: 200 },
			{ name: "Trace of Nature", amount: 50 },
			{ name: "Flax Thread", amount: 30 },
			{ name: "Knitting Yarn", amount: 20 },
		]);
		expect(rows[1].materials.filter((m) => m.name === "Flax Fabric").map((m) => m.amount)).toEqual([200, 30]);
		expect(rows[2].materials).toEqual(rows[0].materials);
		expect(corrections).toHaveLength(1);
		expect(corrections[0]).toContain("Bandless Coral Carpet, material 4");
	});
});

describe("mergeSections", () => {
	const source = { name: "test", fetched: "2026-12-13" };
	const sheet = (house: string, level: number, mats: string) =>
		tab(
			"Furniture Workshop,,,",
			`${house},,,`,
			"Building Cost: 1 CP | Total Cost 1 CP,,,",
			`Level ${level},,,`,
			HEADER,
			`,,Table,1,,${mats}`,
		);

	it("one recipe per item, with a craftedAt per workshop", () => {
		const a = parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,3,,Iron,,,,,,"));
		const b = parseFurnitureTab("B", "Serendia", sheet("House B", 3, "Log,3,,Iron,,,,,,"));
		const m = mergeSections([...a, ...b], source);
		expect(m.conflicts).toEqual([]);
		expect(m.file.recipes).toHaveLength(1);
		expect(m.file.recipes[0].craftedAt).toEqual([
			{ workshop: "balenos-house-a", level: 1 },
			{ workshop: "serendia-house-b", level: 3 },
		]);
	});

	it("reports two different recipes for one item", () => {
		const a = parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,3,,Iron,,,,,,"));
		const b = parseFurnitureTab("B", "Serendia", sheet("House B", 3, "Log,4,,Iron,,,,,,"));
		const m = mergeSections([...a, ...b], source);
		expect(m.conflicts).toHaveLength(1);
		expect(m.conflicts[0]).toMatch(/^Table:/);
	});

	it("a house offered as A OR B OR C becomes one workshop each, with the same recipes", () => {
		const csv = tab(
			"Furniture Workshop,,,",
			"Nampo 4 OR Dalbeol 5 OR Yukjo Street 3,,,",
			"Building Cost: 1 CP | Total Cost 1 CP OR Building Cost: 2 CP | Total Cost 2 CP OR Building Cost: 3 CP | Total Cost 3 CP,,,",
			"Level 1,,,",
			HEADER,
			",,Table,1,,Log,3,,Iron,,,,,,",
		);
		const m = mergeSections(parseFurnitureTab("LotML", "Land of the Morning Light", csv), source);
		expect(m.file.workshops.map((w) => [w.house, w.cpBuilding])).toEqual([["Nampo 4", 1], ["Dalbeol 5", 2], ["Yukjo Street 3", 3]]);
		expect(m.file.recipes[0].craftedAt).toHaveLength(3);
	});

	it("tags [Manor] items and builds snake_case ids", () => {
		expect(recipeId("[Manor] Olvian Bookshelf")).toBe("manor_olvian_bookshelf");
		expect(recipeId("O'draxxia High-quality Bedside Table")).toBe("odraxxia_high_quality_bedside_table");
		const csv = sheet("House A", 1, "Log,3,,Iron,,,,,,").replace(",,Table,", ",,[Manor] Table,");
		const m = mergeSections(parseFurnitureTab("A", "Balenos", csv), source);
		expect(m.file.recipes[0].tags).toEqual(["manor"]);
	});

	it("diffFurniture lists added, removed and changed recipes", () => {
		const a = mergeSections(parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,3,,Iron,,,,,,")), source).file;
		const b = mergeSections(parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,5,,Iron,,,,,,")), source).file;
		expect(diffFurniture(null, a).added).toEqual(["Table"]);
		expect(diffFurniture(a, a)).toEqual({ added: [], removed: [], changed: [], removedWorkshops: [] });
		expect(diffFurniture(a, b).changed).toEqual(["Table"]);
		expect(diffFurniture(a, { ...b, recipes: [] }).removed).toEqual(["Table"]);
	});

	it("diffFurniture lists the workshop ids a re-import drops", () => {
		const a = mergeSections(
			[...parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,3,,Iron,,,,,,")), ...parseFurnitureTab("B", "Balenos", sheet("House B", 1, "Log,3,,Iron,,,,,,"))],
			source,
		).file;
		const b = mergeSections(parseFurnitureTab("A", "Balenos", sheet("House A", 1, "Log,3,,Iron,,,,,,")), source).file;
		expect(a.workshops.length).toBe(2);
		const dropped = a.workshops.filter((w) => !b.workshops.some((x) => x.id === w.id)).map((w) => w.id);
		expect(dropped).toHaveLength(1);
		expect(diffFurniture(a, b).removedWorkshops).toEqual(dropped);
		expect(diffFurniture(null, a).removedWorkshops).toEqual([]);
	});
});

describe.skipIf(!fs.existsSync(snapshot))("the saved sheet, 2026-12-13", () => {
	const read = (name: string) => fs.readFileSync(path.join(snapshot, `${name}.csv`), "utf8");
	const aliases = (): Map<string, string> => {
		const raw = JSON.parse(fs.readFileSync(aliasFile, "utf8")) as Record<string, unknown>;
		return new Map(Object.entries(raw).filter(([k]) => !k.startsWith("_")).map(([k, v]) => [k.toLowerCase(), v as string]));
	};
	const parseAll = (rename?: (n: string) => string) => {
		const dangling: string[] = [];
		const sections = TAB_REGIONS.filter((t) => t.tab !== "Home").flatMap((t) => parseFurnitureTab(t.tab, t.region, read(t.tab), rename, dangling));
		return { sections, dangling };
	};

	it("reads the Floor Carpet result variants from the offline importer config", () => {
		const variants = JSON.parse(fs.readFileSync(variantsFile, "utf8"));
		expect(variants.floor_carpet).toEqual([
			{ gameId: 24811, image: "items/Floor_Carpet.png" },
			{ gameId: 24819 },
		]);
	});

	it("has the measured totals", () => {
		const { sections, dangling } = parseAll();
		expect(sheetStats(sections)).toEqual({
			recipeRows: 960,
			distinctItems: 772,
			sections: 30,
			distinctMaterials: 315,
			distinctMaterialsNoCase: 314,
			materialSlots: 4502,
			manorRows: 151,
			manorItems: 71,
			designMaterials: 18,
		});
		expect(dangling).toHaveLength(1); // Kamasylvia, [Manor] Skabiosa's Gazebo
	});

	it("merges with no conflict into 34 workshops and 772 recipes", () => {
		const a = aliases();
		const { sections } = parseAll((n) => a.get(n.toLowerCase()) ?? n);
		const m = mergeSections(sections, { name: "t", fetched: "2026-12-13" });
		expect(m.conflicts).toEqual([]);
		expect(m.file.workshops).toHaveLength(34);
		expect(m.file.recipes).toHaveLength(772);
		expect(m.file.recipes.filter((r) => r.tags?.includes("manor"))).toHaveLength(71);
		expect(m.file.workshops.filter((w) => w.type === "old-moon")).toHaveLength(15);
		const specialties = new Set(m.file.workshops.filter((w) => w.type === "specialty").map((w) => w.label));
		expect([...specialties].sort()).toEqual(["Arehaza", "Ceramics", "Duvencrune", "Florin", "Grana", "O'draxxia", "Tarif"]);
	});

	it("reads Pearl of Emeraltides as the Garmoth sample does", () => {
		const a = aliases();
		const { sections } = parseAll((n) => a.get(n.toLowerCase()) ?? n);
		const m = mergeSections(sections, { name: "t", fetched: "2026-12-13" });
		const pearl = m.file.recipes.find((r) => r.name === "Pearl of Emeraltides");
		expect(pearl?.ingredients).toEqual([
			{ itemId: "Coral Piece", amount: 50 },
			{ itemId: "Resplendent Obsidian", amount: 50 },
			{ itemId: "Moonlight Opal", amount: 10 },
			{ itemId: "Golden Pearl", amount: 1 },
			{ itemId: "Nymphamaré's Song", amount: 10 },
		]);
	});

	it("three LotML furniture workshops share the same recipes", () => {
		const a = aliases();
		const { sections } = parseAll((n) => a.get(n.toLowerCase()) ?? n);
		const m = mergeSections(sections, { name: "t", fetched: "2026-12-13" });
		const lotml = m.file.workshops.filter((w) => w.region === "Land of the Morning Light" && w.type === "furniture");
		expect(lotml.map((w) => w.house)).toEqual(["Morning Light Nampo 4", "Morning Light Dalbeol 5", "Morning Light Yukjo Street 3"]);
		const perWorkshop = lotml.map((w) =>
			m.file.recipes
				.flatMap((r) => r.craftedAt.filter((c) => c.workshop === w.id).map((c) => `${r.name}@${c.level}`))
				.sort(),
		);
		expect(perWorkshop[0].length).toBeGreaterThan(0);
		expect(perWorkshop[1]).toEqual(perWorkshop[0]);
		expect(perWorkshop[2]).toEqual(perWorkshop[0]);
	});
});
