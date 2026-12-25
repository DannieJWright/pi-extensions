// Ledger model: parsing, serializing, checking, findings and item fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "@earendil-works/pi-schema";
import { checkLedger, checkParsed, parseLedger, serializeLedger, effectiveReviewConfig, type Finding } from "./model.ts";
import { ensureParent } from "./paths.ts";
import { nextFindingId, orchestrateList, orchestrateNext } from "./lifecycle.ts";
import { createFakeApi, createFakeContext, invoke, setupRepo } from "./test-harness.ts";
import { FIXTURE, GOAL_WITH_PLAN, itemLedger } from "./test-fixtures.ts";
import featureLedger from "./index.ts";

// Never let an inherited ledger path redirect fixture tests into a real ledger.
delete process.env.PI_LEDGER_PATH;

test("the reference example parses with folded blocks and arrays", async () => {
	const path = fileURLToPath(new URL("../../skills/feature-ledger/references/ledger.yaml", import.meta.url));
	const { ledger, problems } = parseLedger(await readFile(path, "utf8"));
	assert.deepEqual(problems, []);
	assert.equal(ledger!.branch, "chat-ui");
	assert.deepEqual(ledger!.validation_scripts, ["just test all"]);
	assert.equal(ledger!.features.length, 2);
	const item = ledger!.features[0];
	assert.equal(item.id, "search-result-labels");
	assert.equal(item.status, "done");
	assert.match(item.goal, /Option 4\.a of plan\/chat-ui\/agent-improvement-ideas-1\.md/);
	assert.equal(item.short_goal, "Live search with readable result rows.");
	assert.equal(item.acceptance_criteria.length, 3);
	assert.deepEqual(item.files.out, [
		"packages/web/src/features/agent/components/transcript/TranscriptSearch.tsx",
		"packages/web/src/features/agent/lib/format.ts",
	]);
	assert.equal(item.commits.start, "6be88a3");
	assert.match(item.summary, /Pair check passed/);
	// The item omits validation_scripts, so the base list applies.
	assert.equal(item.validation_scripts, undefined);
});

test("ledger flow lists retain apostrophes in plain scalars and strip comments", () => {
	const text = `ledger:
  features:
    - id: selection
      status: todo
      short_goal: Keep the user's selection # explanatory comment
      acceptance_criteria: [Preserve the user's selection, Keep "quoted" text, 'it''s safe']
      constraints: [Don't change state, "quoted, value"]
`;
	const { ledger, problems } = parseLedger(text);
	assert.deepEqual(problems, []);
	const item = ledger!.features[0];
	assert.equal(item.short_goal, "Keep the user's selection");
	assert.deepEqual(item.acceptance_criteria, ["Preserve the user's selection", 'Keep "quoted" text', "it's safe"]);
	assert.deepEqual(item.constraints, ["Don't change state", "quoted, value"]);
	assert.deepEqual(parseLedger(serializeLedger(ledger!)).ledger, ledger);
});

test("serialize then parse round-trips", async () => {
	const path = fileURLToPath(new URL("../../skills/feature-ledger/references/ledger.yaml", import.meta.url));
	const first = parseLedger(await readFile(path, "utf8")).ledger!;
	const again = parseLedger(serializeLedger(first)).ledger!;
	assert.deepEqual(again, first);
});

test("review configuration defaults off and resolves feature, ledger, default, and unlimited limits", () => {
	const ledger = parseLedger(FIXTURE.replace("{BRANCH}", "feature-x")).ledger!;
	const item = ledger.features[0];
	assert.deepEqual(effectiveReviewConfig(ledger, item), { enabled: false, max_failed_reviews: 5 });
	ledger.max_failed_reviews = 3;
	assert.equal(effectiveReviewConfig(ledger, item).max_failed_reviews, 3);
	item.review = true;
	item.max_failed_reviews = 0;
	assert.deepEqual(effectiveReviewConfig(ledger, item), { enabled: true, max_failed_reviews: 0 });
	item.max_failed_reviews = 2;
	assert.equal(effectiveReviewConfig(ledger, item).max_failed_reviews, 2);
});

