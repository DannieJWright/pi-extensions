import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml } from "../../lib/yaml.ts";
import { QUERY_SCORES, THINKING_VOCABULARY } from "../../extensions/agent-orchestration/constants.ts";

// These checks read only files inside this skill folder plus the constants exported by the extension, so no
// personal configuration, home directory, session state, or ledger is touched. The compared values come from the
// imported constants and are never restated here, which is what makes the resource files the single source.

const skillRoot = dirname(fileURLToPath(import.meta.url));

// Patterns are assembled from fragments so a pattern cannot match the text of this test file.
const frag = (...parts) => parts.join("");
const RECIPE_NAMES = [frag("che", "ck"), frag("te", "st"), frag("ski", "lls"), frag("agent-orches", "tration")];
const SCRIPT_NAMES = [RECIPE_NAMES[0] + ".ts", frag("gene", "rate") + ".ts"];
const RECIPE_CALL = new RegExp(frag("\\bju", "st") + "\\s+([a-z][\\w-]*)", "g");
const PERSONAL_PATH = new RegExp(frag("/ho", "me") + "/(?!<)[^\\s/]+", "g");
const CODE_FENCE = new RegExp(frag("```[^\\n]*\\n(", "[\\s\\S]*?)```"), "g");
const INLINE_CODE = new RegExp(frag("`([^`", "\\n]*)`"), "g");

/** Every file under the skill root, excluding the test files themselves so a pattern here cannot match itself. */
async function scannedFiles() {
	const entries = await readdir(skillRoot, { recursive: true });
	return entries.filter(name => name.includes(".") && !name.endsWith(".test.mjs")).sort();
}

async function readScanned(name) {
	return readFile(join(skillRoot, name), "utf8");
}

/** A forbidden name counts as a command reference, not prose: right after `just `, as the whole content of an inline code span, or as the first token on a line inside a fenced block. */
function scanText(text) {
	const problems = [];
	for (const match of text.matchAll(RECIPE_CALL)) {
		if (RECIPE_NAMES.includes(match[1])) problems.push(`recipe call: ${match[0]}`);
	}
	for (const scriptName of SCRIPT_NAMES) {
		if (text.includes(scriptName)) problems.push(`script name: ${scriptName}`);
	}
	for (const match of text.matchAll(PERSONAL_PATH)) problems.push(`literal personal path: ${match[0]}`);
	for (const fence of text.matchAll(CODE_FENCE)) {
		for (const line of fence[1].split("\n")) {
			const firstToken = line.trim().split(/\s+/)[0];
			if (RECIPE_NAMES.includes(firstToken)) problems.push(`command position: ${firstToken}`);
		}
	}
	for (const span of text.matchAll(INLINE_CODE)) {
		if (RECIPE_NAMES.includes(span[1])) problems.push(`command position: ${span[1]}`);
	}
	return problems;
}

// The key names and their values come from the imported constants. Escaping keeps a dotted name literal in a pattern.
const weightEntries = Object.entries(QUERY_SCORES).flatMap(([group, value]) =>
	typeof value === "number" ? [[group, value]] : Object.entries(value).map(([key, nested]) => [key, nested]),
);
const constantValues = new Set(weightEntries.map(([, value]) => String(value)));
const escapedKey = name => name.replace(/[^\p{L}\p{N}_]/gu, "");

test("query-rules.md states the weights as the exported constants", async () => {
	const queryRules = await readFile(join(skillRoot, "resources", "query-rules.md"), "utf8");
	const block = queryRules.matchAll(CODE_FENCE).next().value;
	assert.ok(block, "query-rules.md carries the weights as a fenced block");
	assert.deepEqual(parseYaml(block[1]), QUERY_SCORES);
});

test("every number written next to a scoring key in these two files equals its constant", async () => {
	const texts = new Map();
	for (const file of ["resources/query-rules.md", "resources/config-format.md"]) {
		texts.set(file, await readFile(join(skillRoot, file), "utf8"));
	}
	for (const [name, value] of weightEntries) {
		let found = 0;
		for (const [file, text] of texts) {
			for (const match of text.matchAll(new RegExp(`\\b${escapedKey(name)}:\\s*(\\d+(?:\\.\\d+)?)`, "g"))) {
				found += 1;
				assert.equal(match[1], String(value), `${file} writes ${name} as ${match[1]}, not ${value}`);
			}
		}
		assert.ok(found > 0, `no file states ${name} with its value`);
	}
	// A decimal anywhere else would be a second copy of a value that can drift apart from the constants.
	for (const [file, text] of texts) {
		for (const match of text.matchAll(/\d+\.\d+/g)) assert.ok(constantValues.has(match[0]), `${file} carries a stray number ${match[0]}`);
	}
});

