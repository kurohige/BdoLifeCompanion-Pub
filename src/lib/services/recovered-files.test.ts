/** The startup notice names every data file the Rust side can set aside, in both languages. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({ files: [] as { label: string; backup: string }[], toasts: [] as string[], locale: "en" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => h.files }));
vi.mock("$lib/stores/toast", () => ({ showToast: (text: string) => h.toasts.push(text) }));

import { overwriteGetLocale } from "$lib/paraglide/runtime";
import { notifyRecoveredFiles } from "./recovered-files";

overwriteGetLocale(() => h.locale as "en" | "es");
const rust = readFileSync(resolve(__dirname, "../../../src-tauri/src/data_file.rs"), "utf8");
/** Not read as JSON at startup (the sound, a leftover file), or told by the notes store. */
const NOT_HERE = ["notes", "inventory", "boss alert sound", "announcements cache"];
const labels = [...rust.matchAll(/^ {4}[A-Z_]+ = "[^"]+", "([^"]+)";/gm)].map((x) => x[1]).filter((l) => !NOT_HERE.includes(l));

beforeEach(() => {
	h.files = [];
	h.toasts = [];
	h.locale = "en";
});

describe("notifyRecoveredFiles", () => {
	it("says which file was set aside: planner, craft queue, settings", async () => {
		for (const [label, en, es] of [
			["planner", "Planner", "Planificador"],
			["craft queue", "Craft queue", "Cola de crafteo"],
			["settings", "Settings", "Ajustes"],
		]) {
			h.files = [{ label, backup: `C:\\data\\${label}.json.corrupt-1` }];
			h.toasts = [];
			h.locale = "en";
			await notifyRecoveredFiles();
			h.locale = "es";
			await notifyRecoveredFiles();
			expect(h.toasts[0]).toContain(`${en} could not be read and was set aside as ${label}.json.corrupt-1`);
			expect(h.toasts[1]).toContain(`No se pudo leer ${es} y se apartó como ${label}.json.corrupt-1`);
		}
	});

	it("has a name for every data file", async () => {
		expect(labels.length).toBeGreaterThan(15);
		for (const label of labels) {
			h.files = [{ label, backup: "x" }];
			h.toasts = [];
			await notifyRecoveredFiles();
			expect(h.toasts[0], label).not.toMatch(new RegExp(`^${label} could`));
		}
	});

	it("tells about inventory rows apart from the files that started empty", async () => {
		h.files = [
			{ label: "inventory", backup: "/d/inventory.csv.corrupt-1" },
			{ label: "planner", backup: "/d/planner.json.corrupt-1" },
		];
		await notifyRecoveredFiles();
		expect(h.toasts).toHaveLength(2);
		expect(h.toasts[0]).toContain("inventory.csv.corrupt-1");
		expect(h.toasts[0]).not.toContain("started empty");
		expect(h.toasts[1]).not.toContain("nventory");
	});
});