test("nested review findings, assignment, and numeric-looking commit hashes round-trip without loss", () => {
	const ledger = parseLedger(FIXTURE.replace("{BRANCH}", "feature-x")).ledger!;
	ledger.max_failed_reviews = 0;
	const item = ledger.features[0];
	item.status = "review";
	item.review = true;
	item.failed_reviews = 2;
	item.assignment = { id: "alpha-2-reviewer", role: "reviewer", agent_id: "agent 'A'" };
	const finding: Finding = { id: "finding-1", status: "open", severity: "nit", details: "Line 1\n\nLine 2: 'quoted' \\\n", rationale: "Keep  spaces and 'apostrophes'.", first_found_iteration: 1, required_checks: ["check: one, two", "true", "123"] };
	item.findings = [finding, { ...finding, id: "finding-2", status: "closed", severity: "major", required_checks: [] }];
	item.commits.submissions = ["1234567", "00ab123"];
	const text = serializeLedger(ledger);
	const parsed = parseLedger(text);
	assert.deepEqual(parsed.problems, [], text);
	assert.deepEqual(parsed.ledger, ledger, "review model must survive serialization exactly");
});

test("checker rejects invalid review configuration, finding fields, assignments, and state invariants", () => {
	for (const field of ["review: 'false'", "max_failed_reviews: -1", "max_failed_reviews: '5'", "max_failed_reviews: null", "failed_reviews: -1"]) {
		assert.notDeepEqual(checkLedger(itemLedger([`      ${field}`])), [], field);
	}
	assert.match(checkLedger(itemLedger([]).replace("  branch: feature-x", "  max_failed_reviews: -1\n  branch: feature-x")).join("\n"), /ledger.max_failed_reviews/);
	const text = itemLedger([
		"      review: true", "      failed_reviews: 1", "      assignment:",
		"        id: alpha-0-reviewer", "        role: reviewer", "        agent_id: ''",
		"      findings:", "        - id: duplicate", "          status: open", "          details: ''", "          rationale: ''",
		"          severity: critical", "          first_found_iteration: 2", "          required_checks: [ok, '']",
		"        - id: duplicate", "          status: closed", "          details: Detail", "          rationale: Reason",
		"          severity: minor", "          first_found_iteration: 0", "          required_checks: []",
	]).replace("status: todo", "status: done");
	const problems = checkLedger(text).join("\n");
	for (const needle of ["assignment.id", "assignment.agent_id", "assignment.role", "findings[0].details", "findings[0].rationale", "findings[0].severity", "findings[0].first_found_iteration", "findings[0].required_checks", "cannot be open", "findings[1].id"]) assert.ok(problems.includes(needle), `${needle}: ${problems}`);
	assert.match(checkLedger(itemLedger(["      review: false"]).replace("status: todo", "status: review")).join("\n"), /review requires review enabled/);
	assert.match(checkLedger(itemLedger(["      assignment: []"])).join("\n"), /assignment.*mapping/);
	assert.match(checkLedger(itemLedger(["      findings: invalid"])).join("\n"), /findings.*list/);
	assert.match(checkLedger(itemLedger([]).replace("      commits: {}", "      commits: {submissions: [123]}")).join("\n"), /commits.submissions/);
});

