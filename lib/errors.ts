// Shared error helpers. Pure: no files, no pi imports.

/** The text of a thrown value: an Error's message, otherwise the value converted to a string. */
export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** The Node errno code (for example `ENOENT`) of a thrown value, or undefined when it has none. Accepts null and undefined. */
export function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException)?.code;
}
