import { afterEach, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { gameTextFor } from "../services/item-text";

vi.mock("./recipes", () => ({ catalogsStore: {} }));
vi.mock("./grinding", () => ({ grindingDataStore: {} }));
vi.mock("./hunting", () => ({ huntingDataStore: {} }));
vi.mock("./planner", () => ({ navigateToRecipeStore: {} }));

const facts = { "1": { id: 1, name: "Item", grade: 1, fetched: "" } };
const en = { "1": { description: "English text" }, "2": { description: "English-only text" } };
const es = { "1": { description: "Texto español" } };
const response = (data: unknown) => ({ ok: true, json: async () => data });
const factsPath = "/data/items/items.json";
const enPath = "/data/items/text.en.json";
const esPath = "/data/items/text.es.json";

async function setup() {
	vi.resetModules();
	const pending = new Map<string, (result: unknown) => void>();
	const fetch = vi.fn((url: string) => new Promise((resolve) => pending.set(url, resolve)));
	vi.stubGlobal("fetch", fetch);
	const { ensureItemData, itemDataStore } = await import("./item-info");
	return {
		load: ensureItemData,
		state: () => get(itemDataStore),
		reply: (url: string, result: unknown) => pending.get(url)!(result),
		fetch,
	};
}

afterEach(() => vi.unstubAllGlobals());

it("waits for both facts and text for concurrent callers", async () => {
	const { load, state, reply, fetch } = await setup();
	const first = load("en");
	const finished = vi.fn();
	const second = load("en").then(finished);
	reply(enPath, response(en));
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(state().status).toBe("loading");
	expect(finished).not.toHaveBeenCalled();
	reply(factsPath, response({ items: facts }));
	await Promise.all([first, second]);
	expect(state()).toEqual({ locale: "en", status: "ready", facts, text: en });
	expect(fetch.mock.calls).toEqual([[factsPath], [enPath]]);
});

it("clears the old language immediately and reuses successful text on a return switch", async () => {
	const { load, state, reply, fetch } = await setup();
	const english = load("en");
	reply(factsPath, response({ items: facts }));
	reply(enPath, response(en));
	await english;
	expect(gameTextFor(state().text, 2)).toEqual(en["2"]);
	const spanish = load("es");
	expect(state()).toEqual({ locale: "es", status: "loading", facts, text: {} });
	reply(esPath, response(es));
	await spanish;
	expect(state().text).toEqual(es);
	expect(gameTextFor(state().text, 2)).toBeNull();
	await load("en");
	expect(state().text).toEqual(en);
	expect(fetch.mock.calls).toEqual([[factsPath], [enPath], [esPath]]);
});

it("shares reads during fast switches and retries a stale missing language", async () => {
	const { load, state, reply, fetch } = await setup();
	const first = load("en");
	const stale = load("es");
	const latest = load("en");
	reply(factsPath, response({ items: facts }));
	reply(enPath, response(en));
	await Promise.all([first, latest]);
	reply(esPath, { ok: false });
	await stale;
	expect(state()).toEqual({ locale: "en", status: "ready", facts, text: en });
	expect(fetch.mock.calls).toEqual([[factsPath], [enPath], [esPath]]);

	const spanish = load("es");
	reply(esPath, { ok: false });
	await spanish;
	expect(state()).toEqual({ locale: "es", status: "missing", facts, text: {} });
	const retry = load("es");
	reply(esPath, response(es));
	await retry;
	expect(state().text).toEqual(es);
	expect(fetch.mock.calls).toEqual([[factsPath], [enPath], [esPath], [esPath], [esPath]]);
});
