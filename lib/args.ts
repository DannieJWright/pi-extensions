import { validateToolArguments } from "@earendil-works/pi-ai";
import type { TUnsafe } from "typebox";
import { isObject } from "./objects.ts";

// Decodes JSON text that a model sent where a tool schema declares an array or object. Pure, synchronous, never throws.
// Not handled: nested anyOf branches and $ref (no schema in this repository uses them); only top-level anyOf is read.
interface Schema {
	type?: unknown;
	items?: unknown;
	anyOf?: unknown;
	properties?: Record<string, Schema>;
	[key: string]: unknown;
}
/** The fields validateToolArguments reads from a tool; pi-ai's own Tool type is wider than this repository needs. */
export interface ValidatedTool { name: string; parameters: unknown }
/** The tool call it validates: arguments are the model's raw JSON object. */
export interface ValidatedToolCall { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
// pi-ai types the call with its own JSON value types and returns any; this one cast narrows both to the shapes above.
export const validateToolCall = validateToolArguments as (tool: ValidatedTool, call: ValidatedToolCall) => unknown;

const MAX_TEXT = 8192, MAX_DEPTH = 8;
const wrappers = new WeakMap<Schema, Schema>();

/** Short single-line preview of a value for error text. */
export function preview(value: unknown, max = 60): string {
	const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** One-property wrapper, built once per property schema so Pi's own validator cache is reused too. */
export function wrapperSchema(property: Schema): Schema {
	let wrapper = wrappers.get(property);
	if (!wrapper) wrappers.set(property, wrapper = { type: "object", properties: { value: property }, required: ["value"] });
	return wrapper;
}

const isEncodable = (schema: Schema) => schema.type === "array" || schema.type === "object";

// Validity is decided by Pi's own validator (with coercion) for this property only; failure leaves the value alone.
function accepted(property: Schema, value: unknown): { value: unknown } | undefined {
	try {
		return { value: (validateToolCall({ name: "value", parameters: wrapperSchema(property) }, { type: "toolCall", id: "value", name: "value", arguments: { value } }) as { value: unknown }).value };
	} catch { return undefined; }
}

function walk(schemas: Schema[], value: unknown, depth: number): unknown {
	if (depth > MAX_DEPTH) return value;
	if (typeof value === "string") {
		const text = value.trim();
		// Only bracketed text up to 8 KiB is parsed, and only where the schema declares array or object (never string).
		if (value.length > MAX_TEXT || !(text.startsWith("[") || text.startsWith("{"))) return value;
		let decoded: unknown;
		try { decoded = JSON.parse(text); } catch { return value; }
		for (const schema of schemas.filter(isEncodable)) {
			// Decode nested text first: validation would otherwise coerce it into a one-item list.
			const result = accepted(schema, walk([schema], decoded, depth + 1));
			if (result) return result.value;
		}
		return value;
	}
	if (Array.isArray(value)) {
		// Recurse through items so nested arrays such as required_checks are handled; copy only when an item changed.
		const items = schemas.filter((schema) => schema.type === "array" && isObject(schema.items)).map((schema) => schema.items as Schema);
		if (!items.length) return value;
		const next = value.map((item) => walk(items, item, depth + 1));
		return next.some((item, index) => item !== value[index]) ? next : value;
	}
	if (!isObject(value)) return value;
	let copy: Record<string, unknown> | undefined;
	for (const key of Object.keys(value)) {
		const properties = schemas.filter((schema) => isObject(schema.properties?.[key])).map((schema) => schema.properties?.[key] as Schema);
		if (!properties.length) continue;
		const next = walk(properties, value[key], depth + 1);
		if (next !== value[key]) (copy ??= { ...value })[key] = next;
	}
	return copy ?? value;
}

/** Returns args with JSON-encoded array/object properties decoded, or the same args when nothing applies. */
export function normalizeJsonEncoded(schema: unknown, args: unknown): unknown {
	try {
		if (!isObject(args) || !isObject(schema)) return args;
		const branches: Schema[] = Array.isArray(schema.anyOf) ? schema.anyOf.filter(isObject) : [schema];
		// Pick the anyOf branch whose action const equals args.action; with no match use every branch's properties.
		const matched = branches.filter((branch) => branch.properties?.action?.const === args.action);
		return walk(matched.length ? matched : branches, args, 0);
	} catch { return args; }
}

/**
 * The `prepareArguments` body for a tool: decodes JSON-encoded properties and returns the result typed as the schema's
 * parameters. Pi types `prepareArguments` as returning the validated parameters, but this runs before validation, so the
 * cast below is the one place that claims a type the value does not yet have; Pi still validates the result against the
 * unchanged schema before `execute` runs.
 */
export function prepareJsonArguments<Params>(schema: TUnsafe<Params>, args: unknown): Params {
	return normalizeJsonEncoded(schema, args) as Params;
}