test("a generated finding id matches finding-<uuid> and skips an id already on the item", () => {
	const form = /^finding-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	assert.match(nextFindingId(new Set()), form);
	// An authored id can happen to look like a generated one, so the generator moves past it. Submit records
	// each id it hands out, so a later finding in the same run cannot repeat an earlier one.
	const drawn = ["00000000-0000-4000-8000-000000000000", "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
	let next = 0;
	const draw = () => drawn[next++];
	const taken = new Set([`finding-${drawn[0]}`]);
	const first = nextFindingId(taken, draw);
	taken.add(first);
	assert.equal(first, `finding-${drawn[1]}`, "the first candidate repeated the authored id");
	assert.equal(nextFindingId(taken, draw), `finding-${drawn[2]}`);
});

test("finding ids are checked for duplicates per item within its own findings list", () => {
	const finding = (indent: string, id: string) => [
		`${indent}- id: ${id}`, `${indent}  status: open`, `${indent}  details: Detail`, `${indent}  rationale: Reason`,
		`${indent}  severity: minor`, `${indent}  first_found_iteration: 0`, `${indent}  required_checks: []`,
	].join("\n");
	// In-progress so an open finding is allowed; only the duplicate is reported.
	const sameItem = itemLedger(["      findings:", finding("        ", "hand-authored-id"), finding("        ", "hand-authored-id")]).replace("status: todo", "status: in-progress");
	assert.deepEqual(checkLedger(sameItem), ["features[0] (alpha): findings[1].id is a duplicate"]);
	// The same id on two different items is not a duplicate: the check is scoped to one findings list.
	const acrossItems = [
		"ledger:",
		"  features:",
		"    - id: alpha",
		"      status: in-progress",
		"      short_goal: First item.",
		"      findings:",
		finding("        ", "shared-id"),
		"    - id: beta",
		"      status: in-progress",
		"      short_goal: Second item.",
		"      findings:",
		finding("        ", "shared-id"),
	].join("\n");
	assert.deepEqual(checkLedger(acrossItems), []);
});

test("a commit value that is not a string is reported as written, not turned into text", () => {
	// A bare integer reads as a number here, so it cannot be a commit value; String() used to make it pass
	// the gate and only fail later inside a git call.
	assert.deepEqual(checkLedger(itemLedger([]).replace("      commits: {}", "      commits:\n        start: 6576964")), [
		"features[0] (alpha): commits.start must be a string, got 6576964",
	]);
	// A flow sequence stays a list and a boolean stays a boolean, each naming its own field.
	assert.deepEqual(checkLedger(itemLedger([]).replace("      commits: {}", "      commits:\n        end: [abc]")), [
		'features[0] (alpha): commits.end must be a string, got ["abc"]',
	]);
	assert.deepEqual(checkLedger(itemLedger([]).replace("      commits: {}", "      commits:\n        start: true")), [
		"features[0] (alpha): commits.start must be a string, got true",
	]);
	// The projection reports what was written and keeps it unchanged, so the two cannot disagree.
	assert.deepEqual(parseLedger(itemLedger([]).replace("      commits: {}", "      commits:\n        end: [abc]")).ledger!.features[0].commits.end, ["abc"]);
	// A hash that only looks numeric is still a string: a value with a leading zero is not read as a number,
	// so such an item has no problems and its values round-trip unchanged.
	const zeros = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: done\n      short_goal: Do the thing.\n      commits:\n        start: 0092502\n        end: 1f2e3d4\n");
	assert.deepEqual(zeros.problems, []);
	assert.equal(zeros.ledger!.features[0].commits.start, "0092502");
	assert.equal(zeros.ledger!.features[0].commits.end, "1f2e3d4");
});

test("a null commit value is dropped, so the round-trip stays value-clean", () => {
	// An empty commit value parses to null. serializeLedger writes nothing for null or undefined, so a
	// value parse kept would never come back: the same item serialised and parsed again must give the
	// same object. The orchestration read reports what parse kept, so a dropped value stays absent.
	const parsed = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: in-progress\n      short_goal: Do the thing.\n      commits:\n        start:\n        end: 6be88a3\n");
	assert.deepEqual(parsed.problems, []);
	assert.equal(parsed.ledger!.features[0].commits.start, undefined);
	// The written file keeps no empty commit key, and reading it back gives the same object.
	assert.ok(!serializeLedger(parsed.ledger!).includes("start:"), serializeLedger(parsed.ledger!));
	assert.deepEqual(parseLedger(serializeLedger(parsed.ledger!)).ledger!, parsed.ledger!);
	assert.deepEqual(orchestrateList(parsed.ledger!).items[0].commits, { end: "6be88a3" });
});

test("a missing short_goal is reported as a problem", () => {
	const { problems } = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: todo\n      goal: Do the thing.\n");
	assert.deepEqual(problems, ["features[0] (alpha): missing short_goal"]);
	const empty = parseLedger("ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: todo\n      short_goal: ''\n");
	assert.deepEqual(empty.problems, ["features[0] (alpha): missing short_goal"]);
});

test("checkLedger reports no problems for a clean ledger", () => {
	const clean = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: second",
		"      status: done",
		"      short_goal: Second item.",
	].join("\n");
	assert.deepEqual(checkLedger(clean), []);
});

test("checkLedger reports no problems for the reference example", async () => {
	const path = fileURLToPath(new URL("../../skills/feature-ledger/references/ledger.yaml", import.meta.url));
	assert.deepEqual(checkLedger(await readFile(path, "utf8")), []);
});

