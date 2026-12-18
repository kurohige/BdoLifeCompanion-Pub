import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RecipeRepository } from "./recipe-repository";
import { bdocodexIconUrl, estimateListDownload, maxRowId, collectMaterialNames, collectNames, collectOutputNames, extractIconPath, iconColumnHitRate, iconPathsForIds, minRowId, rowItemId, iconFileName, illegalFileNameReason, incendarUrl, isWebp, lookupId } from "./furniture-icons";

const dir = path.dirname(fileURLToPath(import.meta.url));
const furniture = JSON.parse(fs.readFileSync(path.join(dir, "../../../static/data/recipes/furniture.json"), "utf8"));

/** The app's own path function: the script and the app must produce the same file name. */
const repo = new RecipeRepository();
function appPath(itemId: string): string {
	return repo.convertItemIdToImagePath(itemId);
}

describe("iconFileName", () => {
	it("equals the app path for real furniture names", () => {
		const names = collectNames(furniture.recipes);
		expect(names.length).toBeGreaterThan(500);
		const sample = names.filter((n, i) => i % 7 === 0 || /[[':éá]/.test(n));
		expect(sample.length).toBeGreaterThan(50);
		for (const n of sample) expect(`items/${iconFileName(n)}`).toBe(appPath(n));
		// The colon rule: every "Design: ..." name agrees too.
		const designs = names.filter((n) => n.startsWith("Design: "));
		expect(designs.length).toBe(18);
		for (const n of designs) expect(`items/${iconFileName(n)}`).toBe(appPath(n));
	});
	it("drops the colon of Design: names", () => {
		expect(iconFileName("Design: Olvian Sofa")).toBe("Design_Olvian_Sofa.png");
		expect(repo.convertItemIdToImagePath("Design: Olvian Sofa")).toBe("items/Design_Olvian_Sofa.png");
	});
	it("handles apostrophes, brackets and accents", () => {
		expect(iconFileName("[Manor] Snow White Wooden Fence")).toBe("[Manor]_Snow_White_Wooden_Fence.png");
		expect(iconFileName("Nymphamaré's Song")).toBe("Nymphamarés_Song.png");
	});
});

describe("illegalFileNameReason", () => {
	it("flags a colon in a file name", () => {
		expect(illegalFileNameReason("Design: Olvian Sofa.png")).toContain(":");
	});
	it("accepts brackets, accents and underscores", () => {
		expect(illegalFileNameReason("[Manor]_Olvian_Sofa.png")).toBeNull();
		expect(illegalFileNameReason("Nymphamarés_Song.png")).toBeNull();
	});
	it("no furniture name gives an illegal file name once the colon is dropped", () => {
		const bad = collectNames(furniture.recipes).filter((n) => illegalFileNameReason(iconFileName(n)));
		expect(bad).toEqual([]);
	});
});

describe("isWebp", () => {
	it("accepts RIFF....WEBP and rejects HTML", () => {
		const ok = Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")]);
		expect(isWebp(ok)).toBe(true);
		expect(isWebp(Buffer.from("<!DOCTYPE html><html></html>"))).toBe(false);
		expect(isWebp(Buffer.from("RIFF"))).toBe(false);
	});
});

describe("lookupId and url", () => {
	const file = { ids: { log: 4001 }, groups: { flour: {} }, unresolved: ["fish"] };
	it("resolves case-insensitively, then groups, then unresolved", () => {
		expect(lookupId("Log", file)).toEqual({ kind: "id", id: 4001 });
		expect(lookupId("Flour", file)).toEqual({ kind: "group" });
		expect(lookupId("Fish", file)).toEqual({ kind: "unresolved" });
	});
	it("pads the id to 8 digits", () => {
		expect(incendarUrl(4001)).toBe("https://incendar.com/images/bdo/00004001.webp");
	});
});

describe("collectMaterialNames", () => {
	it("keeps ingredients and alternatives, drops output-only names, keeps an output used as an ingredient", () => {
		const recipes = [
			{ name: "Table", ingredients: [{ itemId: "Plank" }, { itemId: "Nails", alternatives: [{ itemId: "Pegs" }, "Glue"] }] },
			{ name: "Plank", ingredients: [{ itemId: "Log" }] },
		];
		expect(collectMaterialNames(recipes)).toEqual(["Plank", "Nails", "Pegs", "Glue", "Log"]);
		expect(collectMaterialNames(recipes)).not.toContain("Table");
	});
});

describe("bdocodex icon helpers", () => {
	const cell = `<img src='/items/new_icon/03_etc/07_productmaterial/00002204.webp' class='item_icon'>`;
	it("extracts the real icon path and ignores the bare-id placeholder", () => {
		expect(extractIconPath(cell)).toBe("/items/new_icon/03_etc/07_productmaterial/00002204.webp");
		expect(extractIconPath(`<img src="https://bdocodex.com/items/new_icon/a/b.webp">`)).toBe("/items/new_icon/a/b.webp");
		expect(extractIconPath(`<img src="/items/00002204.png">`)).toBeNull();
		expect(extractIconPath(undefined)).toBeNull();
	});
	it("reads the id from the first cell, plain or in markup", () => {
		expect(rowItemId([2204, cell])).toBe(2204);
		expect(rowItemId(["<a>2204</a>", cell])).toBe(2204);
		expect(rowItemId(["x"])).toBeNull();
	});
	it("maps wanted ids to paths, reports the hit rate and the minimum id", () => {
		const rows = [[30000, cell], [2204, cell.replace("00002204", "x")], [5, "<img src='/items/5.png'>"]];
		const m = iconPathsForIds(rows, new Set([2204, 5, 99]));
		expect([...m.keys()]).toEqual([2204]);
		expect(iconColumnHitRate(rows)).toBeCloseTo(2 / 3);
		expect(minRowId(rows)).toBe(5);
		expect(iconColumnHitRate([])).toBe(0);
	});
	it("collects output names once", () => {
		expect(collectOutputNames([{ name: "A", ingredients: [] }, { name: "a", ingredients: [] }, { name: "B", ingredients: [] }])).toEqual(["A", "B"]);
	});
});

describe("estimateListDownload", () => {
	it("reads the whole list when the smallest wanted id is near the bottom", () => {
		const e = estimateListDownload(60000, 9_000_000, 1000, 100000, 1201);
		expect(e.pages).toBe(60);
		expect(e.bytes).toBe(60 * 9_000_000);
	});
	it("reads a share when the wanted ids are high, and never less than page 0", () => {
		expect(estimateListDownload(60000, 1000, 1000, 100000, 50000).pages).toBe(30);
		expect(estimateListDownload(500, 1000, 1000, 100000, 99999).pages).toBe(1);
		expect(estimateListDownload(5000, 1000, 1000, 10, 50).pages).toBe(1);
	});
	it("finds the largest id", () => {
		expect(maxRowId([[5, ""], [30, ""], ["x"]])).toBe(30);
		expect(maxRowId([])).toBeNull();
	});
});
