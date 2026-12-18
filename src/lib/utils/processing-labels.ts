/**
 * Display labels for processing methods. The data stores only the method id; the label is a message
 * key `processing_method_<id>` (hyphens become underscores). The method names stay English in the
 * Spanish build (docs/CRAFTING_DATA_DESIGN.md, answer 7), but they still go through the keys.
 */

import { m } from "$lib/paraglide/messages";

/** "Heating", "Simple Alchemy"... For an unknown or missing id the id itself is returned. */
export function processingMethodLabel(method: string | undefined): string {
	switch (method) {
		case "heating":
			return m.processing_method_heating();
		case "chopping":
			return m.processing_method_chopping();
		case "drying":
			return m.processing_method_drying();
		case "filtering":
			return m.processing_method_filtering();
		case "grinding":
			return m.processing_method_grinding();
		case "shaking":
			return m.processing_method_shaking();
		case "simple-alchemy":
			return m.processing_method_simple_alchemy();
		case "simple-cooking":
			return m.processing_method_simple_cooking();
		default:
			return method ?? "";
	}
}

/** The yield per action as shown to the user: "1", "1–4" for a range (an en dash, never a hyphen). */
export function yieldText(outputAmount: number | undefined, outputAmountMax: number | undefined): string {
	const lo = outputAmount ?? 1;
	return outputAmountMax !== undefined && outputAmountMax > lo ? `${lo}–${outputAmountMax}` : String(lo);
}
