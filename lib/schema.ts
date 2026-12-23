import type { TUnsafe } from "typebox";

/**
 * Pairs a plain JSON-schema object with the static type of the arguments it accepts, so a tool's `execute`
 * receives typed `params` instead of `unknown`. The schema is passed through unchanged; nothing is validated
 * here. Pi validates calls against the schema, and the tool handlers still guard the values they read.
 */
export function toolSchema<Params>(schema: object): TUnsafe<Params> {
	return schema as TUnsafe<Params>;
}
