/**
 * Furniture labels resolved to messages. paraglide messages must be called by name, so each
 * specialty is a case: the data stores only the specialty's name ("Ceramics"), never a sentence.
 * Workshop types and specialty names stay English in Spanish (owner, 2026-12-13).
 */
import { m } from "$lib/paraglide/messages";
import type { Workshop } from "$lib/models/recipe";
import { specialtyKeyId } from "$lib/services/furniture-filter";

export function specialtyLabel(label: string | undefined): string {
	switch (specialtyKeyId(label)) {
		case "ceramics":
			return m.furniture_specialty_ceramics();
		case "florin":
			return m.furniture_specialty_florin();
		case "tarif":
			return m.furniture_specialty_tarif();
		case "grana":
			return m.furniture_specialty_grana();
		case "arehaza":
			return m.furniture_specialty_arehaza();
		case "duvencrune":
			return m.furniture_specialty_duvencrune();
		case "odraxxia":
			return m.furniture_specialty_odraxxia();
		default:
			return label ?? "";
	}
}

/** "Furniture Workshop", "Old Moon Furniture Workshop", "Florin Workshop". */
export function workshopTypeFull(w: Pick<Workshop, "type" | "label">): string {
	if (w.type === "old-moon") return m.furniture_type_old_moon();
	if (w.type === "specialty") return m.furniture_type_specialty({ label: specialtyLabel(w.label) });
	return m.furniture_type_furniture();
}

/** "Furniture", "Old Moon", or the specialty's own name. */
export function workshopTypeShort(w: Pick<Workshop, "type" | "label">): string {
	if (w.type === "old-moon") return m.furniture_type_old_moon_short();
	if (w.type === "specialty") return specialtyLabel(w.label) || m.furniture_type_specialty_short();
	return m.furniture_type_furniture_short();
}

/** The filter's type option label (generic "Specialty", not one of the seven). */
export function typeOptionLabel(type: Workshop["type"]): string {
	if (type === "old-moon") return m.furniture_type_old_moon_short();
	if (type === "specialty") return m.furniture_type_specialty_short();
	return m.furniture_type_furniture_short();
}

/** The data has a town only for the Calpheon City houses; the region stands in everywhere else. */
export function workshopPlace(w: Pick<Workshop, "town" | "region">): string {
	return w.town ? `${w.town}, ${w.region}` : w.region;
}

/** "2 CP · 5 total", or "3 CP" when both figures are equal. */
export function cpText(w: Pick<Workshop, "cpBuilding" | "cpTotal">): string {
	return w.cpBuilding === w.cpTotal
		? m.furniture_cp_one({ cp: w.cpBuilding })
		: m.furniture_cp({ building: w.cpBuilding, total: w.cpTotal });
}

export function cpTitle(w: Pick<Workshop, "cpBuilding" | "cpTotal">): string {
	return m.furniture_cp_title({ building: w.cpBuilding, total: w.cpTotal });
}
