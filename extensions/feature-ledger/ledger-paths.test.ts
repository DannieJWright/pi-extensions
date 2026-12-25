// Ledger paths: path and workspace resolution, plan references and the filesystem checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { badValueProblem, parseLedger, problemTarget } from "./model.ts";
import { ensureParent, isInside, missingInputWarning, missingPlanProblem, missingWorkspaceProblem, outsideRepoProblem, planReference, prefixFromRoot, resolveLedgerPath, resolveWorkspace } from "./paths.ts";
import { createFakeApi, createFakeContext, invoke, exec, setupRepo } from "./test-harness.ts";
import { FIXTURE, GOAL_WITH_PLAN, itemLedger } from "./test-fixtures.ts";
import featureLedger from "./index.ts";

// Never let an inherited ledger path redirect fixture tests into a real ledger.
delete process.env.PI_LEDGER_PATH;

test("the default target is plan/ledger.yaml in the session root", async () => {
	const dir = await mkdtemp(join(tmpdir(), "feature-ledger-"));
	try {
		await exec("git", ["-c", "init.defaultBranch=feature-x", "init", "-q"], dir);
		// The ledger file must exist for the check to read it. Nothing here depends on the branch name.
		await ensureParent(join(dir, "plan", "ledger.yaml"));
		await writeFile(join(dir, "plan", "ledger.yaml"), "ledger:\n  branch: feature-x\n  features: []\n");
		const api = createFakeApi();
		featureLedger(api);
		const result = JSON.parse((await invoke(api.tools.ledger_check, {}, createFakeContext(dir))).content[0].text);
		assert.equal(result.path, join(dir, "plan", "ledger.yaml"));
		assert.ok(result.ok);
		// A path outside a git repository is checked as a file: no location line, no git-backed check.
		const outside = JSON.parse((await invoke(api.tools.ledger_check, { path: join(dir, "plan", "ledger.yaml") }, createFakeContext(dir))).content[0].text);
		assert.deepEqual(outside.problems, []);
	} finally { await rm(dir, { recursive: true }); }
});

test("a detached HEAD does not change the resolved path", async () => {
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const checkout = await exec("git", ["checkout", "--detach", "-q"], dir);
		assert.equal(checkout.code, 0, checkout.stderr);
		// The check reads files.in entries, so the fixture's entry must exist.
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "x\n");
		// Nothing builds a path from a branch anymore, so the default target is the same file.
		const api = createFakeApi();
		featureLedger(api);
		const result = JSON.parse((await invoke(api.tools.ledger_check, {}, createFakeContext(dir))).content[0].text);
		assert.equal(result.path, path);
		assert.ok(result.ok);
	} finally { await cleanup(); }
});

test("resolveLedgerPath takes the first non-empty source in precedence order", () => {
	const all = { explicit: "plan/a.yaml", env: "plan/b.yaml", pointer: "plan/c.yaml", default: "plan/ledger.yaml" };
	assert.equal(resolveLedgerPath("/repo", all), "/repo/plan/a.yaml");
	assert.equal(resolveLedgerPath("/repo", { ...all, explicit: "" }), "/repo/plan/b.yaml");
	assert.equal(resolveLedgerPath("/repo", { ...all, explicit: undefined, env: "" }), "/repo/plan/c.yaml");
	assert.equal(resolveLedgerPath("/repo", { ...all, explicit: undefined, env: undefined, pointer: "" }), "/repo/plan/ledger.yaml");
	// Relative values resolve against the session root; absolute values are used as given.
	assert.equal(resolveLedgerPath("/repo/work", { explicit: "draft/ledger.yaml", default: "plan/ledger.yaml" }), "/repo/work/draft/ledger.yaml");
	assert.equal(resolveLedgerPath("/repo/work", { explicit: "/tmp/draft.yaml", default: "plan/ledger.yaml" }), "/tmp/draft.yaml");
	// The default is required. With every source empty there is no file to read, so the call throws
	// instead of handing back the session root, which is a directory.
	assert.throws(() => resolveLedgerPath("/repo/work", { default: "" }), /every source is empty/);
	// No extension check anywhere: .yml and .yaml both resolve.
	assert.equal(resolveLedgerPath("/repo", { explicit: "plan/iter.yml", default: "plan/ledger.yaml" }), "/repo/plan/iter.yml");
	assert.equal(resolveLedgerPath("/repo", { default: "plan/ledger.yml" }), "/repo/plan/ledger.yml");
});

