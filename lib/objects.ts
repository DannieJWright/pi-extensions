// Shared object guard. Pure: no files, no pi imports.

/** True for a non-null object that is not an array. Class instances, such as Date or Map, also pass. */
export function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
