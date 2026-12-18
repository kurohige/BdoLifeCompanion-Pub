import { describe, it, expect } from "vitest";
import {
	normalizeName,
	collectItemNames,
	resolveItemIds,
	diffItemLists,
	type NameEntry,
	type ItemListEntry,
	type GroupOverride,
} from "./item-id-resolution";

const list: ItemListEntry[] = [
	{ id: 9205, name: "Aloe Cookie" },
	{ id: 37091, name: "Aloe Cookie" },
	{ id: 7301, name: "Hunter's Salad" },
	{ id: 6656, name: "Purified Water" },
	{ id: 37153, name: "Purified Water" },
	{ id: 40001, name: "Sugar" },
	{ id: 40002, name: "Sugar" },
	{ id: 7347, name: "Aloe" },
	{ id: 5555, name: "[Level 1] Pirates' Gunpowder" },
];

function entry(name: string, extra: Partial<NameEntry> = {}): NameEntry {
	return { key: name.toLowerCase(), name, fileIds: [], alternativeNames: [], ...extra };
}

function one(e: NameEntry, overrides = {}) {
	const r = resolveItemIds([e], list, overrides);
	return { r, d: r.decisions[0] };
}

describe("normalizeName", () => {
	it("ignores case and apostrophes", () => {
		expect(normalizeName("Hunters Salad")).toBe(normalizeName("Hunter’s Salad"));
		expect(normalizeName("HUNTER'S  salad")).toBe("hunters salad");
	});
});

describe("resolveItemIds", () => {
	it("override wins over everything, even a file id", () => {
		const { d } = one(entry("Aloe Cookie", { fileIds: [{ id: 9205, file: "x" }] }), { "aloe cookie": 37091 });
		expect(d.rule).toBe("override");
		expect(d.id).toBe(37091);
	});

	it("notes an override pointing at an unknown id but still applies it", () => {
		const { d } = one(entry("Anything"), { anything: 123456 });
		expect(d.id).toBe(123456);
		expect(d.notes.join(" ")).toMatch(/not in the item list/);
	});

	it("uses a file id when the game name agrees", () => {
		const { d } = one(entry("Aloe", { fileIds: [{ id: 7347, file: "gathering" }] }));
		expect(d.rule).toBe("file-id");
		expect(d.id).toBe(7347);
	});

	it("a file id settles a shared name (tiebreak-file-id), not the lowest id", () => {
		const { d } = one(entry("Aloe Cookie", { fileIds: [{ id: 37091, file: "grinding" }] }));
		expect(d.rule).toBe("tiebreak-file-id");
		expect(d.id).toBe(37091);
		expect(d.candidates).toEqual([9205, 37091]);
	});

	it("matches a file id whose name differs only by apostrophe", () => {
		const { d } = one(entry("Hunters Salad", { fileIds: [{ id: 7301, file: "recipe" }] }));
		expect(d.rule).toBe("file-id");
		expect(d.id).toBe(7301);
	});

	it("keeps a file id for a renamed item when no item has our name", () => {
		const { d } = one(entry("Pirates Gunpowder", { fileIds: [{ id: 5555, file: "barter" }] }));
		expect(d.rule).toBe("file-id-renamed");
		expect(d.id).toBe(5555);
	});

	it("prefers the name match over a file id that points at another item", () => {
		const { d } = one(entry("Aloe", { fileIds: [{ id: 40001, file: "gathering" }] }));
		expect(d.rule).toBe("name");
		expect(d.id).toBe(7347);
		expect(d.notes.join(" ")).toMatch(/different item/);
	});

	it("resolves a unique name, ignoring case and apostrophes", () => {
		const { d } = one(entry("hunters salad"));
		expect(d.rule).toBe("name");
		expect(d.id).toBe(7301);
	});

	it("picks the lowest id for a shared name with no file id", () => {
		const { d } = one(entry("Purified Water"));
		expect(d.rule).toBe("tiebreak-lowest");
		expect(d.id).toBe(6656);
		expect(d.candidates).toEqual([6656, 37153]);
	});

	it("makes a group of an unmatched name with alternatives", () => {
		const { r, d } = one(entry("Starch", { alternativeNames: ["Potato", "Corn"] }));
		expect(d.rule).toBe("group");
		expect(r.ids["starch"]).toBeUndefined();
		expect(r.groups["starch"]).toEqual({ label: "Starch", members: ["potato", "corn"] });
	});

	it("never turns a matched name into a group", () => {
		const { r, d } = one(entry("Sugar", { alternativeNames: ["Raw Sugar"] }));
		expect(d.rule).toBe("tiebreak-lowest");
		expect(r.groups["sugar"]).toBeUndefined();
	});

	it("puts an unmatched name with no alternatives in unresolved", () => {
		const { r, d } = one(entry("Mystery Thing"));
		expect(d.rule).toBe("unresolved");
		expect(r.unresolved).toEqual(["mystery thing"]);
	});
});