test("resolveWorkspace takes the item value, then the ledger default, then the session root", () => {
	const parsed = parseLedger([
		"ledger:",
		"  branch: feature-x",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      goal: Do the thing.",
		"      short_goal: Do the thing.",
		"      workspace: sub-repo-1",
		"      acceptance_criteria: [],",
		"      constraints: [],",
		"      files: { in: [], out: [] }",
		"      tests: [],",
		"      limitations: [],",
		"      summary: ''",
		"      commits: {}",
		].join("\n"));
	assert.deepEqual(parsed.problems, []);
	const item = parsed.ledger!.features[0];
	assert.equal(item.workspace, "sub-repo-1");
	assert.equal(resolveWorkspace("/repo", item, "."), "/repo/sub-repo-1");
	// The item wins over the ledger-level workspace.
	assert.equal(resolveWorkspace("/repo", item, "sub-repo-2"), "/repo/sub-repo-1");
	// An item without the field falls back to the ledger default, then to the session root.
	const plain = parseLedger(FIXTURE.replace("{BRANCH}", "feature-x")).ledger!.features[0];
	assert.equal(plain.workspace, undefined);
	assert.equal(resolveWorkspace("/repo", plain, ""), "/repo");
	assert.equal(resolveWorkspace("/repo", plain, "sub-repo-2"), "/repo/sub-repo-2");
	// An absolute workspace is used as given.
	assert.equal(resolveWorkspace("/repo", { ...plain, workspace: "/work/other" }, "."), "/work/other");
});

test("the tool resolves the path from the argument, then the environment, then the pointer, then the default", async () => {
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	const api = createFakeApi();
	featureLedger(api);
	const ctx = createFakeContext(dir);
	const call = async (params: Record<string, unknown>) => JSON.parse((await invoke(api.tools.ledger_check, params, ctx)).content[0].text);
	try {
		// The check reads files.in entries, so the fixture's entry must exist.
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "x\n");
		const base = await call({});
		assert.equal(base.path, path);
		assert.ok(base.ok);

		await writeFile(join(dir, "plan", "from-env.yaml"), await readFile(path, "utf8"));
		process.env.PI_LEDGER_PATH = join(dir, "plan", "from-env.yaml");
		try {
			assert.equal((await call({})).path, join(dir, "plan", "from-env.yaml"));
			// An explicit argument beats the environment.
			assert.equal((await call({ path: "plan/from-env.yaml" })).path, join(dir, "plan", "from-env.yaml"));
		} finally { delete process.env.PI_LEDGER_PATH; }

		// The pointer file is read at call time, so writing it changes the next call.
		await writeFile(join(dir, "plan", "from-pointer.yml"), await readFile(path, "utf8"));
		await writeFile(join(dir, "plan", "ledger.path"), "plan/from-pointer.yml\n");
		assert.equal((await call({})).path, join(dir, "plan", "from-pointer.yml"));
		assert.ok((await call({})).ok);
		// A missing or unreadable pointer contributes nothing: replace the pointer file with a
		// directory, so the read fails and the default applies.
		await rm(join(dir, "plan", "ledger.path"));
		await mkdir(join(dir, "plan", "ledger.path"));
		assert.equal((await call({})).path, path);
	} finally {
		delete process.env.PI_LEDGER_PATH;
		await cleanup();
	}
});

test("every tool takes an optional path and uses it when given", async () => {
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	const api = createFakeApi();
	featureLedger(api);
	const names = ["ledger_check", "ledger_get_feature", "ledger_orchestrate", "ledger_release_claim", "ledger_work", "ledger_review"];
	try {
		for (const name of names) {
			const schema = api.tools[name].parameters as { properties?: Record<string, unknown>; required?: string[]; anyOf?: { properties: Record<string, unknown>; required: string[] }[] };
			for (const variant of schema.anyOf ?? [schema]) {
				assert.ok(variant.properties!.path, `${name}: no path parameter`);
				assert.ok(!variant.required!.includes("path"), `${name}: path is required`);
			}
			assert.match(api.tools[name].description, /PI_LEDGER_PATH, then (?:the first line of )?plan\/ledger\.path in the session root, then plan\/ledger\.yaml/, `${name}: the description does not state the resolution order`);
		}

		// A free-form path under plan/ with any extension: no path problem, no iteration naming.
		const other = join(dir, "plan", "scratch", "draft.yml");
		await ensureParent(other);
		await writeFile(other, FIXTURE.replace("{BRANCH}", "feature-x"));
		// The check reads files.in entries, so the fixture's entry must exist.
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "x\n");
		const ctx = createFakeContext(dir);
		const call = async (name: string, params: Record<string, unknown>) => (await invoke(api.tools[name], params, ctx)).content[0].text;

		const checked = JSON.parse(await call("ledger_check", { path: other }));
		assert.equal(checked.path, other);
		assert.ok(checked.ok);
		assert.equal(JSON.parse(await call("ledger_get_feature", { id: "alpha", path: other })).item.id, "alpha");
		assert.equal(JSON.parse(await call("ledger_orchestrate", { action: "list", path: other })).items[0].id, "alpha");
		assert.equal(JSON.parse(await call("ledger_orchestrate", { action: "next", path: other })).next.id, "alpha");

		await call("ledger_work", { action: "start", id: "alpha", path: other });
		assert.match(await readFile(other, "utf8"), /status: in-progress/);
		// The default file is untouched: only the file named by the argument changed.
		assert.match(await readFile(path, "utf8"), /status: todo/);

		// A submit through the argument writes the item in that file.
		await writeFile(join(dir, "tracked.txt"), "x\n");
		const verified = await invoke(api.tools.ledger_work, { action: "verify", id: "alpha", path: other }, ctx);
		assert.ok(!verified.isError, verified.content[0].text);
		const submitted = await invoke(api.tools.ledger_work, { action: "submit", id: "alpha", commit_message: "test: submit through a path argument", summary: "Recorded the path argument.", path: other }, ctx);
		assert.ok(!submitted.isError, submitted.content[0].text);
		assert.match(submitted.content[0].text, /is done \(commit [0-9a-f]{40}\)/);
		assert.match(await readFile(other, "utf8"), /status: done/);
		assert.match(await readFile(path, "utf8"), /status: todo/);
	} finally { await cleanup(); }
});

