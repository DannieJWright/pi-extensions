// Deterministic checks of the authored skill contract, not model-routing or delegate runs.
import { strict as assert } from "node:assert";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { parseYaml } from "../../lib/yaml.ts";
import featureLedger from "./index.ts";
import { OUTCOME_VALUES, REVIEWER_KNOWN_STATE, RETURN_FIELDS, SENTINELS, WORKER_KNOWN_STATE } from "./model.ts";
import { createFakeApi } from "./test-harness.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../skills/feature-ledger");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const main = read("SKILL.md");
const worker = read("references/agents/worker-workflow.md");
const reviewer = read("references/agents/reviewer-workflow.md");
const orchestrator = read("references/agents/orchestrator-workflow.md");
const implementation = read("references/implementation-flow.md");

// Each role document labels a field on its own line, and a closed-set field lists its values there.
// These reads tie the documented value lists to the arrays the model exports.
function fieldLine(text: string, field: string): string {
	const line = text.split("\n").find((entry) => entry.startsWith(`- \`${field}\``));
	assert.ok(line, `${field} is labelled on its own line`);
	return line;
}

function documentedValues(text: string, field: string): string[] {
	return [...fieldLine(text, field).matchAll(/`([a-z][a-z-]*)`/g)].map((match) => match[1]).filter((value) => value !== field);
}

function files(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? files(path) : path.endsWith(".test.mjs") ? [] : [relative(root, path)];
	});
}

test("feature-ledger skill frontmatter, referenced resources and template variables", () => {
	const match = /^---\n([\s\S]*?)\n---\n/.exec(main);
	assert.ok(match, "frontmatter delimiters");
	const frontmatter = parseYaml(match[1]);
	assert.equal(frontmatter.name, "feature-ledger");
	assert.match(String(frontmatter.name), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
	assert.doesNotMatch(String(frontmatter.name), /claude|anthropic/);
	assert.ok(typeof frontmatter.description === "string" && frontmatter.description.length < 1024);
	assert.doesNotMatch(match[1], /[<>]/);
	const bundled = files(root);
	assert.ok(!bundled.some((path) => path.endsWith("README.md")));
	for (const path of bundled.filter((path) => path !== "SKILL.md")) assert.ok(main.includes(`\`${path}\``), `${path} in resource map`);
	for (const path of bundled.filter((path) => path.endsWith(".md"))) {
		for (const [, ref] of read(path).matchAll(/`((?:references|subagents)\/[^`]+)`/g)) {
			assert.ok(bundled.includes(ref), `${path} links to missing ${ref}`);
		}
	}
	for (const role of ["worker", "ui-worker", "reviewer"]) {
		const template = read(`subagents/${role}.md`);
		for (const variable of ["ITEM_ID", "LEDGER_PATH", "SESSION_ROOT"]) assert.ok(template.includes(`(${"`"}${variable}${"`"})`));
		assert.doesNotMatch(template, /AGENT_ID/, `${role} template carries no AGENT_ID placeholder`);
	}
	// The fields belong to the owner document; every template points to it.
	for (const field of RETURN_FIELDS) assert.ok(worker.includes(`\`${field}\``));
	assert.match(worker, /action: verify/, "worker workflow names the verify action");
});

test("Given the return contract is documented, when its value lists are compared with the model vocabulary, then each list matches the exported array", () => {
	// Field names come from the backticked list before the sentinel sentence, which is where the skill's
	// structural test in skills/feature-ledger/orchestrator.test.mjs reads them too. Value sets sit after
	// that anchor, one per field line, so adding a list before the anchor would change this read.
	const contract = worker.slice(worker.indexOf("## Return contract"), worker.indexOf("Use `none`"));
	assert.deepEqual([...contract.matchAll(/`(\w+)`/g)].map((match) => match[1]), [...RETURN_FIELDS]);

	// Two form labels only: nothing checks a format pattern inside a prose field.
	for (const field of RETURN_FIELDS) assert.match(fieldLine(worker, field), /\(closed set\)|\(prose\)/, `${field} carries one of the two form labels`);

	for (const [document, knownState] of [[worker, WORKER_KNOWN_STATE], [reviewer, REVIEWER_KNOWN_STATE]] as const) {
		assert.deepEqual(documentedValues(document, "outcome"), [...OUTCOME_VALUES]);
		assert.deepEqual(documentedValues(document, "known_state"), [...knownState]);
	}

	// Sentinels name cases rather than values, so they stay outside every field's set and are read per field.
	const sentinels = worker.split("\n").find((line) => line.startsWith("The two sentinels,"));
	assert.ok(sentinels, "the sentinel definition names both sentinels on its own line");
	assert.deepEqual([...sentinels.matchAll(/`(\w+)`/g)].map((match) => match[1]), [...SENTINELS]);
	for (const field of RETURN_FIELDS) assert.ok(worker.includes(`| \`${field}\` |`), `sentinel table row for ${field}`);
});

