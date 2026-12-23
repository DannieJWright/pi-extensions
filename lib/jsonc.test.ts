import { test } from "node:test";
import assert from "node:assert/strict";
import { JsoncError, parseJsonc, stripJsonc } from "./jsonc.ts";

test("parseJsonc reads line comments, block comments and trailing commas", () => {
	const text = `{
	// a line comment
	"a": 1, /* a block comment */
	"list": [1, 2, /* last */ ],
	"nested": { "b": true, },
}`;
	assert.deepEqual(parseJsonc(text, "sample.jsonc"), { a: 1, list: [1, 2], nested: { b: true } });
});

test("stripJsonc leaves comment markers and commas inside strings untouched", () => {
	const parsed = parseJsonc('{ "url": "http://example.test/a,]", "note": "/* not a comment */", "q": "say \\"//\\"" }', "sample.jsonc");
	assert.deepEqual(parsed, { url: "http://example.test/a,]", note: "/* not a comment */", q: 'say "//"' });
	assert.equal(stripJsonc('"a, // b"'), '"a, // b"');
});

test("parseJsonc names the source when the text is not valid", () => {
	assert.throws(
		() => parseJsonc("{ nope }", "bad.jsonc"),
		(error: unknown) => error instanceof JsoncError && /^bad\.jsonc: not valid JSONC \(.+\)\. Positions refer to the text after comments are removed\.$/.test(error.message),
	);
});

test("an unterminated block comment is reported as invalid JSONC", () => {
	assert.throws(
		() => parseJsonc('{ "a": 1 /* open', "open.jsonc"),
		(error: unknown) => error instanceof JsoncError && error.message.startsWith("open.jsonc: not valid JSONC (Unterminated block comment in JSONC.)"),
	);
});
