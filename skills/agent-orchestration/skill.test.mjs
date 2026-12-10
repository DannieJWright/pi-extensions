import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml } from "../../lib/yaml.ts";
import { QUERY_SCORES, THINKING_VOCABULARY } from "../../extensions/agent-orchestration/config.ts";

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