test("the thinking vocabulary is stated once, in config-format.md, as the exported set", async () => {
	const marker = frag("thi", "nking") + " vocabulary is exactly:";
	const files = await scannedFiles();
	const hits = [];
	for (const name of files.filter(name => name.endsWith(".md"))) {
		if ((await readScanned(name)).includes(marker)) hits.push(name);
	}
	assert.deepEqual(hits, ["resources/config-format.md"], "stated once and only there");

	const statedLine = (await readScanned("resources/config-format.md")).split(marker)[1].split("\n")[0];
	assert.equal(statedLine.replace(/^\s+/, "").replace(/[.]$/, ""), THINKING_VOCABULARY.join(", "));
});

test("query-rules.md carries the decision rule for the reader", async () => {
	const queryRules = await readFile(join(skillRoot, "resources", "query-rules.md"), "utf8");
	const rules = [
		frag("Take the top-scoring row silently when the user gave a specific instruction and ", "exactly one row is at the top."),
		frag("Otherwise ask, presenting options labelled with their scores and offering the defaults as an option."),
		frag("Report a tie rather than picking one."),
		frag("When nothing passes, show the best score observed and ask the user instead of guessing."),
	];
	for (const rule of rules) assert.equal(queryRules.split(rule).length - 1, 1, `stated once: ${rule}`);
	// The reader is pointed here rather than given a second copy of the rule.
	assert.match(queryRules, new RegExp(frag("`SKILL", ".md` points to this file instead of repeating it")));
});

// A backticked span that reads as a bundled path, so each one can be checked against the skill folder.
function bundledPaths(text) {
	return [...text.matchAll(INLINE_CODE)].map(span => span[1]).filter(path => path.includes("/") && new RegExp(frag("\\.(m", "d)|\\.(y", "am", "l)$")).test(path));
}

const FRONTMATTER = new RegExp(frag("^---\\n([", "\\s\\S]*?)\\n---\\n"));

test("SKILL.md frontmatter parses, its name matches the folder, and the description stays within the limits", async () => {
	const block = (await readScanned("SKILL.md")).match(FRONTMATTER);
	assert.ok(block, "frontmatter delimiters");
	const frontmatter = parseYaml(block[1]);

	// The folder name is derived rather than written as a literal, so this check cannot drift from the folder it guards.
	assert.equal(frontmatter.name, basename(skillRoot), "name matches the folder");
	assert.match(String(frontmatter.name), new RegExp(frag("^[a-z0-9]+(?:-[a-z0-9]+)*", "$")));
	assert.doesNotMatch(String(frontmatter.name), new RegExp(frag("clau", "de") + "|" + frag("anthro", "pic")));

	// The raw block is checked rather than only the parsed value, so a description cannot carry an angle bracket
	// as text or through a folded scalar indicator.
	assert.doesNotMatch(block[1], /[<>]/);
	// A bare unquoted value that contains ": " reads as a nested mapping in strict parsers, which refuses the
	// whole frontmatter, so the description must stay one single-line quoted scalar.
	assert.match(block[1], new RegExp(frag("^desc", "ription: \"(?:[^\"\\\\]|\\\\.)*\"$"), "m"), "the description is a single-line quoted scalar");
	const description = String(frontmatter.description);
	assert.ok(description.length < 1024, `description length ${description.length}`);
});

test("the description states what and when, including the mixed request and the excluded cases", async () => {
	const block = (await readScanned("SKILL.md")).match(FRONTMATTER);
	const description = String(parseYaml(block[1]).description).toLowerCase();
	for (const phrase of [
		frag("which model a subagent should use"),
		frag("names a provider to use"),
		frag("character of the work for roles such as worker or reviewer"),
		frag("mixed request needing both query tools"),
		frag("cheap remote worker with high-thinking local reviewers"),
	]) assert.ok(description.includes(phrase), `trigger coverage: ${phrase}`);
	for (const excluded of [frag("not used for plain delegation when the user already named the model"), frag("task lists unrelated to subagent selection")]) assert.ok(description.includes(excluded), excluded);
});

