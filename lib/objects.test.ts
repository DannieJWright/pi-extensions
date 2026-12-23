import test from "node:test";
import assert from "node:assert/strict";
import { isObject } from "./objects.ts";

// Pure module: no files, HOME or ledger paths are touched.

test("isObject accepts plain objects, including empty ones", () => {
	assert.equal(isObject({}), true);
	assert.equal(isObject({ a: 1 }), true);
	assert.equal(isObject(Object.create(null)), true);
});

test("isObject rejects arrays, null and primitives", () => {
	assert.equal(isObject([]), false);
	assert.equal(isObject([{}]), false);
	assert.equal(isObject(null), false);
	assert.equal(isObject(undefined), false);
	assert.equal(isObject("text"), false);
	assert.equal(isObject(1), false);
	assert.equal(isObject(true), false);
	assert.equal(isObject(() => ({})), false);
});

test("isObject narrows the type so keys can be read", () => {
	const value: unknown = { name: "x" };
	if (!isObject(value)) assert.fail("expected an object");
	assert.equal(value.name, "x");
});