test("planReference reads the plan path out of a goal", () => {
	assert.equal(planReference("Option 4.a of plan/chat-ui/agent-improvement-ideas-1.md. Live search."), "plan/chat-ui/agent-improvement-ideas-1.md");
	assert.equal(planReference("Do the thing."), null);
});

test("the check lines share one wording", () => {
	assert.equal(missingPlanProblem(problemTarget(0, "alpha", "goal"), "plan/x.md"),
		"features[0] (alpha): goal names a plan file that does not exist (plan/x.md)");
	assert.equal(missingWorkspaceProblem(problemTarget(0, "alpha", "workspace"), "/session/sub-repo-1"),
		"features[0] (alpha): workspace does not exist (/session/sub-repo-1)");
	assert.equal(outsideRepoProblem(problemTarget(0, "alpha", "workspace"), "/session/sub-repo-1"),
		"features[0] (alpha): workspace is not inside a git repository (/session/sub-repo-1)");
	assert.equal(missingInputWarning(problemTarget(0, "alpha", "files.in"), "/session/sub-repo-1/notes.md"),
		"features[0] (alpha): files.in names a path that does not exist yet (/session/sub-repo-1/notes.md)");
	assert.equal(badValueProblem(problemTarget(0, "alpha", "workspace"), ["sub-repo-1"]),
		"features[0] (alpha): workspace must be a non-empty string, got [\"sub-repo-1\"]");
});

test("ledger_check reports a goal that names a plan file that does not exist", async () => {
	const { dir, path, cleanup } = await setupRepo(GOAL_WITH_PLAN);
	try {
		// The check reads files.in entries, so the fixture's entry must exist.
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "x\n");
		const api = createFakeApi();
		featureLedger(api);
		const result = await invoke(api.tools.ledger_check, {}, createFakeContext(dir));
		assert.ok(result.isError);
		assert.deepEqual(JSON.parse(result.content[0].text).problems, [
			"features[0] (alpha): goal names a plan file that does not exist (plan/2026-11-18_missing-plan.md)",
		]);
	} finally { await cleanup(); }
});

test("ledger_check reports a workspace that does not exist, and one that is not inside a git repository", async () => {
	// A session root that is not a repository, so the only repository is the item's own.
	const root = await mkdtemp(join(tmpdir(), "feature-ledger-ws-"));
	const api = createFakeApi();
	featureLedger(api);
	const ctx = createFakeContext(root);
	const call = async () => JSON.parse((await invoke(api.tools.ledger_check, {}, ctx)).content[0].text);
	const ws = join(root, "sub-repo-1");
	try {
		await ensureParent(join(root, "plan", "ledger.yaml"));
		await writeFile(join(root, "plan", "ledger.yaml"), itemLedger(["      workspace: sub-repo-1"]));
		assert.deepEqual((await call()).problems, [`features[0] (alpha): workspace does not exist (${ws})`]);
		await mkdir(ws);
		assert.deepEqual((await call()).problems, [`features[0] (alpha): workspace is not inside a git repository (${ws})`]);
		// Inside a repository the check is quiet.
		await exec("git", ["init", "-q"], ws);
		assert.deepEqual((await call()).problems, []);
	} finally { await rm(root, { recursive: true }); }
});

