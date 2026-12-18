import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// text-fs-* are font sizes (not colours): without this, twMerge would let them
// swallow a text-colour class and vice versa.
const twMerge = extendTailwindMerge({
	extend: {
		classGroups: {
			"font-size": [{ text: ["fs-eyebrow", "fs-meta", "fs-body", "fs-title", "fs-screen", "fs-figure"] }],
			tracking: [{ tracking: ["eyebrow", "screen"] }],
		},
	},
});

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs));
}
