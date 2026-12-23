// Reject JSON numbers that JSON.parse/JSON.stringify would change, including in nested values.
export class JsonRoundtripError extends Error {}

function decimalParts(text: string): string {
	const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text)!;
	let digits = `${match[2]}${match[3] ?? ""}`.replace(/^0+/, "");
	if (!digits) return "0";
	let exponent = BigInt(match[4] ?? "0") - BigInt((match[3] ?? "").length);
	const trailing = /0+$/.exec(digits)?.[0].length ?? 0;
	if (trailing) { digits = digits.slice(0, -trailing); exponent += BigInt(trailing); }
	return `${match[1]}${digits}e${exponent}`;
}

/** Parse JSON text with `JSON.parse`, rejecting numbers that cannot round-trip. It does not strip comments: callers strip JSONC first with `lib/jsonc`. `offsetSpace` only labels error offsets as relative to that stripped text. */
export function parseRoundtripJson(text: string, file: string, offsetSpace: "JSON" | "stripped JSONC" = "JSON"): unknown {
	// Retain the recursive parse so excessive nesting fails during preflight.
	const parsed: unknown = JSON.parse(text, (_key, value) => value);
	const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
	for (let i = 0; i < text.length;) {
		if (text[i] === '"') {
			// JSON.parse already validated the string; escaped quotes are not terminators.
			for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++;
			i++;
		} else if (text[i] === "-" || (text[i] >= "0" && text[i] <= "9")) {
			number.lastIndex = i;
			const raw = number.exec(text)![0];
			const value = Number(raw);
			if (Object.is(value, -0) || !Number.isFinite(value) || decimalParts(raw) !== decimalParts(JSON.stringify(value))) {
				throw new JsonRoundtripError(`${file}: number ${raw} at offset ${i}${offsetSpace === "stripped JSONC" ? " in stripped JSONC" : ""} cannot be preserved by JSON serialization; edit it before generating`);
			}
			i = number.lastIndex;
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
