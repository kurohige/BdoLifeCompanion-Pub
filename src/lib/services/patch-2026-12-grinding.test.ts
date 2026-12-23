import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GrindingSpotsData } from "../stores/grinding";

const catalog: GrindingSpotsData = JSON.parse(
	readFileSync(new URL("../../../static/data/grinding/grindspots.json", import.meta.url), "utf8"),
);
const itemIds: { ids: Record<string, number>; unresolved: string[] } = JSON.parse(
	readFileSync(new URL("../../../static/data/items/item-ids.json", import.meta.url), "utf8"),
);
const lootBySpot = new Map(catalog.spots.map(({ id, loot }) => [id, loot]));
const directTwilight = ["earring", "ring", "belt", "necklace"].map((kind) => `twilight_of_the_end_${kind}`);
const removedMaterials = ["sunset_primordial_pigment_edana", "sunset_primordial_luster_edana", "corrupt_oil_of_immortality"];

describe("December 17 grinding loot", () => {
	it.each([
		["bronze_fragment_of_deep_delusion", "Bronze Fragment of Deep Delusion", 980251, "common"],
		["shining_starlit_jade_powder", "Shining Starlit Jade Powder", 980250, "common"],
		["condensed_twilight_echo_i", "Condensed Twilight Echo I", 890106, "epic"],
		["condensed_twilight_echo_ii", "Condensed Twilight Echo II", 890107, "epic"],
		["condensed_twilight_echo_iii", "Condensed Twilight Echo III", 890108, "epic"],
	] as const)("records the verified catalog identity for %s", (id, name, sourceId, grade) => {
		expect(catalog.items[id]).toMatchObject({ id, name, source_id: sourceId, grade });
		const key = name.toLowerCase();
		expect(itemIds.ids[key]).toBe(sourceId);
		expect(itemIds.unresolved).not.toContain(key);
	});

	it.each([
		["hermesia_inner_castle", "i"],
		["magaia_temple", "ii"],
		["aresion_temple", "iii"],
		["scales_of_judgment", "iii"],
		["event_horizon", "iii"],
	])("replaces the direct Twilight drops in %s with Echo %s", (zone, tier) => {
		const loot = lootBySpot.get(zone)!;
		expect(loot.filter((id) => id.startsWith("condensed_twilight_echo_"))).toEqual([`condensed_twilight_echo_${tier}`]);
		expect(loot.filter((id) => directTwilight.includes(id))).toEqual([]);
	});

	it("keeps historical records and scopes the three material removals", () => {
		for (const id of [...directTwilight, ...removedMaterials]) {
			expect(catalog.items[id]?.id, id).toBe(id);
		}
		for (const zone of ["magaia_temple", "aresion_temple", "scales_of_judgment"]) {
			expect(lootBySpot.get(zone)!.filter((id) => removedMaterials.includes(id)), zone).toEqual([]);
		}
		for (const zone of ["aphrodon_temple", "hermesia_inner_castle", "event_horizon"]) {
			expect(lootBySpot.get(zone), zone).toEqual(expect.arrayContaining(removedMaterials));
		}
		expect(lootBySpot.get("aphrodon_temple")).toContain("twilight_of_the_end_earring");
		expect(lootBySpot.get("aresion_temple")).toContain("white_primordial_pigment_edana");
	});

	it.each([
		["honglim_base", ["essence_of_dawn"]],
		["gyfin_rhasia_temple_underground", ["bronze_fragment_of_deep_delusion", "void_tainted_whispers", "bronze_fragment_of_delusion"]],
		["orzekea_elvia", ["kabuas_artifact", "kabuas_fragment", "dehkias_artifact_all_damage_reduction", "dehkias_artifact_all_evasion", "dehkias_fragment", "ahkrad"]],
		["jade_starlight_forest", ["shining_starlit_jade_powder", "essence_of_dawn", "crystal_of_stalwart_fortitude", "crystal_of_dogged_patience", "crystal_of_unyielding_spirit", "starlit_jade_powder"]],
	] as const)("includes the patch rewards in %s", (zone, drops) => {
		expect(lootBySpot.get(zone)).toEqual(expect.arrayContaining([...drops]));
	});

	it.each([
		"aetherion_castle", "nymphamar_castle", "orbita_castle", "tenebraum_castle", "zephyros_castle", "dark_energy_floodlands",
	])("adds Crystallized Despair and Essence of Dawn to %s", (zone) => {
		expect(lootBySpot.get(zone)).toEqual(expect.arrayContaining(["crystallized_despair", "essence_of_dawn"]));
	});
});
