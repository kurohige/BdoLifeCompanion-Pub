import { expect, it } from "vitest";
import { exactRecipeMatchesFirst } from "./exact-product-search";
import { searchMatch, usesExactIngredient } from "./match-reason";

const nameOf = (id: string) => id;
const recipe = (name: string, input: string, alternative?: string) => ({
	name,
	ingredients: [{ itemId: input, alternatives: alternative ? [{ itemId: alternative }] : [] }],
});

it.each(["Sugar", "Oil of Tranquility"])("prioritizes the output and exact uses of %s", (item) => {
	const query = `  ${item.toUpperCase()}  `;
	const q = query.trim().toLowerCase();
	const rows = [
		recipe(`A partial use`, `Refined ${item}`),
		recipe("B exact alternative", "Water", item),
		recipe("C exact use", item),
		recipe(`D partial product: ${item}`, "Water"),
		recipe(item, "Water"),
		recipe("E unrelated", "Water"),
	];
	const matches = rows.filter((row) => searchMatch(row, q, nameOf));
	const ranked = exactRecipeMatchesFirst(matches, query, (row) => row.name, (row, term) =>
		usesExactIngredient(row, term, nameOf),
	);
	expect(ranked).toEqual([rows[4], rows[1], rows[2], rows[0], rows[3]]);
	expect(matches).toEqual(rows.slice(0, 5));
});
