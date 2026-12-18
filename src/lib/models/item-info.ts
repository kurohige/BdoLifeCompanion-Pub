/**
 * Item details: the per-item game facts and text (docs/ITEM_DATA_DESIGN.md, "Data model").
 * `items.json` carries `ItemFacts`, `text.<lang>.json` carries `ItemText`, both keyed by game id.
 */

export interface ItemFacts {
	id: number;
	/** The game's own spelling: the panel title when the data knows the item. */
	name: string;
	grade: number;
	type?: string;
	weight?: number;
	tradeable?: boolean;
	onMarket?: boolean;
	substitutionGroup?: number;
	fetched: string;
}

export interface ItemText {
	description?: string;
	effect?: string[];
	obtain?: string;
	notes?: string[];
	lore?: string;
}

export interface ItemsFile {
	version: number;
	source: string;
	items: Record<string, ItemFacts>;
}

export type ItemTextFile = Record<string, ItemText>;
