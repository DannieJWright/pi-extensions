// Reject JSON numbers that JSON.parse/JSON.stringify would change, including in nested values.
export class JsonRoundtripError extends Error {}

/** A syntax error from JSON text, named by file; still a SyntaxError so callers that skip malformed files keep working. */
export class JsonSyntaxError extends SyntaxError {}

const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const numberToken = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** Canonical form of a JSON number: sign, significant digits and a decimal exponent. */
function decimalParts(text: string): string {
	const [, sign, whole, fraction = "", exponent = "0"] = decimalPattern.exec(text)!;
	const digits = `${whole}${fraction}`.replace(/^0+/, "");
	if (!digits) return "0";
	const significant = digits.replace(/0+$/, "");
	const shift = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length);
	return `${sign}${significant}e${shift}`;
}

function parseJsonText(text: string, file: string): unknown {
	try {
		// Retain the recursive parse so excessive nesting fails during preflight.
		return JSON.parse(text, (_key, value) => value);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		throw new JsonSyntaxError(`${file}: not valid JSON (${error.message})`);
	}
}

/** Index after the string that opens at `start`. JSON.parse already validated it; escaped quotes are not terminators. */
function endOfString(text: string, start: number): number {
	let i = start + 1;
	while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
	return i + 1;
}

function isNumberStart(char: string): boolean {
	return char === "-" || (char >= "0" && char <= "9");
}

function assertPreservable(raw: string, file: string, offset: number, offsetSpace: string): void {
	const value = Number(raw);
	if (!Object.is(value, -0) && Number.isFinite(value) && decimalParts(raw) === decimalParts(JSON.stringify(value))) return;
	const where = offsetSpace === "stripped JSONC" ? " in stripped JSONC" : "";
	throw new JsonRoundtripError(`${file}: number ${raw} at offset ${offset}${where} cannot be preserved by JSON serialization; edit it before generating`);
}

/** Parse JSON text with `JSON.parse`, rejecting numbers that cannot round-trip. Malformed text throws a `JsonSyntaxError` naming the file. It does not strip comments: callers strip JSONC first with `lib/jsonc`. `offsetSpace` only labels error offsets as relative to that stripped text. */
export function parseRoundtripJson(text: string, file: string, offsetSpace: "JSON" | "stripped JSONC" = "JSON"): unknown {
	const parsed = parseJsonText(text, file);
	for (let i = 0; i < text.length;) {
		if (text[i] === '"') i = endOfString(text, i);
		else if (isNumberStart(text[i])) {
			numberToken.lastIndex = i;
			assertPreservable(numberToken.exec(text)![0], file, i, offsetSpace);
			i = numberToken.lastIndex;
		} else i++;
	}
	return parsed;
}

/** Guard generated objects at the serialization boundary as well. */
export function assertRoundtripValues(value: unknown, where: string): void {
	if (typeof value === "number" && (Object.is(value, -0) || !Number.isFinite(value))) {
		throw new JsonRoundtripError(`${where}: number ${Object.is(value, -0) ? "-0" : String(value)} cannot be preserved by JSON serialization`);
	}
	if (Array.isArray(value)) value.forEach((child, i) => assertRoundtripValues(child, `${where}[${i}]`));
	else if (value !== null && typeof value === "object") for (const [key, child] of Object.entries(value)) assertRoundtripValues(child, `${where}.${key}`);
}
