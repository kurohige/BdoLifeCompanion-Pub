import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { iconFileName } from "./furniture-icons";

const STATIC = join(process.cwd(), "static");
const RECIPES = join(STATIC, "data", "recipes");

function collectImages(node: unknown, out: string[]): void {
	if (Array.isArray(node)) {
		for (const n of node) collectImages(n, out);
	} else if (node && typeof node === "object") {
		for (const [k, v] of Object.entries(node)) {
			if (k === "image" && typeof v === "string") out.push(v);
			else collectImages(v, out);
		}
	}
}

describe("recipe image files", () => {
	it("every stored recipe image points at a file that exists", () => {
		const missing: string[] = [];
		for (const f of readdirSync(RECIPES).filter((n) => n.endsWith(".json"))) {
			const images: string[] = [];
			collectImages(JSON.parse(readFileSync(join(RECIPES, f), "utf8")), images);
			for (const img of images) {
				if (!existsSync(join(STATIC, img))) missing.push(`${f}: ${img}`);
			}
		}
		// Every recipe image has its file. A new gap fails here: add the icon, or list it with a reason.
		expect(missing).toEqual([]);
	});

	it("no mushroom shows the fish or lobster whose file has its number", () => {
		// The files were saved under the mushrooms' game ids but are seafood pictures. Chanterelle, Mesima
		// and Dictyophora have their own files, named after the item.
		const wrong = ["00005544_1", "00005546_1", "00005548_1", "00005550_1"].map((n) => `items/${n}.png`);
		for (const f of readdirSync(RECIPES).filter((n) => n.endsWith(".json"))) {
			const images: string[] = [];
			collectImages(JSON.parse(readFileSync(join(RECIPES, f), "utf8")), images);
			expect(images.filter((i) => wrong.includes(i)), f).toEqual([]);
		}
	});

	it("no icon file keeps an apostrophe as an underscore", () => {
		// iconFileName drops apostrophes: "Dragon's Tears" -> Dragons_Tears.png
		expect(iconFileName("Dragon's Tears")).toBe("Dragons_Tears.png");
		const old = readdirSync(join(STATIC, "items")).filter((n) => /[a-z]_s_[A-Z]/.test(n));
		expect(old).toEqual([]);
	});
});
