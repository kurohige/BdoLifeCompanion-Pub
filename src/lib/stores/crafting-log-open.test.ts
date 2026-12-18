/**
 * Opening the craft log screen. It used to read the file again every time, which
 * replaced the rows in memory: a craft whose save had failed, or was still being
 * written, was gone, and the next save wrote the file without it.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { get } from "svelte/store";

const showToast = vi.fn();
vi.mock("$lib/stores/toast", () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { addCraftingSession, craftingLogStore, loadCraftingLog, openCraftingLog, type CraftingSession } from "./crafting-log";
import { discardPendingSaves, flushPendingSaves, pendingSaveKeys } from "$lib/services/pending-saves";

let file: CraftingSession[];
let canRead: boolean;
let canWrite: boolean;
const craft = (name: string) => addCraftingSession(name, name, "cooking", 0, 1, 1, 1);
const names = () => get(craftingLogStore).map((s) => s.recipeName);
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
	discardPendingSaves();
	showToast.mockReset();
	file = [];
	canRead = true;
	canWrite = true;
	invoke.mockReset();
	invoke.mockImplementation(async (cmd: string, args?: { sessions: CraftingSession[] }) => {
		if (cmd === "load_crafting_log") {
			if (!canRead) throw new Error("access denied");
			return structuredClone(file);
		}
		if (cmd === "save_crafting_log") {
			if (!canWrite) throw new Error("disk full");
			file = structuredClone(args!.sessions);
		}
		return undefined;
	});
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	craftingLogStore.set([]);
});

describe("opening the craft log", () => {
	it("keeps a craft whose save failed, and the retry writes it", async () => {
		await loadCraftingLog();
		craft("Beer");
		await settle();
		canWrite = false;
		craft("Grilled Sausage");
		await settle();
		await openCraftingLog();
		expect(names()).toEqual(["Grilled Sausage", "Beer"]);
		expect(pendingSaveKeys()).toContain("crafting-log");
		canWrite = true;
		expect(await flushPendingSaves()).toEqual([]);
		expect(file.map((s) => s.recipeName)).toEqual(["Grilled Sausage", "Beer"]);
	});

	it("keeps a craft that is still being written", async () => {
		await loadCraftingLog();
		const write = invoke.getMockImplementation()!;
		invoke.mockImplementation(async (cmd: string, ...a: unknown[]) => {
			if (cmd === "save_crafting_log") await settle();
			return write(cmd, ...a);
		});
		craft("Beer");
		await openCraftingLog();
		expect(names()).toEqual(["Beer"]);
	});

	it("reads a file that could not be read at startup, and adds the crafts logged since", async () => {
		file = [{ id: "old", recipeId: "beer", recipeName: "Beer" } as CraftingSession];
		canRead = false;
		await loadCraftingLog();
		craft("Grilled Sausage");
		await settle();
		expect(file.map((s) => s.recipeName)).toEqual(["Beer"]); // never overwritten while unread

		await openCraftingLog(); // still unreadable: the craft stays on the screen
		expect(names()).toEqual(["Grilled Sausage"]);

		canRead = true;
		await openCraftingLog();
		await settle();
		expect(names()).toEqual(["Grilled Sausage", "Beer"]);
		expect(file.map((s) => s.recipeName)).toEqual(["Grilled Sausage", "Beer"]);
	});
});
