import { test } from "node:test";
import assert from "node:assert/strict";
import { toolSchema } from "./schema.ts";

test("toolSchema returns the schema object it was given, unchanged", () => {
	const schema = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };
	const typed = toolSchema<{ name: string }>(schema);
	assert.equal(typed as unknown, schema);
	assert.deepEqual(typed, { type: "object", properties: { name: { type: "string" } }, required: ["name"] });
});
