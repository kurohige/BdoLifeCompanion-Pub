type ScratchpadKey = Pick<KeyboardEvent,
	"key" | "keyCode" | "defaultPrevented" | "isComposing" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

export function scratchpadKey(
	event: ScratchpadKey,
	scope: "field" | "window",
): "enter" | "escape" | "compose" | "search" | undefined {
	// Some IMEs report the commit key with isComposing already false.
	if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
	if (event.altKey || event.shiftKey || event.metaKey) return;

	if (scope === "field" && !event.ctrlKey) {
		if (event.key === "Enter") return "enter";
		if (event.key === "Escape") return "escape";
	}
	if (scope === "window" && event.ctrlKey) {
		const key = event.key.toLowerCase();
		if (key === "n") return "compose";
		if (key === "f") return "search";
	}
}
