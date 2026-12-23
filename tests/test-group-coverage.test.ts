import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
// `{{ REPO }}` contains a space, so it would split into three tokens. It becomes one marker instead.
const ROOT = "@ROOT@";

// A recipe names its own directories through assignments such as ext_dir="{{ REPO }}/extensions/cwd-guard", so a glob
// over those variables can only be read back against the assignments of the recipe that uses them.
async function coveredTargets(): Promise<{ files: Set<string>; dirs: Set<string> }> {
	const text = await readFile(join(repo, "justfile"), "utf8");
	const files = new Set<string>();
	const dirs = new Set<string>();
	let vars = new Map<string, string>();

	const normalize = (value: string) => value.replace(/\{\{ REPO \}\}/g, ROOT);
	const resolve = (value: string): string => {
		let out = value.replace(ROOT, repo);
		for (const [name, replacement] of vars) out = out.replaceAll(`\${${name}}`, replacement);
		return out.startsWith("/") ? relative(repo, out) : out;
	};

	for (const line of text.split("\n")) {
		if (!line.startsWith(" ") && /^[A-Za-z][\w-]*( .*?:|:)?$/.test(line)) {
			vars = new Map(); // a recipe starts a new scope
			continue;
		}
		const assignment = line.match(/^\s+([A-Za-z_]\w*)="([^"]*)"/);
		if (assignment) vars.set(assignment[1], resolve(normalize(assignment[2])));
		if (!line.includes("node --test")) continue;
		// Quotes sit around the directory part of a glob (`"${ext_dir}"/*.test.ts`), so they are removed first.
		for (let token of normalize(line.match(/node --test(.*)$/)?.[1] ?? "").replace(/"/g, "").split(/\s+/)) {
			token = token.replace(/[)]$/, "");
			if (!token) continue;
			const path = resolve(token);
			if (path.includes("*")) dirs.add(path.replace(/\*.*$/, "").replace(/\/$/, ""));
			else if (path.endsWith(".test.ts")) files.add(path);
		}
	}

	return { files, dirs };
}

async function testFilesOnDisk(): Promise<string[]> {
	const found: string[] = [];
	async function walk(dir: string): Promise<void> {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
			const path = join(dir, entry.name);
			if (entry.isDirectory()) await walk(path);
			else if (entry.name.endsWith(".test.ts")) found.push(relative(repo, path));
		}
	}
	await walk(repo);
	return found.sort();
}

test("every test file on disk belongs to a group in the justfile", async () => {
	const covered = await coveredTargets();
	const missing = (await testFilesOnDisk()).filter((file) => !covered.files.has(file) && !covered.dirs.has(dirname(file)));
	assert.deepEqual(missing, [], `test files that no group runs:\n${missing.join("\n")}`);
});

// The `test` recipe reports one line per group. The number is the groups `just test` ran when this assertion was
// written; a new group raises it, and a drop means a group was lost or the justfile text changed shape.
const MINIMUM_GROUP_COUNT = 18;

async function groupNames(): Promise<string[]> {
	const text = await readFile(join(repo, "justfile"), "utf8");
	return [...text.matchAll(/^\s+run_group "([^"]+)"/gm)].map((match) => match[1]);
}

test("the justfile test recipe names every group once", async () => {
	const names = await groupNames();
	const duplicated = names.filter((name, index) => names.indexOf(name) !== index);
	assert.deepEqual(duplicated, [], `groups listed more than once:\n${duplicated.join("\n")}`);
});

test("the justfile parse finds at least the known number of groups", async () => {
	const names = await groupNames();
	assert.ok(names.length >= MINIMUM_GROUP_COUNT, `parsed ${names.length} groups, expected at least ${MINIMUM_GROUP_COUNT}; check the run_group lines in the justfile`);
	const covered = await coveredTargets();
	assert.ok(covered.files.size + covered.dirs.size > 0, "no test file or directory parsed from the justfile");
});