describe("group overrides", () => {
	const flourList: ItemListEntry[] = [
		...list,
		{ id: 7101, name: "Wheat Flour" },
		{ id: 37571, name: "Wheat Flour" },
		{ id: 7105, name: "Corn Flour" },
	];
	const flour = { flour: { label: "Flour", members: ["Wheat Flour", "Corn Flour"] } };
	const run = (e: NameEntry, ids = {}, groups: Record<string, GroupOverride> = flour) => resolveItemIds([e], flourList, ids, groups);

	it("makes a group of a category name and resolves every member to an id", () => {
		const r = run(entry("Flour"));
		expect(r.decisions[0].rule).toBe("group-override");
		expect(r.ids["flour"]).toBeUndefined();
		expect(r.unresolved).toEqual([]);
		expect(r.groups["flour"]).toEqual({
			label: "Flour",
			members: ["wheat flour", "corn flour"],
			memberIds: { "wheat flour": 7101, "corn flour": 7105 },
		});
		expect(r.problems).toEqual([]);
	});

	it("wins over a group derived from the slots and says so", () => {
		const r = run(entry("Flour", { alternativeNames: ["Barley Flour"] }));
		expect(r.groups["flour"].members).toEqual(["wheat flour", "corn flour"]);
		expect(r.decisions[0].notes.join(" ")).toMatch(/replaces the group derived from the slots \(Barley Flour\)/);
	});

	it("wins over an id pin and over a name match, and says so", () => {
		const r = run(entry("Sugar"), { sugar: 40001 }, { sugar: { label: "Sugar", members: ["Aloe"] } });
		expect(r.decisions[0].rule).toBe("group-override");
		expect(r.ids["sugar"]).toBeUndefined();
		const notes = r.decisions[0].notes.join(" ");
		expect(notes).toMatch(/id override .* ignored/);
		expect(notes).toMatch(/replaces the item match/);
	});

	it("keeps a derived group for names it does not override", () => {
		const r = resolveItemIds([entry("Starch", { alternativeNames: ["Aloe"] }), entry("Flour")], flourList, {}, flour);
		expect(r.groups["starch"].memberIds).toBeUndefined();
		expect(r.groups["flour"].memberIds).toBeDefined();
	});

	it("reports a member no item matches, and an override for a name the app does not use", () => {
		const r = run(entry("Flour"), {}, {
			flour: { label: "Flour", members: ["Wheat Flour", "Rye Flour"] },
			ghost: { label: "Ghost", members: [] },
		});
		expect(r.groups["flour"].memberIds).toEqual({ "wheat flour": 7101 });
		expect(r.problems).toHaveLength(2);
		expect(r.problems.join(" ")).toMatch(/rye flour/);
		expect(r.problems.join(" ")).toMatch(/ghost/);
	});
});