test("every bundled path SKILL.md names resolves from the skill root", async () => {
	const paths = bundledPaths(await readScanned("SKILL.md"));
	assert.ok(paths.length > 0, "the router names paths to check");
	for (const path of paths) await access(join(skillRoot, path));

	// A reader can only load what the Resources table names, so every file in the folder has to appear there.
	const named = new Set(paths);
	for (const file of await scannedFiles()) {
		if (file === "SKILL.md") continue;
		assert.ok(named.has(file), `${file} missing from the Resources table`);
	}
});

// The expected actions come from the acceptance criteria, not from the delivered file, so reversing two steps
// fails instead of confirming the implementation. Each step must state its action - the verb and the object it
// acts on - not a single word that only proves a term appears somewhere on the line. Wrapped lines belong to
// the step they continue, so a step is read as one statement rather than as separate physical lines.
const STEP_ACTIONS = [
	["invoke", "subagent skill"],
	["read", "resource file"],
	["run", "orchestrate_check"],
	["extract", "signal", "term"],
	["build", "one call per tool"],
	["read", "result"],
	["apply", "parallel ceiling"],
	["dispatch"],
];

// A package named in step 1 would be written as an inline code span or a hyphenated identifier. This is the
// package this repository's tests may import, so naming it here cannot match the scanned files.
const PACKAGE_NAMES = [frag("pi-", "subagents")];
const PACKAGE_SHAPE = new RegExp(frag("[a-z0-9]+(-[a-z0-9]+)+"));

function workflowSteps(text) {
	const steps = [];
	for (const line of text.split("\n")) {
		if (/^\d+\. /.test(line)) steps.push(line);
		else if (steps.length > 0 && line.trim() !== "") steps[steps.length - 1] += " " + line.trim();
	}
	return steps;
}

test("the workflow steps state each required action in the order the acceptance criteria give", async () => {
	const steps = workflowSteps(await readScanned("resources/orchestrator-workflow.md")).map(step => step.toLowerCase());
	assert.equal(steps.length, STEP_ACTIONS.length, `steps ${steps.length}`);
	for (let i = 0; i < steps.length; i += 1) {
		for (const action of STEP_ACTIONS[i]) assert.ok(steps[i].includes(action), `step ${i + 1} states ${action}`);
	}
	// Kept from the earlier checks: the labeling rule belongs inside the call-building step, not as its own step,
	// and reading results applies the decision rule owned by resources/query-rules.md.
	assert.ok(steps[4].includes("unique label"), "step 5 states the labeling requirement");
	assert.ok(steps[5].includes("decision rule"), "step 6 applies the decision rule by reference to its owner");
});

test("workflow step 1 asks for any available subagent skill without naming a package", async () => {
	const step = workflowSteps(await readScanned("resources/orchestrator-workflow.md"))[0].toLowerCase();
	for (const phrase of ["invoke", "any", "available", "subagent skill"]) assert.ok(step.includes(phrase), `step 1 states ${phrase}`);
	for (const pkg of PACKAGE_NAMES) assert.ok(!step.includes(pkg), `step 1 names no package: ${pkg}`);
	assert.doesNotMatch(step, INLINE_CODE, "no package name written as a code span");
	assert.doesNotMatch(step, PACKAGE_SHAPE, "no package-shaped identifier");
});

test("no skill file names a command defined in this repository or a literal personal path", async () => {
	const files = await scannedFiles();
	assert.ok(files.length > 0, "the scan has files to check");
	const problems = [];
	for (const name of files) {
		for (const problem of scanText(await readScanned(name))) problems.push(`${name}: ${problem}`);
	}
	assert.deepEqual(problems, []);

	// Excluding *.test.mjs is what lets this test carry its own literals: the same assembled text here would be reported if it were scanned.
	assert.ok(scanText(frag("just ", RECIPE_NAMES[0])).length > 0);
	assert.ok(!files.some(name => name.endsWith(".test.mjs")));
});