test("checkParsed leaves the parsed result untouched, so a second call reports the same lines", () => {
	const text = [
		"ledger:",
		"  features:",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: first",
		"      status: todo",
		"      short_goal: Second item with the same id.",
	].join("\n");
	const parsed = parseLedger(text);
	const before = [...parsed.problems];
	const first = checkParsed(parsed);
	assert.deepEqual(first, ["features[1] (first): duplicate id"]);
	assert.deepEqual(parsed.problems, before);
	assert.notEqual(first, parsed.problems);
	assert.deepEqual(checkParsed(parsed), first);
});

test("checkLedger reports duplicate ids for the second and later occurrence", () => {
	const two = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: first",
		"      status: todo",
		"      short_goal: Second item with the same id.",
	].join("\n");
	assert.deepEqual(checkLedger(two), ["features[1] (first): duplicate id"]);

	const three = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: first",
		"      status: done",
		"      short_goal: Second item with the same id.",
		"    - id: first",
		"      status: done",
		"      short_goal: Third item with the same id.",
	].join("\n");
	assert.deepEqual(checkLedger(three), ["features[1] (first): duplicate id", "features[2] (first): duplicate id"]);
});

test("checkLedger names the file position when an item is skipped", () => {
	const skipped = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - \"not an item\"",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: first",
		"      status: todo",
		"      short_goal: Second item with the same id.",
	].join("\n");
	assert.deepEqual(checkLedger(skipped), ["features[0] is not an item", "features[2] (first): duplicate id"]);
});

test("checkLedger keeps the existing missing short_goal problems", () => {
	const missing = "ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: todo\n      goal: Do the thing.\n";
	assert.deepEqual(checkLedger(missing), ["features[0] (alpha): missing short_goal"]);
	const duplicate = "ledger:\n  branch: alpha\n  features:\n    - id: alpha\n      status: todo\n      short_goal: Do the thing.\n    - id: alpha\n      status: todo\n";
	assert.deepEqual(checkLedger(duplicate), ["features[1] (alpha): missing short_goal", "features[1] (alpha): duplicate id"]);
});

test("a bullet that parses as a mapping is reported as a problem line", () => {
	const mapping = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      short_goal: Do the thing.",
		"      constraints:",
		"        - Read-only: the tool never writes the ledger.",
	].join("\n");
	assert.deepEqual(parseLedger(mapping).problems, [
		'features[0] (alpha): constraints[0] is not a string (a bullet that starts with "key: value" reads as a mapping)',
	]);
	assert.deepEqual(checkLedger(mapping), [
		'features[0] (alpha): constraints[0] is not a string (a bullet that starts with "key: value" reads as a mapping)',
	]);

	// A quoted bullet is a string: no problem.
	const quoted = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      short_goal: Do the thing.",
		"      constraints:",
		'        - "Read-only: the tool never writes the ledger."',
	].join("\n");
	assert.deepEqual(parseLedger(quoted).problems, []);
	assert.deepEqual(checkLedger(quoted), []);
	assert.deepEqual(parseLedger(quoted).ledger!.features[0].constraints, ["Read-only: the tool never writes the ledger."]);

	// parseLedger keeps the bad value so the problem line can name it. A tool call on this file is
	// refused by the shared gate, so these are the core read views on an already-parsed model.
	const { ledger } = parseLedger(mapping);
	assert.deepEqual(orchestrateList(ledger!).items[0].id, "alpha");
	assert.equal(orchestrateNext(ledger!).next!.id, "alpha");
});

