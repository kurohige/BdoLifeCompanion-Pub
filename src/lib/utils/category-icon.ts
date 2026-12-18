/** The painted category icon the Crafting sub-tabs use (the draught asset is singular: draught.png). */
export function categoryIconPath(cat: string): string {
	if (cat === "cooking") return "/icons/cooking.png";
	if (cat === "alchemy") return "/icons/alchemy.png";
	if (cat === "furniture") return "/icons/furniture.png";
	if (cat === "processing") return "/icons/processing.png";
	return "/icons/draught.png";
}
