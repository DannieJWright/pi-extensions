import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { errorCode, errorMessage } from "./errors.ts";

// Pure module: the only file access reads a path that does not exist inside a fresh temporary directory.

test("errorMessage returns the message of an Error and of its subclasses", () => {
	assert.equal(errorMessage(new Error("boom")), "boom");
	assert.equal(errorMessage(new SyntaxError("bad token")), "bad token");
	assert.equal(errorMessage(new Error("")), "");
});

test("errorMessage converts a value that is not an Error to a string", () => {
	assert.equal(errorMessage("plain"), "plain");
	assert.equal(errorMessage(42), "42");
	assert.equal(errorMessage(null), "null");
	assert.equal(errorMessage(undefined), "undefined");
	assert.equal(errorMessage({ message: "not an Error" }), "[object Object]");
});

test("errorCode returns the errno code of a failed file read", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "errors-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	try {
		fs.readFileSync(path.join(dir, "missing"));
		assert.fail("the read of a missing file must throw");
	} catch (error) {
		assert.equal(errorCode(error), "ENOENT");
	}
});

test("errorCode returns undefined when the thrown value has no code", () => {
	assert.equal(errorCode(new Error("no code")), undefined);
	assert.equal(errorCode("text"), undefined);
	assert.equal(errorCode(null), undefined);
	assert.equal(errorCode(undefined), undefined);
});