test("a blank entry inside a list names its field and index", () => {
	// An absent value or an empty list stays accepted because an author may leave these fields empty on a
	// new item. A blank entry inside one is reported with its position, so a stray bullet cannot reach a
	// reader as nothing.
	for (const field of ["acceptance_criteria", "constraints", "tests", "limitations"]) {
		assert.deepEqual(checkLedger(itemLedger([]).replace(`      ${field}: [],`, `      ${field}: [ok, " "]`)), [
			`features[0] (alpha): ${field}[1] must be a non-empty string`,
		], field);
	}
	// Both lists inside the mapping are reported, in the order the projection reads them.
	assert.deepEqual(checkLedger(itemLedger([]).replace("      files: { in: [], out: [] }", '      files: { in: [src/a.ts, " "], out: [b.ts, " "] }')), [
		'features[0] (alpha): files.in[1] must be a non-empty string',
		'features[0] (alpha): files.out[1] must be a non-empty string',
	]);
	assert.deepEqual(checkLedger(itemLedger(["      validation_scripts:", "        - echo ok", '        - " "'])), [
		"features[0] (alpha): validation_scripts[1] must be a non-empty string",
	]);
	// A list at the ledger level is reported against the root, not against an item.
	assert.deepEqual(checkLedger(itemLedger([]).replace("  branch: feature-x", '  validation_scripts:\n    - echo ok\n    - " "\n  branch: feature-x')), [
		"ledger.validation_scripts[1] must be a non-empty string",
	]);
	// The same rule serves the review model, where each check is read on its own.
	assert.deepEqual(checkLedger(itemLedger([
		"      findings:", "        - id: finding-1", "          status: open", "          details: Detail", "          rationale: Reason",
		"          severity: minor", "          first_found_iteration: 0", '          required_checks: [ok, " "]',
	]).replace("status: todo", "status: in-progress")), [
		"features[0] (alpha): findings[0].required_checks[1] must be a non-empty string",
	]);
	assert.deepEqual(checkLedger(itemLedger([]).replace("      commits: {}", "      commits: {submissions: ['abc', ' ']}")), [
		"features[0] (alpha): commits.submissions[1] must be a non-empty string",
	]);
	// Only genuinely valid input is accepted here.
	assert.deepEqual(checkLedger(itemLedger([]).replace("      limitations: [],", "      limitations:\n        - No focus ring.")), []);
});

test("a whitespace-only id produces a problem through both paths", async () => {
	// The model gate reports a blank id like a missing one and reads nothing further from the item.
	const text = itemLedger([]).replace("- id: alpha", '- id: "   "');
	assert.deepEqual(checkLedger(text), ["features[0]: missing id"]);
	// Pi's argument validator counts characters only, so a schema minLength accepts " " and cannot decide
	// emptiness; the tool's own check does. This proves the runtime check is the stricter one.
	const api = createFakeApi();
	featureLedger(api);
	assert.ok(compile(api.tools.ledger_get_feature.parameters).check({ id: "   " }), "the schema accepts a whitespace-only id");
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const result = await invoke(api.tools.ledger_get_feature, { id: "   ", path }, createFakeContext(dir));
		assert.ok(result.isError);
		assert.equal(result.content[0].text, "ledger_get_feature: id: must be a non-empty string");
	} finally { await cleanup(); }
});

test("an empty limitations list is accepted while a blank entry inside it is refused by the tool", async () => {
	// Presence alone is not a problem: a new item leaves these fields empty.
	assert.deepEqual(checkLedger(itemLedger([])), []);
	const api = createFakeApi();
	featureLedger(api);
	const example = { action: "submit", id: "alpha", commit_message: "m", summary: "s" };
	// The added guard rejects an empty entry but still accepts a whitespace-only one, which is why the
	// shared rule decides at call time.
	const schema = compile(api.tools.ledger_work.parameters);
	assert.ok(!schema.check({ ...example, limitations: [""] }));
	assert.ok(schema.check({ ...example, limitations: [" "] }));
	const { dir, path, cleanup } = await setupRepo(FIXTURE);
	try {
		const ctx = createFakeContext(dir);
		const started = JSON.parse((await invoke(api.tools.ledger_work, { action: "start", id: "alpha", path }, ctx)).content[0].text);
		const args = { ...example, commit_message: "feat: alpha", summary: "Done.", path };
		const before = await readFile(path, "utf8");
		const refused = await invoke(api.tools.ledger_work, { ...args, limitations: [" "] }, ctx);
		assert.ok(refused.isError);
		assert.equal(refused.content[0].text, "ledger_work: limitations[0]: must be a non-empty string");
		assert.equal(await readFile(path, "utf8"), before, "a refused submission wrote nothing");
	} finally { await cleanup(); }
});