describe("collectItemNames", () => {
	const data = {
		recipes: {
			cooking: {
				recipes: [
					{
						name: "Beer",
						bdolytics_id: 9213,
						ingredients: [
							{ itemId: "Starch", alternatives: [{ itemId: "Potato", amount: 5 }, "Corn"] },
							{ itemId: "Mineral Water" },
						],
					},
					{
						name: "Cake",
						ingredients: [{ itemId: "Starch", alternatives: [{ itemId: "Wheat", amount: 5 }, { itemId: "potato", amount: 5 }] }],
					},
				],
			},
			alchemy: { recipes: [] },
			draughts: { recipes: [] },
		},
		grinding: { items: { rough_stone: { name: "Rough Stone", source_id: 4006 } } },
		hunting: { items: {} },
		gathering: { items: { potato: { name: "Potato", source_id: 7000 } } },
	};

	it("collects outputs, ingredients, alternatives and catalog names once each", () => {
		const names = collectItemNames(data).map((e) => e.key).sort();
		expect(names).toEqual(["beer", "cake", "mineral water", "potato", "rough stone", "starch", "wheat"]);
	});

	it("unions object alternatives across slots, skipping plain strings", () => {
		const starch = collectItemNames(data).find((e) => e.key === "starch")!;
		expect(starch.alternativeNames).toEqual(["Potato", "Wheat"]);
	});

	it("records the ids the files carry", () => {
		const e = collectItemNames(data);
		expect(e.find((x) => x.key === "beer")!.fileIds[0].id).toBe(9213);
		expect(e.find((x) => x.key === "potato")!.fileIds[0].id).toBe(7000);
	});
});

describe("diffItemLists", () => {
	it("reports added, removed and renamed ids", () => {
		const prev = [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 3, name: "C" }];
		const next = [{ id: 1, name: "A" }, { id: 2, name: "B2" }, { id: 4, name: "D" }];
		const d = diffItemLists(prev, next);
		expect(d.added.map((i) => i.id)).toEqual([4]);
		expect(d.removed.map((i) => i.id)).toEqual([3]);
		expect(d.renamed).toEqual([{ id: 2, from: "B", to: "B2" }]);
	});
});

describe("knowledge entries", () => {
	const kl: ItemListEntry[] = [
		{ id: 37978, name: "Adhesive for Upgrade", knowledge: true },
		{ id: 45510, name: "Adhesive for Upgrade" },
		{ id: 100, name: "Only Knowledge", knowledge: true },
		{ id: 101, name: "Only Knowledge", knowledge: true },
		{ id: 752008, name: "Mercenary's Experience" },
		{ id: 752009, name: "Mercenary's Experience" },
	];
	const run = (e: NameEntry) => {
		const r = resolveItemIds([e], kl);
		return r.decisions[0];
	};

	it("tiebreak-lowest skips a knowledge entry when a real item shares the name", () => {
		const d = run(entry("Adhesive for Upgrade"));
		expect(d.rule).toBe("tiebreak-lowest");
		expect(d.id).toBe(45510);
	});

	it("tiebreak-lowest still picks the lowest when every candidate is a knowledge entry", () => {
		expect(run(entry("Only Knowledge")).id).toBe(100);
	});

	it("an export id (file id) settles a shared name", () => {
		const d = run(entry("Adhesive for Upgrade", { fileIds: [{ id: 45510, file: "recipes/processing.json gameId" }] }));
		expect(d.rule).toBe("tiebreak-file-id");
		expect(d.id).toBe(45510);
	});

	it("several agreeing file ids: a real item beats a knowledge entry, else the lowest", () => {
		const both = run(entry("Adhesive for Upgrade", { fileIds: [{ id: 37978, file: "a" }, { id: 45510, file: "b" }] }));
		expect(both.id).toBe(45510);
		const two = run(entry("Mercenary's Experience", { fileIds: [{ id: 752009, file: "a" }, { id: 752008, file: "b" }] }));
		expect(two.id).toBe(752008);
		expect(two.notes.join(" ")).toMatch(/data files disagree/);
	});
});

describe("collectItemNames: processing ids", () => {
	const data = {
		recipes: {
			processing: {
				recipes: [
					{
						name: "Powder",
						outputGameId: 11,
						ingredients: [{ itemId: "Ore", gameId: 22 }],
						byproducts: [{ itemId: "Ore", gameId: 23 }, { itemId: "Dust Not Used Elsewhere", gameId: 99 }],
					},
				],
			},
		},
		grinding: { items: {} },
		hunting: { items: {} },
		gathering: { items: {} },
	};

	it("records output and ingredient ids, and byproduct ids only for names already in use", () => {
		const e = collectItemNames(data);
		expect(e.find((x) => x.key === "powder")!.fileIds.map((f) => f.id)).toEqual([11]);
		expect(e.find((x) => x.key === "ore")!.fileIds.map((f) => f.id)).toEqual([22, 23]);
		expect(e.find((x) => x.key === "dust not used elsewhere")).toBeUndefined();
	});
});
