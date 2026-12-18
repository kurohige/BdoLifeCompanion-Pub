// Pure builder for the startup "files set aside" notice. No paraglide or
// locale imports: the caller passes translated labels and message functions.

export interface RecoveredFileInfo {
	label: string;
	backup: string;
}

export interface RecoveredMessages {
	one: (args: { label: string; file: string }) => string;
	many: (args: { list: string }) => string;
}

/** File name only: the part after the last / or \. */
export function baseName(path: string): string {
	return path.split(/[\\/]/).pop() || path;
}

/**
 * @param files   what Rust recovered
 * @param labels  display names keyed by the Rust label; unknown labels fall back to the raw label
 * @returns the message, or null when nothing was recovered
 */
export function buildRecoveredMessage(
	files: RecoveredFileInfo[],
	labels: Record<string, string>,
	messages: RecoveredMessages,
): string | null {
	if (files.length === 0) return null;
	const name = (f: RecoveredFileInfo) => labels[f.label] ?? f.label;
	if (files.length === 1) {
		return messages.one({ label: name(files[0]), file: baseName(files[0].backup) });
	}
	const list = files.map((f) => `${name(f)} (${baseName(f.backup)})`).join(", ");
	return messages.many({ list });
}
