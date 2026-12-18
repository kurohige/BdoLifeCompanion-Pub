/**
 * The "Crystals" filter of the Processing and Alchemy tabs (docs/CRYSTALS_INVENTORY.md, owner 2026-12-15:
 * a name filter, no new tab). Pure: it only reads an output's name.
 *
 * A name counts when it holds the word "Crystal" and is not one of these:
 *  - an event or party tag: a name that starts with "[" ("[Event] Snow Crystal of Eternal Winter");
 *  - not a crystal itself: the last word is a fragment, container or gear piece (Shard, Box, Coupon, Chest,
 *    Pouch, Package, Ticket, Gloves, Boots, Helmet, Armor, Shoes), as in "Sharp Black Crystal Shard"
 *    or "Wind Crystal Gloves".
 * "Crystal Extraction Tool" counts: the owner lists it among the crystal families to keep.
 */

const NOT_A_CRYSTAL_LAST_WORD = new Set([
	"shard",
	"shards",
	"box",
	"coupon",
	"chest",
	"pouch",
	"package",
	"ticket",
	"gloves",
	"boots",
	"helmet",
	"armor",
	"shoes",
]);

export function isCrystalName(name: string): boolean {
	const trimmed = name.trim();
	if (trimmed === "" || trimmed.startsWith("[")) return false;
	if (!/\bcrystals?\b/i.test(trimmed)) return false;
	const last = trimmed.split(/\s+/).at(-1)!.toLowerCase();
	return !NOT_A_CRYSTAL_LAST_WORD.has(last);
}