test("a per-item workspace and branch parse and round-trip", () => {
	const text = [
		"ledger:",
		"  branch: feature-x",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      goal: Do the thing.",
		"      short_goal: Do the thing.",
		"      workspace: sub-repo-1",
		"      branch: feature-x",
		"      acceptance_criteria: [],",
		"      constraints: [],",
		"      files: { in: [], out: [] }",
		"      tests: [],",
		"      limitations: [],",
		"      summary: ''",
		"      commits: {}",
		].join("\n");
	const parsed = parseLedger(text);
	assert.deepEqual(parsed.problems, []);
	assert.equal(parsed.ledger!.features[0].workspace, "sub-repo-1");
	assert.equal(parsed.ledger!.features[0].branch, "feature-x");
	assert.deepEqual(parseLedger(serializeLedger(parsed.ledger!)).ledger, parsed.ledger);
	// A ledger without them is unchanged: the fields stay absent and are not written out.
	const plain = parseLedger(FIXTURE.replace("{BRANCH}", "feature-x"));
	assert.equal(plain.ledger!.features[0].workspace, undefined);
	assert.equal(plain.ledger!.features[0].branch, undefined);
	assert.ok(!serializeLedger(plain.ledger!).includes("      workspace:"));
});

test("an item route parses, round-trips, lists, and rejects invalid values", () => {
	const plainText = FIXTURE.replace("{BRANCH}", "feature-x");
	const withRoute = (line: string) => plainText.replace("      short_goal: Do the thing.\n", `      short_goal: Do the thing.\n${line}`);
	const parsed = parseLedger(withRoute("      route: ui\n"));
	assert.deepEqual(parsed.problems, []);
	assert.equal(parsed.ledger!.features[0].route, "ui");
	const written = serializeLedger(parsed.ledger!);
	assert.ok(written.includes("      route: ui\n"));
	assert.deepEqual(parseLedger(written).ledger, parsed.ledger);
	assert.equal(orchestrateList(parsed.ledger!).items[0].route, "ui");
	assert.equal(orchestrateNext(parsed.ledger!).next?.route, "ui");
	const plain = parseLedger(plainText);
	assert.deepEqual(checkLedger(plainText), []);
	assert.ok(!("route" in orchestrateList(plain.ledger!).items[0]));
	assert.ok(!serializeLedger(plain.ledger!).includes("route"));
	for (const [line, shown] of [["      route: [ui, ui]\n", "ui,ui"], ["      route: other\n", "other"], ["      route: ''\n", ""], ["      route: 3\n", "3"]]) {
		const bad = parseLedger(withRoute(line));
		assert.deepEqual(bad.problems, [`features[0] (alpha): route must be ui, got ${shown}`]);
		assert.equal(bad.ledger!.features[0].route, undefined);
		assert.deepEqual(checkLedger(withRoute(line)), [`features[0] (alpha): route must be ui, got ${shown}`]);
	}
});

test("the tool reports an invalid route with the same problem line as the model check", async () => {
	const bad = FIXTURE.replace("{BRANCH}", "feature-x").replace("      short_goal: Do the thing.\n", "      short_goal: Do the thing.\n      route: other\n");
	const { dir, cleanup } = await setupRepo(bad);
	const api = createFakeApi();
	featureLedger(api);
	try {
		// The check reads files.in entries, so the fixture's entry must exist.
		await ensureParent(join(dir, "src/a.ts"));
		await writeFile(join(dir, "src/a.ts"), "x\n");
		const result = JSON.parse((await invoke(api.tools.ledger_check, {}, createFakeContext(dir))).content[0].text);
		assert.equal(result.ok, false);
		assert.deepEqual(result.problems, ["features[0] (alpha): route must be ui, got other"]);
	} finally { await cleanup(); }
});

test("parseLedger reports a workspace or branch that is not a plain value", () => {
	// A typo such as workspace: [sub-repo-1] must not fall back to the session root in silence.
	assert.deepEqual(parseLedger(itemLedger(["      workspace: [sub-repo-1]"])).problems, [
		"features[0] (alpha): workspace must be a non-empty string, got [\"sub-repo-1\"]",
	]);
	assert.deepEqual(parseLedger(itemLedger(["      branch: \"\""])).problems, [
		"features[0] (alpha): branch must be a non-empty string, got \"\"",
	]);
	// A field that is not written stays quiet.
	assert.deepEqual(parseLedger(itemLedger([])).problems, []);
});

