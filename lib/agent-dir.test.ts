import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { agentDirectory } from "./agent-dir.ts";

// Pure module: no file access. The injected home is a placeholder path that is never read.

test("agentDirectory joins .pi and agent under the given home", () => {
	const home = path.join(os.tmpdir(), "agent-dir-home");
	assert.equal(agentDirectory(home), path.join(home, ".pi", "agent"));
});

test("agentDirectory defaults to the current user's home directory", () => {
	assert.equal(agentDirectory(), path.join(os.homedir(), ".pi", "agent"));
});
