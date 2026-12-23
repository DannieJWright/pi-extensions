// Query-term and name normalisation shared by both scoring engines and by resolution.

/** A term below this length after normalisation is skipped, so a single letter cannot satisfy a substring test against every name. */
export const MIN_TERM_LENGTH = 3;

/** Punctuation around a term: quotes, brackets, commas, sentence stops. Internal punctuation stays, because a model id such as qwen3.8-flash-next is matched as written. */
function stripSurroundingPunctuation(value: string): string {
	return value.replace(/^[^\p{L}\p{N}]+/gu, "").replace(/[^\p{L}\p{N}]+$/gu, "");
}

/** Normalise one query term for case-insensitive matching. A term is already one whitespace-delimited token: the skill splits prose before calling the tools. Returns null when the term is shorter than MIN_TERM_LENGTH, which the caller skips. */
export function normalizeTerm(raw: string): string | null {
	const term = stripSurroundingPunctuation(raw.trim()).toLowerCase();
	return term.length < MIN_TERM_LENGTH ? null : term;
}

/** Normalise a role name for lookup under `complexities.<name>.agents`: trim, lowercase, remove exactly one trailing s. Callers apply this to the config role key too, so both sides compare equal even where the result reads oddly (`process` becomes `proces`). */
export function normalizeRole(raw: string): string {
	const normalized = raw.trim().toLowerCase();
	return normalized.endsWith("s") ? normalized.slice(0, -1) : normalized;
}

/** Case-insensitive form of a config name or tag entry. Internal punctuation stays, so a model id such as qwen3.8-flash-next compares as written. */
export function comparable(raw: string): string {
	return raw.trim().toLowerCase();
}

/** Exact equality or a substring hit in either direction between a query value (an explicit name field or a term) and a config name. The minimum term length belongs to normalizeTerm, not to an explicit field. */
export function nameMatches(queryValue: string, name: string): boolean {
	return queryValue === name || name.includes(queryValue) || queryValue.includes(name);
}

/** The largest of the awards one term qualifies for, or 0 when it qualifies for none. */
export function largestAward(qualified: readonly number[]): number {
	return Math.max(0, ...qualified);
}

/** Query tag terms ready for matching by either engine. A non-string entry is skipped before normalisation (element types belong to the tool schema), and a term below MIN_TERM_LENGTH is dropped. */
export function normalizedTerms(tags: readonly string[]): string[] {
	return tags.filter((entry) => typeof entry === "string").map(normalizeTerm).filter((term): term is string => term !== null);
}