test("checkLedger stays free of the git and filesystem checks", () => {
	assert.deepEqual(checkLedger(GOAL_WITH_PLAN.replace("{BRANCH}", "feature-x")), []);
});

test("parseLedger returns the file position of each parsed item", () => {
	const skipped = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: ''",
		"      status: todo",
		"      short_goal: No id.",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - not an item",
		"    - id: second",
		"      status: todo",
		"      short_goal: Second item.",
	].join("\n");
	const { problems, indexes } = parseLedger(skipped);
	// Item 0 has no id and item 2 is not an item, so neither is in the parsed list.
	// The parsed items are the ones at file positions 1 and 3, so indexes holds those two.
	assert.deepEqual(indexes, [1, 3]);
	assert.deepEqual(problems, [
		"features[0]: missing id",
		"features[2] is not an item",
	]);
	// The duplicate line names the position in the file, not the index in the parsed list.
	assert.deepEqual(checkLedger(skipped), [
		"features[0]: missing id",
		"features[2] is not an item",
	]);
});

test("a duplicate id names the file position when an earlier item is skipped for a missing id", () => {
	const skipped = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - id: ''",
		"      status: todo",
		"      short_goal: No id.",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item with the id.",
		"    - id: first",
		"      status: todo",
		"      short_goal: Second item with the same id.",
	].join("\n");
	const { problems, indexes } = parseLedger(skipped);
	// The item with no id is not in the parsed list, so the two items with the id are parsed at
	// index 0 and 1, and their file positions are 1 and 2.
	assert.deepEqual(indexes, [1, 2]);
	assert.deepEqual(problems, ["features[0]: missing id"]);
	assert.deepEqual(checkLedger(skipped), [
		"features[0]: missing id",
		"features[2] (first): duplicate id",
	]);
});

test("a duplicate id names the file position when an item is skipped", () => {
	const skipped = [
		"ledger:",
		"  branch: alpha",
		"  features:",
		"    - \"not an item\"",
		"    - id: first",
		"      status: todo",
		"      short_goal: First item.",
		"    - id: first",
		"      status: todo",
		"      short_goal: Second item with the same id.",
	].join("\n");
	const { indexes } = parseLedger(skipped);
	// The skipped item is not in the parsed list, so parsed index 1 and 2 name file positions 1 and 2.
	assert.deepEqual(indexes, [1, 2]);
	assert.deepEqual(checkLedger(skipped), [
		"features[0] is not an item",
		"features[2] (first): duplicate id",
	]);
});

test("an unknown item key is reported against the allow-list the serializer writes", () => {
	for (const [field, expected] of [["reveiw: true", "features[0] (alpha): unknown field reveiw"], ["stauts: review", "features[0] (alpha): unknown field stauts"]] as const) {
		assert.deepEqual(checkLedger(itemLedger([`      ${field}`])), [expected], field);
	}
	// One line per key, in the order the keys were written.
	assert.deepEqual(checkLedger(itemLedger(["      notes: Extra.", "      reveiw: true"])), [
		"features[0] (alpha): unknown field notes",
		"features[0] (alpha): unknown field reveiw",
	]);
	// Sub-shapes stay out of scope here: a key inside files or commits is not reported, only item-level and
	// ledger-level keys are. The documentation states the same.
	assert.deepEqual(checkLedger([
		"ledger:",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      short_goal: Do the thing.",
		"      files: { inn: [], out: [] }",
		"      commits: { statsh: 'abc' }",
	].join("\n")), []);
});

test("the same rule reads the ledger-level key list", () => {
	const text = [
		"ledger:",
		"  branch: alpha",
		"  descryption: A typo at the ledger level.",
		"  features:",
		"    - id: alpha",
		"      status: todo",
		"      short_goal: Do the thing.",
	].join("\n");
	assert.deepEqual(checkLedger(text), ["ledger: unknown field descryption"]);
});

test("a value under an unknown key is lost on write, which is why the gate reports it", () => {
	const parsed = parseLedger(itemLedger(["      sumary: Written but never stored."]));
	assert.deepEqual(parsed.problems, ["features[0] (alpha): unknown field sumary"]);
	// Nothing holds the value, so writing the file back drops it. Read with the problem line above, the loss
	// is never silent: reading what was written gives no copy of it.
	const written = serializeLedger(parsed.ledger!);
	assert.ok(!written.includes("sumary"), written);
	assert.equal(parseLedger(written).ledger!.features[0].summary, "");
});

