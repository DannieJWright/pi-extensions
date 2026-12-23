// Integration-style contract tests for config discovery: every fixture lives in a temporary directory, HOME points at
// that temporary home, and both Pi path variables are cleared before each case. No fixture reads a real ~/.pi or ~/.agents.

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENV_PATH_NAME, loadConfigFiles, type LoadContext } from "./load.ts";

const BASENAME = "agent-orchestration.yaml";

/** The injected context is the only source of cwd, home, and env. HOME is set to the fixture home, never the real one. */
function isolatedEnv(home: string): Record<string, string | undefined> {
	const env = { ...process.env };
	delete env[ENV_PATH_NAME];
	delete env.PI_LEDGER_PATH;
	env.HOME = home;
	return env;
}

async function fixture(name: string): Promise<{ dir: string; context: LoadContext }> {
	const dir = await mkdtemp(join(tmpdir(), `agent-orchestration-load-${name}-`));
	const cwd = join(dir, "workspace");
	const home = join(dir, "home");
	for (const root of [join(cwd, ".agents"), join(home, ".pi", "agent"), join(home, ".agents", "configs")]) {
		await mkdir(root, { recursive: true });
	}
	return { dir, context: { cwd, home, env: isolatedEnv(home) } };
}

const rootDirs = (context: LoadContext) => [
	join(context.cwd, ".agents"),
	join(context.home, ".pi", "agent"),
	join(context.home, ".agents", "configs"),
];

