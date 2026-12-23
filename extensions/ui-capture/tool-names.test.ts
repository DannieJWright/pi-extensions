import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import extension from "./index.ts";

// The example config names tools by string, so a renamed or removed tool would leave a stale entry and a new
// tool would run unclassified. This guard reads the example config directly and needs no permission state, so it
// always runs. It checks both directions: every capture tool the config names is registered, and every capture
// tool the extension registers is named in the config.
const exampleConfig = resolve(dirname(fileURLToPath(import.meta.url)), "../../configs/permissions.example.src.jsonc");

async function registeredCaptureTools(): Promise<string[]> {
	const home = await mkdtemp(join(tmpdir(), "capture-tool-names-"));
	const previousHome = process.env.HOME;
	process.env.HOME = home;
	try {
		const hooks: Record<string, Function> = {};
		const tools: Record<string, unknown> = {};
		extension({ on: (name: string, fn: Function) => { hooks[name] = fn; }, registerTool: (tool: { name: string }) => { tools[tool.name] = tool; } } as unknown as Parameters<typeof extension>[0]);
		await hooks.session_start({}, {});
		await hooks.session_shutdown({}, { ui: { notify: assert.fail } });
		return Object.keys(tools).sort();
	} finally {
		if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
		await rm(home, { recursive: true, force: true });
	}
}

test("capture tool names in the example config match the tools ui-capture registers", async () => {
	const text = await readFile(exampleConfig, "utf8");
	const named = [...new Set(text.match(/capture_[a-z_]+/g) ?? [])].sort();
	assert.ok(named.length > 0, `no capture tool names found in ${exampleConfig}`);
	assert.deepEqual(named, await registeredCaptureTools(), `capture tool names in ${exampleConfig} differ from what ui-capture registers`);
});
