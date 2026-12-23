/** Match tracker labels to the names in the game item list. */
const CARRACK_VARIANTS = new Map([
	["advance", "Advance"],
	["balance", "Balance"],
	["volante", "Volante"],
	["valor", "Valor"],
]);

const CHEONGUN_PARTS = new Map([
	["cheongun_cannon", "Cannon"],
	["cheongun_sail", "Sail"],
	["cheongun_figurehead", "Figurehead"],
	["cheongun_plating", "Plating"],
]);

function gearName(name: string): string {
	if (!/^(?:\+10 )?(?:Epheria |Panokseon: )/.test(name)) return name;
	return name
		.replace(/^\+10 | \+10$/g, "")
		.replace("Epheria Caravel: Brass Prow", "Epheria Caravel: Brass Figurehead")
		.replace("Epheria Galleass: Dragon Prow", "Epheria Galleass: Black Dragon Figurehead")
		.replace(/^(Panokseon: (?:Cheongun|Byukgye)'s) (Cannon|Sail|Figurehead|Plating)$/, "$1 Enhanced $2");
}

export function shipStageName(name: string): string {
	const carrack = /^Carrack (Advance|Balance|Volante|Valor)( \(.+\))?$/.exec(name);
	if (carrack) {
		const [, variant, part] = carrack;
		return part ? `Epheria Carrack: ${variant}${part}` : `Ship License: Epheria Carrack - ${variant}`;
	}
	if (name === "Panokseon" || name === "Panokseon Cheongun") return "Ship License: Panokseon";
	return gearName(name);
}

export function shipMaterialName(name: string, variant: string, stageId?: string): string {
	const title = CARRACK_VARIANTS.get(variant);
	const gear = gearName(name);
	if (title) {
		const chiro = /^Epheria Carrack: (Chiro's .+)$/.exec(gear);
		if (chiro) return `Epheria Carrack: ${title} (${chiro[1]})`;
		if (gear === "Epheria Carrack Parts Upgrade Permit" || gear === "Falasi's Epheria Carrack Parts Upgrade Permit") {
			return `${gear}: ${title}`;
		}
	}
	if (name === "Blueprint: Cheongun" && stageId) {
		const part = CHEONGUN_PARTS.get(stageId);
		if (part) return `Blueprint: Cheongun's ${part}`;
	}
	return gear;
}