test("reports every present root in priority order with parsed values", async () => {
	const f = await fixture("priority-order-");
	try {
		const roots = rootDirs(f.context);
		for (const [index, dir] of roots.entries()) {
			await writeFile(join(dir, BASENAME), `marker: ${index}\n`);
		}
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, true);
		assert.deepEqual(result.problems, []);
		assert.deepEqual(result.warnings, []);
		assert.deepEqual(result.sources.map((entry) => entry.root), ["workspace", "pi", "agent"]);
		assert.deepEqual(result.sources.map((entry) => entry.path), roots.map((dir) => join(dir, BASENAME)));
		for (const [index, entry] of result.sources.entries()) {
			assert.deepEqual(Object.keys(entry).sort(), ["path", "read", "reason", "root", "status"], `${entry.root} entry shape`);
			assert.equal(entry.read, true, `${entry.root} was read`);
			assert.equal(entry.status, "read", `${entry.root} status`);
			assert.equal(entry.reason, "", `${entry.root} has nothing to explain`);
		}
		assert.deepEqual(result.documents.map((document) => document.values.marker), [0, 1, 2]);
		assert.deepEqual(result.documents.map((document) => document.source), result.sources);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("an absent root file is recorded as not read with a reason, not a problem", async () => {
	const f = await fixture("absent-root-");
	try {
		const roots = rootDirs(f.context);
		await writeFile(join(roots[0], BASENAME), "marker: workspace\n");
		await writeFile(join(roots[2], BASENAME), "marker: agent\n");
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, true, "nothing present failed");
		assert.deepEqual(result.problems, []);
		assert.deepEqual(result.sources.map((entry) => [entry.root, entry.read, entry.reason]), [
			["workspace", true, ""],
			["pi", false, "file not present"],
			["agent", true, ""],
		]);
		assert.equal(result.sources[1].path, join(roots[1], BASENAME), "the reported path names the .yaml spelling");
		assert.deepEqual(result.documents.map((document) => document.source.root), ["workspace", "agent"]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test(".yml is accepted at every root", async () => {
	const f = await fixture("yml-only-");
	try {
		const roots = rootDirs(f.context);
		for (const [index, dir] of roots.entries()) {
			await writeFile(join(dir, "agent-orchestration.yml"), `marker: ${index}\n`);
		}
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, true);
		assert.deepEqual(result.warnings, [], "no file was ignored when only one spelling is present");
		assert.deepEqual(result.sources.map((entry) => entry.path), roots.map((dir) => join(dir, "agent-orchestration.yml")));
		assert.deepEqual(result.documents.map((document) => document.values.marker), [0, 1, 2]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("when both spellings exist at one root, .yaml wins and the warning names the ignored file", async () => {
	const f = await fixture("both-spellings-");
	try {
		const roots = rootDirs(f.context);
		await writeFile(join(roots[0], BASENAME), "marker: workspace-yaml\n");
		await writeFile(join(roots[0], "agent-orchestration.yml"), "marker: workspace-yml\n");
		await writeFile(join(roots[1], "agent-orchestration.yml"), "marker: pi-yml\n");
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, true, "choosing between two present files is a warning, not a problem");
		assert.deepEqual(result.warnings, [`workspace root used ${join(roots[0], BASENAME)}, ignored ${join(roots[0], "agent-orchestration.yml")}`]);
		assert.equal(result.sources[0].path, join(roots[0], BASENAME));
		assert.equal(result.sources[1].path, join(roots[1], "agent-orchestration.yml"));
		assert.deepEqual(result.documents.map((document) => document.values.marker), ["workspace-yaml", "pi-yml"]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("PI_AGENT_ORCHESTRATION_PATH names the whole config and no root is read", async () => {
	const f = await fixture("env-path-");
	try {
		const roots = rootDirs(f.context);
		for (const dir of roots) await writeFile(join(dir, BASENAME), "marker: root\n");
		const named = join(f.dir, "named-config.yaml");
		await writeFile(named, "marker: named\n");
		const result = loadConfigFiles({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: named } });
		assert.equal(result.ok, true);
		assert.deepEqual(result.sources.map((entry) => entry.root), [ENV_PATH_NAME], "the single entry names the env var");
		assert.equal(result.sources[0].read, true);
		assert.deepEqual(result.documents.map((document) => document.source.path), [named]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a relative PI_AGENT_ORCHESTRATION_PATH resolves from the injected cwd", async () => {
	const f = await fixture("env-relative-");
	try {
		await mkdir(join(f.context.cwd, "configs"), { recursive: true });
		const named = join(f.context.cwd, "configs", "chosen.yaml");
		await writeFile(named, "marker: named\n");
		const result = loadConfigFiles({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: "configs/chosen.yaml" } });
		assert.equal(result.ok, true);
		assert.equal(result.sources[0].path, named, "resolved against the injected cwd, not the process working directory");
		assert.deepEqual(result.documents.map((document) => document.values.marker), ["named"]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("an empty PI_AGENT_ORCHESTRATION_PATH is treated as unset", async () => {
	const f = await fixture("env-empty-");
	try {
		await writeFile(join(rootDirs(f.context)[0], BASENAME), "marker: workspace\n");
		const result = loadConfigFiles({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: "" } });
		assert.equal(result.ok, true);
		assert.deepEqual(result.sources.map((entry) => entry.root), ["workspace", "pi", "agent"]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a missing or unreadable file named by PI_AGENT_ORCHESTRATION_PATH is a problem", async () => {
	const f = await fixture("env-missing-");
	try {
		const roots = rootDirs(f.context);
		for (const dir of roots) await writeFile(join(dir, BASENAME), "marker: root\n");

		const missing = join(f.dir, "absent.yaml");
		const absent = loadConfigFiles({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: missing } });
		assert.equal(absent.ok, false);
		assert.equal(absent.problems.length, 1);
		assert.match(absent.problems[0], new RegExp(`^${missing}: could not be read: ENOENT`));
		assert.deepEqual(absent.sources.map((entry) => [entry.root, entry.read]), [[ENV_PATH_NAME, false]]);

		// A directory cannot be read as a config file; that is reported for the named file only.
		const blocked = join(f.dir, "blocked.yaml");
		await mkdir(blocked);
		const unreadable = loadConfigFiles({ ...f.context, env: { ...f.context.env, [ENV_PATH_NAME]: blocked } });
		assert.equal(unreadable.ok, false);
		assert.match(unreadable.problems[0], new RegExp(`^${blocked}: could not be read:`));
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a parse failure names the file and its line number", async () => {
	const f = await fixture("parse-failure-");
	try {
		const roots = rootDirs(f.context);
		await writeFile(join(roots[0], BASENAME), "marker: readable\n");
		const duplicate = join(roots[1], BASENAME);
		await writeFile(duplicate, `scoring:\n  threshold: 0.4\n  threshold: 0.5\n`);
		const flow = join(roots[2], BASENAME);
		await writeFile(flow, "tags: ['unterminated, next]\n");
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, false);
		assert.equal(result.problems.length, 2);
		assert.deepEqual(result.problems[0], `${duplicate}: duplicate key threshold on line 3`);
		// The second failure is reported with its position too, whatever the parser calls it.
		assert.match(result.problems[1], new RegExp(`^${flow}: .*line 1`));
		assert.deepEqual(result.sources.map((entry) => [entry.root, entry.read]), [["workspace", true], ["pi", false], ["agent", false]]);
		assert.equal(result.sources[0].reason, "", "the root that parsed has nothing to explain");
		assert.match(result.sources[1].reason, /^could not be parsed: duplicate key threshold on line 3$/);
		assert.deepEqual(result.documents.map((document) => document.source.root), ["workspace"]);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a duplicate key inside a flow collection is refused with the file and line", async () => {
	const f = await fixture("flow-duplicate-key-");
	try {
		const roots = rootDirs(f.context);
		const path = join(roots[1], BASENAME);
		// The atomic inline model object form the config docs recommend, read through the loader.
		await writeFile(path, "model: { provider: strata, id: x, id: y }\n");
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, false);
		assert.deepEqual(result.problems, [`${path}: duplicate key id on line 1`]);
		assert.equal(result.sources[1].read, false, "the last value did not win silently");
		assert.match(result.sources[1].reason, /^could not be parsed: duplicate key id on line 1$/);
		assert.deepEqual(result.documents, []);
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("the loader reads nothing outside the injected roots", async () => {
	const f = await fixture("outside-injected-roots-");
	const decoyHome = await mkdtemp(join(tmpdir(), "agent-orchestration-load-decoy-home-"));
	try {
		await mkdir(join(decoyHome, ".pi", "agent"), { recursive: true });
		await writeFile(join(decoyHome, ".pi", "agent", BASENAME), "marker: decoy\n");
		// The injected home is a different temporary directory from the one HOME points at.
		const context = { ...f.context, env: { ...f.context.env, HOME: decoyHome } };
		for (const dir of rootDirs(context)) await writeFile(join(dir, BASENAME), "marker: injected\n");
		const result = loadConfigFiles(context);
		assert.deepEqual(result.sources.map((entry) => entry.path), rootDirs(context).map((dir) => join(dir, BASENAME)));
		assert.deepEqual(result.documents.map((document) => document.values.marker), ["injected", "injected", "injected"]);
		for (const path of [...result.sources.map((entry) => entry.path)]) {
			assert.ok(rootDirs(context).some((dir) => path.startsWith(dir + "/")), `${path} is inside an injected root`);
		}
	} finally {
		await rm(decoyHome, { recursive: true, force: true });
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("modules other than the entry points take their context from the caller instead of reading the process", async () => {
	const directory = fileURLToPath(new URL(".", import.meta.url));
	const modules = (await readdir(directory)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "index.ts" && name !== "check.ts");
	assert.ok(modules.includes("load.ts") && modules.includes("validate.ts"), "the scan covers the modules that touch paths");
	for (const name of modules) {
		const source = (await readFile(join(directory, name), "utf8"))
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.join("\n");
		assert.doesNotMatch(source, /os\.homedir|process\.env/, `${name}: cwd, home, and env are injected by index.ts and check.ts`);
		assert.doesNotMatch(source, /from "node:os"/, `${name}: no direct home lookup`);
	}
});

test("each source records a status so callers never read the reason text", async () => {
	const f = await fixture("status-");
	try {
		const roots = rootDirs(f.context);
		await writeFile(join(roots[0], BASENAME), "marker: workspace\n");
		await writeFile(join(roots[1], BASENAME), "a: 1\na: 2\n");
		await mkdir(join(roots[2], BASENAME));
		const result = loadConfigFiles(f.context);
		assert.deepEqual(result.sources.map((entry) => [entry.root, entry.status]), [["workspace", "read"], ["pi", "unparseable"], ["agent", "unreadable"]]);
		const absent = await fixture("status-absent-");
		try {
			assert.deepEqual(loadConfigFiles(absent.context).sources.map((entry) => entry.status), ["absent", "absent", "absent"]);
		} finally {
			await rm(absent.dir, { recursive: true, force: true });
		}
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});

test("a root file that exists but cannot be read adds a warning naming the file", async () => {
	const f = await fixture("unreadable-root-");
	try {
		const roots = rootDirs(f.context);
		await writeFile(join(roots[0], BASENAME), "marker: workspace\n");
		// A directory in place of the file exists but cannot be read as one.
		await mkdir(join(roots[1], BASENAME));
		const result = loadConfigFiles(f.context);
		assert.equal(result.ok, true, "an unreadable root stays out of the problems");
		assert.deepEqual(result.problems, []);
		assert.deepEqual(result.warnings, [`pi root file ${join(roots[1], BASENAME)} could not be read, so its settings are not part of this result`]);

		const absent = await fixture("unreadable-root-absent-");
		try {
			assert.deepEqual(loadConfigFiles(absent.context).warnings, [], "an absent root is not a warning");
		} finally {
			await rm(absent.dir, { recursive: true, force: true });
		}
	} finally {
		await rm(f.dir, { recursive: true, force: true });
	}
});
