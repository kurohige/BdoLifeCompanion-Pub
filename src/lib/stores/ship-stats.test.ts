import { describe, it, expect } from "vitest";
import { get } from "svelte/store";
import { readFileSync } from "node:fs";
import { shipStatsTierStore } from "./ui-state";

const data = JSON.parse(readFileSync("static/data/bartering/ship-stats.json", "utf8"));
const FIELDS = ["hp", "rations", "weight", "speed", "accel", "turn", "brake", "inventory", "cabins", "cannons", "reloadSeconds"];

describe("ship-stats.json", () => {
	it("has four variants with four complete tiers", () => {
		expect(data.variants).toHaveLength(4);
		for (const v of data.variants) {
			for (const tier of ["base", "green+10", "blue+10", "yellow+10"]) {
				for (const f of FIELDS) expect(typeof v.tiers[tier][f], `${v.variant} ${tier} ${f}`).toBe("number");
			}
		}
	});
	it("yellow is at least blue for hp, rations, weight and speed", () => {
		for (const v of data.variants) {
			for (const f of ["hp", "rations", "weight", "speed"]) {
				expect(v.tiers["yellow+10"][f]).toBeGreaterThanOrEqual(v.tiers["blue+10"][f]);
			}
		}
	});
});

describe("shipStatsTierStore", () => {
	it("defaults to blue and remembers the choice", () => {
		expect(get(shipStatsTierStore)).toBe("blue+10");
		shipStatsTierStore.set("yellow+10");
		expect(get(shipStatsTierStore)).toBe("yellow+10");
		shipStatsTierStore.set("blue+10");
	});
});
