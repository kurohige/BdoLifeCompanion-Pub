/**
 * Keeps the real map data out of git, the exe and the public export
 * (docs/BARTER_REAL_MAP_DESIGN.md section 6, rules 1 to 3; the fishing files of
 * docs/FISHING_ZONES_DESIGN.md section 2 follow the same rules). Runs in every vitest run.
 *
 * - `static/` (embedded in the exe) and `build/` (when present) must hold no map or fishing files;
 * - `src/` and `src-tauri/src/` must hold no fingerprint of the source data;
 * - `tauri.conf.json` must have no `resources` entry (the installer's map comes only from a
 *   build-time overlay).
 */
import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../../.."); // tauri-svelte/

const SELF = resolve(fileURLToPath(import.meta.url));

/** The five files of `map/fishing/` (the names the build writes and `bdomap` serves). */
const FISHING_FILE_NAMES = ["fishing-zones.json", "fishing-fish.json", "zone-polygons.bin", "zone-spans.bin", "zone-index.bin"];

function walk(dir: string, onFile: (path: string, isDir: boolean) => void): void {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		const st = statSync(full);
		onFile(full, st.isDirectory());
		if (st.isDirectory()) walk(full, onFile);
	}
}

function forbiddenShapes(root: string): string[] {
	const bad: string[] = [];
	walk(root, (path, isDir) => {
		const name = path.split(/[\\/]/).pop() ?? "";
		const lower = name.toLowerCase();
		const hit = isDir
			? lower === "map" || lower === "tiles" || lower === "terrain" || lower === "fishing"
			: lower === "manifest.json" ||
				lower === "barter-positions.json" ||
				/^heights(\.v2)?\.bin$/.test(lower) ||
				FISHING_FILE_NAMES.includes(lower) ||
				/^\d+_\d+\.webp$/.test(lower) ||
				lower.endsWith(".thm") ||
				lower.endsWith(".artifact");
		if (hit) bad.push(relative(APP, path));
	});
	return bad;
}

// Fingerprints of the source data. Built from parts so this file does not match itself.
// The last three are FishyStuff's own fishing formats and tables: the app reads only our files.
const FINGERPRINTS = [String(11) + "560", String(10) + "540", "trade" + "_npc", "FS" + "LINE", "FS" + "ZLKP", "zone" + "_loot"];

function textFiles(root: string): string[] {
	const out: string[] = [];
	walk(root, (path, isDir) => {
		if (!isDir && /\.(ts|js|svelte|rs|json|css|html|md|toml|mjs)$/i.test(path)) out.push(path);
	});
	return out;
}

/** Every "file: fingerprint" under the roots (the guard's own file excluded). */
function fingerprintHits(roots: string[]): string[] {
	const hits: string[] = [];
	for (const root of roots) {
		for (const file of textFiles(root)) {
			if (resolve(file) === SELF) continue;
			const text = readFileSync(file, "utf8");
			for (const fp of FINGERPRINTS) {
				if (text.includes(fp)) hits.push(`${relative(APP, file)}: ${fp}`);
			}
		}
	}
	return hits;
}

describe("map data guard", () => {
	it("static/ holds no map data", () => {
		expect(forbiddenShapes(join(APP, "static"))).toEqual([]);
	});

	it("build/ holds no map data (when it exists)", () => {
		const build = join(APP, "build");
		if (!existsSync(build)) return;
		expect(forbiddenShapes(build)).toEqual([]);
	});

	it("src/ and src-tauri/src/ hold no fingerprint of the source data", () => {
		expect(fingerprintHits([join(APP, "src"), join(APP, "src-tauri", "src")])).toEqual([]);
	});

	it("tauri.conf.json has no resources entry", () => {
		const conf = JSON.parse(readFileSync(join(APP, "src-tauri", "tauri.conf.json"), "utf8"));
		expect(conf.bundle?.resources).toBeUndefined();
		expect(conf.resources).toBeUndefined();
	});

	it("the fingerprint check catches each fingerprint", () => {
		const dir = mkdtempSync(join(tmpdir(), "map-guard-fp-"));
		try {
			FINGERPRINTS.forEach((fp, i) => writeFileSync(join(dir, `f${i}.ts`), `const x = "${fp}";`));
			writeFileSync(join(dir, "clean.ts"), "const y = 1;");
			const hits = fingerprintHits([dir]);
			expect(hits.length).toBe(FINGERPRINTS.length);
			for (const fp of FINGERPRINTS) expect(hits.some((h) => h.endsWith(`: ${fp}`))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("the shape check catches each forbidden name", () => {
		const dir = mkdtempSync(join(tmpdir(), "map-guard-"));
		try {
			mkdirSync(join(dir, "ok"));
			const planted = ["manifest.json", "barter-positions.json", "14_11.webp", "terrain.thm", "heights.bin", "heights.v2.bin", "ok/logo.webp", "zone_mask_lineage.artifact", ...FISHING_FILE_NAMES];
			for (const f of planted) {
				writeFileSync(join(dir, f), "x");
			}
			mkdirSync(join(dir, "ok", "tiles"));
			mkdirSync(join(dir, "ok", "terrain"));
			mkdirSync(join(dir, "ok", "fishing"));
			writeFileSync(join(dir, "ok", "fishing", "notes.txt"), "x");
			const found = forbiddenShapes(dir).map((p) => p.replace(/\\/g, "/").split("/").pop());
			expect(found.sort()).toEqual(
				[
					"14_11.webp",
					"barter-positions.json",
					"fishing",
					...FISHING_FILE_NAMES,
					"heights.bin",
					"heights.v2.bin",
					"manifest.json",
					"terrain",
					"terrain.thm",
					"tiles",
					"zone_mask_lineage.artifact",
				].sort(),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
