import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { isMainModule } from "./main-module.ts";

test("isMainModule is true only when argv[1] is the module's own file", () => {
	const url = pathToFileURL("/tmp/example/check.ts").href;
	assert.equal(isMainModule(url, "/tmp/example/check.ts"), true);
	assert.equal(isMainModule(url, "/tmp/other/check.ts"), false);
	assert.equal(isMainModule(url, undefined), false);
});

test("isMainModule handles paths that need URL escaping", () => {
	const url = pathToFileURL("/tmp/with space/check.ts").href;
	assert.equal(isMainModule(url, "/tmp/with space/check.ts"), true);
});