test("the gate accepts a claim made of id, role, and agent_id, with no claim token", () => {
	const claim = ["      assignment:", "        id: alpha-0-worker", "        role: worker", "        agent_id: session-1"];
	assert.deepEqual(checkLedger(itemLedger(claim).replace("status: todo", "status: in-progress")), []);
	// A leftover claim_token inside the claim is not part of the model: it is neither required nor reported.
	assert.deepEqual(checkLedger(itemLedger([...claim, "        claim_token: leftover"]).replace("status: todo", "status: in-progress")), []);
	// Each required key is still required.
	for (const key of ["id", "agent_id"]) {
		const without = claim.filter((line) => !line.trim().startsWith(`${key}:`));
		assert.match(checkLedger(itemLedger(without).replace("status: todo", "status: in-progress")).join("\n"), new RegExp(`assignment.${key}`), key);
	}
});

test("the gate accepts a worker verified pass and refuses it on a reviewer, in a bad shape, or with blank fields", () => {
	const workerClaim = ["      assignment:", "        id: alpha-0-worker", "        role: worker", "        agent_id: session-1"];
	const inProgress = (fields: string[]) => itemLedger([...workerClaim, ...fields]).replace("status: todo", "status: in-progress");
	// A worker claim with a valid pass.
	assert.deepEqual(checkLedger(inProgress(["        verified:", "          head: abc123", "          fingerprint: def456"])), []);
	// A reviewer claim never carries the pass.
	const reviewerClaim = ["      review: true", "      assignment:", "        id: alpha-0-reviewer", "        role: reviewer", "        agent_id: session-1"];
	assert.deepEqual(checkLedger(itemLedger([...reviewerClaim, "        verified:", "          head: abc123", "          fingerprint: def456"]).replace("status: todo", "status: review")), [
		"features[0] (alpha): assignment.verified is only allowed on a worker assignment",
	]);
	// The pass must be a mapping.
	for (const lines of [["        verified: abc123"], ["        verified: [abc123, def456]"], ["        verified: 42"], ["        verified: true"], ["        verified:"]]) {
		assert.deepEqual(checkLedger(inProgress(lines)), ["features[0] (alpha): assignment.verified must be a mapping"], JSON.stringify(lines));
	}
	// Both fields must be present and non-blank.
	for (const [lines, expected] of [
		[["        verified:", "          fingerprint: def456"], ["features[0] (alpha): assignment.verified.head must be a non-empty string"]],
		[["        verified:", "          head: ''", "          fingerprint: def456"], ["features[0] (alpha): assignment.verified.head must be a non-empty string"]],
		[["        verified:", "          head: abc123"], ["features[0] (alpha): assignment.verified.fingerprint must be a non-empty string"]],
		[["        verified:", "          head: abc123", "          fingerprint: ''"], ["features[0] (alpha): assignment.verified.fingerprint must be a non-empty string"]],
		[["        verified:", "          head: ''", "          fingerprint: ''"], ["features[0] (alpha): assignment.verified.head must be a non-empty string", "features[0] (alpha): assignment.verified.fingerprint must be a non-empty string"]],
	]) {
		assert.deepEqual(checkLedger(inProgress(lines)), expected, JSON.stringify(lines));
	}
});

test("a worker verified pass round-trips through serialize and parse", () => {
	const text = itemLedger([
		"      assignment:",
		"        id: alpha-0-worker",
		"        role: worker",
		"        agent_id: session-1",
		"        verified:",
		"          head: abc123",
		"          fingerprint: def456",
	]).replace("status: todo", "status: in-progress");
	const parsed = parseLedger(text);
	assert.deepEqual(parsed.problems, []);
	const written = serializeLedger(parsed.ledger!);
	assert.ok(written.includes("verified:"), written);
	assert.ok(written.includes("head: abc123"), written);
	assert.ok(written.includes("fingerprint: def456"), written);
	assert.deepEqual(parseLedger(written).ledger, parsed.ledger);
});
