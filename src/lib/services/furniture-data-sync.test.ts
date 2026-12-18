import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const recipesDir = path.join(dir, "../../../static/data/recipes");
const furnitureFile = path.join(recipesDir, "furniture.json");
const kindsFile = path.join(recipesDir, "furniture-kinds.json");

// Game data is not in the public build: skip cleanly when either file is absent.
describe.skipIf(!fs.existsSync(furnitureFile) || !fs.existsSync(kindsFile))("furniture data stays in step with its kinds", () => {
	const recipeIds = (JSON.parse(fs.readFileSync(furnitureFile, "utf8")).recipes as { id: string }[]).map((r) => r.id);
	const kindIds = Object.keys(JSON.parse(fs.readFileSync(kindsFile, "utf8")).kinds as Record<string, string>);

	it("every furniture recipe has a kind", () => {
		const kinds = new Set(kindIds);
		expect(recipeIds.filter((id) => !kinds.has(id))).toEqual([]);
	});
	it("every kind belongs to a furniture recipe", () => {
		const ids = new Set(recipeIds);
		expect(kindIds.filter((id) => !ids.has(id))).toEqual([]);
	});
});
