import { isAdditionalOutputs, type RecordedOutput } from "$lib/models/session-sharing";
import { renamedRecipeName, nameMatches } from "$lib/services/recipe-renames";

export type OutputIdentity = Pick<RecordedOutput, "itemId" | "name">;
export type PrimaryOutput = { itemId?: string; name: string };
export type OutputDraft = OutputIdentity & { quantity: string };

function identity(value: string): string {
	return value.trim().toLowerCase().replace(/_/g, " ");
}

function sameOutput(a: PrimaryOutput, b: PrimaryOutput): boolean {
	return (a.itemId !== undefined && b.itemId !== undefined && identity(a.itemId) === identity(b.itemId))
		|| identity(renamedRecipeName(a.name)) === identity(renamedRecipeName(b.name));
}

export function finalizedExtraOutputs(draft: readonly OutputDraft[], primary: PrimaryOutput): RecordedOutput[] | null {
	const outputs: RecordedOutput[] = [];
	for (const { itemId, name, quantity } of draft) {
		const output = { itemId, name, count: /^\d+$/.test(quantity.trim()) ? Number(quantity) : NaN };
		if (sameOutput(output, primary) || outputs.some((prior) => sameOutput(prior, output))) return null;
		outputs.push(output);
	}
	return isAdditionalOutputs(outputs) ? outputs : null;
}

export function searchExtraOutputs(
	items: Iterable<{ key: string; name: string; isGroup: boolean }>,
	search: string,
	excluded: readonly PrimaryOutput[],
): OutputIdentity[] {
	const query = search.trim().toLowerCase();
	const matches: OutputIdentity[] = [];
	if (query.length < 2) return matches;
	for (const item of items) {
		if (item.isGroup || !nameMatches(item.name, query)) continue;
		const candidate = { itemId: item.key, name: item.name };
		if (excluded.some((output) => sameOutput(candidate, output))) continue;
		matches.push(candidate);
		if (matches.length === 12) break;
	}
	return matches;
}
