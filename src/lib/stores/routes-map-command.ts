import { writable, get } from "svelte/store";
import type { MapCommand } from "$lib/models/world-map";
import { takeMapCommand } from "$lib/utils/detached-map-session";

export const routesMapCommand = writable<MapCommand | null>(null);
/** An island another screen asks Routes to open, as a pick in its own search. RoutesView clears it. */
export const routesIslandRequest = writable<string | null>(null);
let sequence = 0;
let consumed = 0;

export function issueRoutesMapCommand(build: (sequence: number) => MapCommand | null): void {
	const command = build(sequence + 1);
	if (!command) return;
	sequence++;
	routesMapCommand.set(command);
}

export function acknowledgeRoutesMapCommand(sequence: number): void {
	const current = get(routesMapCommand);
	if (current?.seq !== sequence) return;
	consumed = takeMapCommand(current, consumed).consumed;
	routesMapCommand.set(null);
}

export function lastRoutesMapCommand(): number {
	return consumed;
}