test("Given a dispatch prompt, when its inline value sets are compared with the owner module lists, then each set matches", () => {
	// A parent checks a delegate's return without knowing whether the child opened the referenced workflow
	// file, so each template repeats only its own role's closed sets inline. The workflow documents stay the
	// owners: these reads compare the repeated values with the arrays they own, and require the form rule to be
	// copied verbatim rather than paraphrased.
	const formRule = "Each closed-vocabulary field holds exactly one value from its listed set, not prose.";
	assert.ok(worker.split("\n").some((line) => line.startsWith(formRule)), "the owner document carries the form rule on its own line");
	for (const [path, knownState] of [["subagents/worker.md", WORKER_KNOWN_STATE], ["subagents/ui-worker.md", WORKER_KNOWN_STATE], ["subagents/reviewer.md", REVIEWER_KNOWN_STATE]] as const) {
		const template = read(path);
		assert.ok(template.split("\n").includes(formRule), `${path} copies the owner's form rule verbatim on its own line`);
		assert.deepEqual(documentedValues(template, "outcome"), [...OUTCOME_VALUES], `${path} outcome set`);
		assert.deepEqual(documentedValues(template, "known_state"), [...knownState], `${path} known_state set`);
		// Prose fields carry no value set anywhere, so a template names them by purpose only.
		for (const field of RETURN_FIELDS) {
			if (field === "outcome" || field === "known_state") continue;
			assert.equal(template.split("\n").findIndex((line) => line.startsWith(`- \`${field}\``)), -1, `${path} does not give ${field} a value set`);
		}
	}
});

test("trigger phrases and negative scope are represented in the description", () => {
	// Lexical coverage of representative requests; actual model skill routing requires a live comparison.
	const description = String(parseYaml(/^---\n([\s\S]*?)\n---\n/.exec(main)![1]).description).toLowerCase();
	for (const phrase of ["inspect a feature ledger", "turn a plan into a ledger", "work a ledger item", "orchestrate ledger work"]) assert.ok(description.includes(phrase), phrase);
	for (const excluded of ["ordinary task lists", "code review unrelated to a feature ledger", "direct user request"]) assert.ok(description.includes(excluded), excluded);
});

test("Given inspection or direct work, when choosing a route, then reading does not claim or delegate", () => {
	assert.match(main, /Inspect: use `ledger_get_feature`[\s\S]*without claiming work/);
	assert.match(main, /Direct work:[^\n]*no delegation is required/);
	assert.match(implementation, /ledger_work` start/);
});

test("Given an orchestration request, when selecting work, then check, list, delegate and verify sequentially", () => {
	assert.match(main, /only on a direct user request/);
	assert.match(orchestrator, /ledger_check[\s\S]*action: list[\s\S]*action: next/);
	assert.match(orchestrator, /Wait for that one run to finish/);
	assert.match(orchestrator, /Verify the delegate's result with `ledger_get_feature`/);
	assert.match(orchestrator, /Do not implement items, conduct reviews, or run validation yourself/);
});

test("Given failed review, when findings remain open, then fix and re-review unless capped", () => {
	assert.match(reviewer, /Any open finding, including a nit, fails the review/);
	assert.match(reviewer, /required_checks/);
	assert.match(orchestrator, /if uncapped, loop to `next` for a worker fix, then review again/);
	assert.match(orchestrator, /If capped, stop unless the user authorizes resolution/);
});

test("Given unavailable tools or an interrupted run, when recovery is considered, then stop or release only a stopped matching claim", () => {
	assert.match(main, /required ledger or delegation tool is unavailable, stop and report/);
	assert.match(orchestrator, /inability to establish this means stop and report, not release/);
	assert.match(orchestrator, /Only after that match, call `ledger_release_claim`/);
	assert.match(orchestrator, /inspect Git HEAD, index and ledger state/);
	assert.match(orchestrator, /call `ledger_release_claim` with the item's exact `id` and the pinned path/);
	assert.doesNotMatch(orchestrator, /`ledger_orchestrate` action `release`/);
});

test("Given the reviewer workflow example call, when validated, then it matches the real ledger_review schema", () => {
	const section = /\n## Example call\n[\s\S]*?```json\n([\s\S]*?)\n```/.exec(reviewer);
	assert.ok(section, "Example call heading with a fenced json block");
	assert.equal(reviewer.split("```json").length - 1, 1, "one json example");
	const example = JSON.parse(section[1]) as Record<string, unknown>;
	assert.ok(typeof example === "object" && example !== null && "new_findings" in example && Array.isArray(example.new_findings), "the example has a new_findings list");
	const api = createFakeApi();
	featureLedger(api);
	const schema = compile(api.tools.ledger_review.parameters);
	assert.ok(schema.check(example));
	assert.ok(!schema.check({ ...example, new_findings: [{ ...example.new_findings[0], severity: "critical" }] }));
});

test("no file under skills/feature-ledger mentions claim_token", () => {
	// Scan the whole tree, including the skill's own *.test.mjs files.
	const all = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? all(path) : [path];
	});
	for (const path of all(root)) {
		assert.doesNotMatch(readFileSync(path, "utf8"), /claim_token/, `${relative(root, path)} mentions claim_token`);
	}
});
