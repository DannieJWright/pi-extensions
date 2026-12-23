import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import extension from "./index.ts";

// The example config names tools by string, so a renamed or removed tool would leave a stale entry and a new
// tool would run unclassified. This guard reads the example config directly and needs no permission state, so it
// always runs. It checks both directions: every orchestrate tool the config names is registered, and every
// orchestrate tool the extension registers is named in the config.
const exampleConfig = resolve(dirname(fileURLToPath(import.meta.url)), "../../configs/permissions.example.src.jsonc");

test("orchestrate tool names in the example config match the tools agent-orchestration registers", async () => {
	const text = await readFile(exampleConfig, "utf8");
	const named = [...new Set(text.match(/orchestrate_[a-z_]+/g) ?? [])].sort();
	assert.ok(named.length > 0, `no orchestrate tool names found in ${exampleConfig}`);

	const registered: string[] = [];
	extension({ registerTool: (tool: { name: string }) => { registered.push(tool.name); } } as unknown as Parameters<typeof extension>[0]);
	assert.deepEqual(named, registered.sort(), `orchestrate tool names in ${exampleConfig} differ from what agent-orchestration registers`);
});