test("ledger_check reports a files.in entry that does not exist as a warning, not a problem", async () => {
	const text = itemLedger([
		"      files:",
		"        in:",
		"          - sub-repo-1/notes.md",
		"        out: []",
		]).replace("      files: { in: [], out: [] }", "");
	const { dir, path, cleanup } = await setupRepo(text);
	const api = createFakeApi();
	featureLedger(api);
	const ctx = createFakeContext(dir);
	const call = async () => {
		const result = await invoke(api.tools.ledger_check, {}, ctx);
		return { ...JSON.parse(result.content[0].text), isError: result.isError };
	};
	const line = (target: string) => `features[0] (alpha): files.in names a path that does not exist yet (${target})`;
	try {
		// A draft ledger may name a file an earlier step will create, so this is reported as a
		// warning: the check still passes, and isError is not set.
		const missing = await call();
		assert.deepEqual(missing.warnings, [line(join(dir, "sub-repo-1/notes.md"))]);
		assert.deepEqual(missing.problems, []);
		assert.ok(missing.ok);
		assert.ok(!missing.isError);
		// A problem still fails the check with a warning present, so the two lists stay separate.
		await writeFile(path, text.replace("      short_goal: Do the thing.", "      short_goal: \"\""));
		const mixed = await call();
		assert.deepEqual(mixed.problems, ["features[0] (alpha): missing short_goal"]);
		assert.deepEqual(mixed.warnings, [line(join(dir, "sub-repo-1/notes.md"))]);
		assert.ok(!mixed.ok);
		assert.ok(mixed.isError);
		// Once the file exists the warning is gone.
		await writeFile(path, text);
		await ensureParent(join(dir, "sub-repo-1/notes.md"));
		await writeFile(join(dir, "sub-repo-1/notes.md"), "note\n");
		const clean = await call();
		assert.deepEqual(clean.problems, []);
		assert.deepEqual(clean.warnings, []);
		assert.ok(clean.ok);
		// An absolute entry resolves as given, not under the session root.
		const elsewhere = await mkdtemp(join(tmpdir(), "feature-ledger-abs-"));
		try {
			await writeFile(join(elsewhere, "notes.md"), "note\n");
			const absolute = itemLedger(["      files:", "        in:", `          - ${join(elsewhere, "notes.md")}`, "        out: []"]).replace("      files: { in: [], out: [] }", "");
			await writeFile(path, absolute);
			const abs = await call();
			assert.deepEqual(abs.problems, []);
			assert.deepEqual(abs.warnings, []);
		} finally { await rm(elsewhere, { recursive: true }); }
	} finally { await cleanup(); }
});

test("a plan reference resolves against the session root, not the repository root", async () => {
	const text = itemLedger(["      goal: Option 1 of plan/named-plan.md. Do the thing."]).replace("      goal: Do the thing.", "");
	const { dir, path, cleanup } = await setupRepo(text);
	try {
		// The session root is a directory inside the repository, so the two roots differ.
		const session = join(dir, "sub");
		await ensureParent(join(session, "plan", "named-plan.md"));
		await writeFile(join(session, "plan", "named-plan.md"), "plan\n");
		const api = createFakeApi();
		featureLedger(api);
		// The same file, read from two roots: the plan reference follows the session root.
		const call = async (cwd: string) => JSON.parse((await invoke(api.tools.ledger_check, { path }, createFakeContext(cwd))).content[0].text);
		assert.deepEqual((await call(session)).problems, []);
		// The same file is not found from the repository root, so a session root without it is reported.
		assert.deepEqual((await call(dir)).problems, ["features[0] (alpha): goal names a plan file that does not exist (plan/named-plan.md)"]);
	} finally { await cleanup(); }
});

test("isInside tells the item's own repository from the rest of the session", () => {
	const root = "/session/sub-repo-1";
	assert.ok(isInside(join(root, "notes.md"), root));
	assert.ok(isInside(root, root));
	// A path above the repository is outside it, so the change is reported, not committed.
	assert.ok(!isInside("/session/outside.txt", root));
	assert.ok(!isInside("/session/../outside.txt", root));
	// A name that only starts with two dots is inside.
	assert.ok(isInside(join(root, "..notes"), root));
	// An absolute path on another tree is not inside.
	assert.ok(!isInside("/other/sub-repo-1/x", root));
});

test("prefixFromRoot converts a repository-root path to the workspace before prefixing it", () => {
	// git prints paths relative to the repository root even from a subdirectory, so the conversion comes
	// first. A workspace that is a subdirectory of the session root must not be prefixed twice.
	assert.deepEqual(prefixFromRoot("/session", "/session/sub", "/session", ["sub/notes.md", "root.txt"]), ["sub/notes.md", "root.txt"]);
	// A workspace that is the session root needs no prefix, but the path is still converted when the
	// repository root is above it.
	assert.deepEqual(prefixFromRoot("/session/sub", "/session/sub", "/session", ["root.txt", "sub/notes.md"]), ["../root.txt", "notes.md"]);
	// A workspace above the session root cannot be expressed as a path from it, so entries are absolute.
	assert.deepEqual(prefixFromRoot("/session", "/work/other", "/work/other", ["file.ts"]), ["/work/other/file.ts"]);
});
