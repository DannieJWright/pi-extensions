import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { collectRecipes, toolName } from "./recipes.ts";
import { argvFor, schemaFor } from "./arguments.ts";
import extension from "./index.ts";
import { runJust } from "./runner.ts";

const exec = promisify(execFile);

// Resolves when the fixture has written the readiness file, so a test waits on the fixture's own signal and not on a guessed delay.
// The deadline only bounds a fixture that never signals; it is not a wait the test relies on.
async function waitForFile(path: string, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try { await stat(path); return; }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || Date.now() >= deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
}

function processIsGone(pid: number): boolean {
	try { process.kill(pid, 0); return false; }
	catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

async function waitUntilProcessIsGone(pid: number, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!processIsGone(pid)) {
		if (Date.now() >= deadline) throw new Error(`process ${pid} is still running after ${timeoutMs} ms`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("real just supports expression defaults, option terminators, and repeatable options", async () => {
	const dir = await mkdtemp(join(tmpdir(), "just-tools-argv-"));
	try {
		const file = join(dir, "justfile");
		await writeFile(file, `set unstable
set lists
set positional-arguments
[arg('mode', long)]
with-option first=env_var_or_default('JUST_TOOLS_TEST_VALUE', 'computed') mode="normal" *rest:
    @printf '<%s>\\n' "$@"
[arg('item', long, multiple)]
repeated item:
    @echo {{item}}
`);
		const json = JSON.parse((await exec("just", ["--justfile", file, "--json"])).stdout);
		const recipes = collectRecipes(json, new Set(["with-option", "repeated"]));
		const option = recipes.find((r) => r.path === "with-option")!;
		assert.match((await exec("just", argvFor(file, option, {}), { env: { ...process.env, JUST_TOOLS_TEST_VALUE: "computed" } })).stdout, /<computed>/);
		const special = await exec("just", argvFor(file, option, { first: "--first", mode: "-value", rest: ["--", "two words"] }));
		assert.match(special.stdout, /<--first>\n<-value>\n<-->\n<two words>/);
		const repeat = recipes.find((r) => r.path === "repeated")!;
		assert.equal(schemaFor(repeat).properties.item.type, "array");
		assert.match((await exec("just", argvFor(file, repeat, { item: ["one", "two"] }))).stdout, /one two/);
	} finally { await rm(dir, { recursive: true, force: true }); }
});

test("project just-tools recipe has no action argument because it has one action", async () => {
	const file = fileURLToPath(new URL("../../justfile", import.meta.url));
	const json = JSON.parse((await exec("just", ["--justfile", file, "--json"])).stdout);
	const recipe = collectRecipes(json, new Set(["just-tools"]))[0];
	assert.equal(recipe.path, "just-tools");
	assert.equal(toolName(recipe.path), "just_just_tools");
	assert.equal(recipe.parameters.length, 1, "only the pass-through parameter remains");
	assert.equal(recipe.parameters[0].name, "args");
	assert.equal(recipe.parameters[0].kind, "star");
	const dryRun = await exec("just", ["--justfile", file, "-n", "just-tools"]);
	// The recipe takes every test file in its own directory, so the dry run shows the glob rather than file names.
	assert.match(dryRun.stdout + dryRun.stderr, /extensions\/just-tools\/"\*\.test\.ts/);
});

async function fixture(justfile: string, fn: (tool: any, dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "just-tools-output-"));
	try {
		await writeFile(join(dir, "justfile"), justfile);
		let start: any; const tools: any[] = [];
		const pi = {
			on(_name: string, handler: any) { start = handler; },
			getAllTools() { return []; },
			registerTool(tool: any) { tools.push(tool); },
			async exec(command: string, args: string[], options: any) {
				const result = await exec(command, args, options);
				return { ...result, code: 0, killed: false, truncated: false };
			},
		};
		extension(pi as any, { outputDir: join(dir, "logs") });
		const home = process.env.HOME;
		process.env.HOME = join(dir, "home");
		try { await start({}, { cwd: dir, ui: { notify: (message: string) => assert.fail(message) } }); }
		finally { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; }
		assert.equal(tools.length, 1);
		await fn(tools[0], dir);
	} finally { await rm(dir, { recursive: true, force: true }); }
}

test("tail follows grep, applies to stderr, and saves unfiltered output privately", async () => fixture(`output:
    @printf 'skip\\nmatch 1\\nmatch 2\\nmatch 3\\n'; printf 'err 1\\nerr 2\\nerr 3\\n' >&2
`, async (tool, dir) => {
	const result = await tool.execute("id", { just_options: { grep: "^match", tail: 2 } });
	assert.equal(result.isError, false);
	assert.match(result.content[0].text, /match 2\nmatch 3/);
	assert.doesNotMatch(result.content[0].text, /match 1|skip|err 1/);
	assert.match(result.content[0].text, /err 2\nerr 3/);
	assert.ok(result.details.truncated);
	assert.match(result.details.fullOutputPath, /\.out$/);
	assert.ok(result.details.fullOutputPath.startsWith(join(dir, "logs")));
	const saved = await readFile(result.details.fullOutputPath, "utf8");
	assert.match(saved, /skip\nmatch 1\nmatch 2\nmatch 3/);
	assert.match(saved, /err 1\nerr 2\nerr 3/);
	assert.equal((await stat(result.details.fullOutputPath)).mode & 0o777, 0o600);
	assert.match(result.content[0].text, /Full output:/);
	const other = await tool.execute("id", {});
	assert.notEqual(other.details.fullOutputPath, result.details.fullOutputPath);
	assert.match(other.content[0].text, /skip\nmatch 1/);
}));

test("tail defaults to 25, supports overrides and disabling, and preserves full output", async () => fixture(`output:
    @node -e "for (let i = 1; i <= 60; i++) { const n = String(i).padStart(2, '0'); console.log('out ' + n); console.error('err ' + n); }"
`, async (tool) => {
	assert.match(tool.description, /defaults to 25/);
	assert.match(tool.description, /0 or a negative/);
	assert.match(tool.parameters.properties.just_options.properties.tail.description, /Defaults to 25/);
	for (const args of [{}, { just_options: {} }]) {
		const result = await tool.execute("id", args);
		assert.equal(result.isError, false);
		assert.equal(result.details.truncated, true);
		assert.match(result.content[0].text, /\[Output truncated\. Read the full unfiltered output in the log file below\.\]/);
		assert.ok(result.content[0].text.includes(`Full output: ${result.details.fullOutputPath}`));
		assert.doesNotMatch(result.content[0].text, /out 35\b|err 35\b/);
		assert.match(result.content[0].text, /out 36\b/);
		assert.match(result.content[0].text, /out 60\b/);
		assert.match(result.content[0].text, /err 36\b/);
		assert.match(result.content[0].text, /err 60\b/);
		const saved = await readFile(result.details.fullOutputPath, "utf8");
		assert.match(saved, /out 01\n/);
		assert.match(saved, /err 01\n/);
	}
	const filtered = await tool.execute("id", { just_options: { grep: "^out [0-9][02468]$" } });
	assert.doesNotMatch(filtered.content[0].text, /out 10\b/);
	assert.match(filtered.content[0].text, /out 12\b/);
	assert.match(filtered.content[0].text, /out 60\b/);
	assert.match(filtered.content[0].text, /err 36\b/);
	const short = await tool.execute("id", { just_options: { tail: 2 } });
	assert.doesNotMatch(short.content[0].text, /out 58\b|err 58\b/);
	assert.match(short.content[0].text, /out 59\n.*out 60/s);
	assert.match(short.content[0].text, /err 59\n.*err 60/s);
	const longer = await tool.execute("id", { just_options: { tail: 40 } });
	assert.doesNotMatch(longer.content[0].text, /out 20\b|err 20\b/);
	assert.match(longer.content[0].text, /out 21\b/);
	assert.match(longer.content[0].text, /err 21\b/);
	for (const tail of [0, -1, Number.MIN_SAFE_INTEGER]) {
		const result = await tool.execute("id", { just_options: { tail } });
		assert.equal(result.isError, false);
		assert.equal(result.details.truncated, false);
		assert.doesNotMatch(result.content[0].text, /\[Output truncated\./);
		assert.match(result.content[0].text, /out 01\b/);
		assert.match(result.content[0].text, /out 60\b/);
		assert.match(result.content[0].text, /err 01\b/);
		assert.match(result.content[0].text, /err 60\b/);
	}
}));

test("disabled tail returns the start of each stream within existing limits", async () => fixture(`output:
    @node -e "for (let i = 1; i <= 1010; i++) { console.log('out ' + i); console.error('err ' + i); }"
`, async (tool) => {
	for (const tail of [0, -2]) {
		const result = await tool.execute("id", { just_options: { tail } });
		assert.equal(result.isError, false);
		assert.equal(result.details.truncated, true);
		assert.match(result.content[0].text, /out 1\n/);
		assert.match(result.content[0].text, /out 1000\n/);
		assert.doesNotMatch(result.content[0].text, /out 1001\n/);
		assert.match(result.content[0].text, /err 1\n/);
		assert.match(result.content[0].text, /err 1000\n/);
		assert.doesNotMatch(result.content[0].text, /err 1001\n/);
		const saved = await readFile(result.details.fullOutputPath, "utf8");
		assert.match(saved, /out 1010\n/);
		assert.match(saved, /err 1010\n/);
	}
}));

test("reported log line count includes headers, separators, and unfiltered output", async () => {
	await fixture(`output:
    @printf 'first\\n\\nlast'; printf 'error\\nlast error' >&2
`, async (tool) => {
		const result = await tool.execute("id", { just_options: { grep: "first|last", tail: 1 } });
		assert.equal(result.isError, false);
		const saved = await readFile(result.details.fullOutputPath, "utf8");
		assert.equal(result.details.fullOutputLines, 7);
		assert.equal(result.details.fullOutputLines, (saved.match(/\n/g) ?? []).length);
		assert.ok(result.content[0].text.includes(`Full output: ${result.details.fullOutputPath} (7 lines)`));
	});
	await fixture(`output:
    @printf '\\377\\r\\n'; printf 'larger error\\r\\nsecond\\n' >&2
`, async (tool) => {
		const result = await tool.execute("id", {});
		const saved = await readFile(result.details.fullOutputPath);
		assert.ok(saved.includes(0xff));
		assert.equal(result.details.fullOutputLines, 7);
		assert.equal(result.details.fullOutputLines, saved.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0));
	});
	await fixture(`output:
    @true
`, async (tool) => {
		const result = await tool.execute("id", {});
		const saved = await readFile(result.details.fullOutputPath, "utf8");
		assert.equal(result.details.fullOutputLines, 4);
		assert.equal(result.details.fullOutputLines, (saved.match(/\n/g) ?? []).length);
		assert.ok(result.content[0].text.includes(`Full output: ${result.details.fullOutputPath} (4 lines)`));
	});
});

test("show mode uses the default tail and permits disabling it", async () => {
	const commands = Array.from({ length: 40 }, (_, i) => `    @echo show-line-${String(i + 1).padStart(2, "0")}`).join("\n");
	await fixture(`output:\n${commands}\n`, async (tool) => {
		const shown = await tool.execute("id", { just_options: { show: true } });
		assert.equal(shown.isError, false);
		assert.equal(shown.details.truncated, true);
		assert.match(shown.content[0].text, /Output truncated\. Read the full unfiltered output in the log file below/);
		assert.ok(shown.content[0].text.includes(`Full output: ${shown.details.fullOutputPath}`));
		assert.doesNotMatch(shown.content[0].text, /show-line-01/);
		assert.match(shown.content[0].text, /show-line-40/);
		assert.match(await readFile(shown.details.fullOutputPath, "utf8"), /show-line-01/);
		const filtered = await tool.execute("id", { just_options: { show: true, grep: "show-line" } });
		assert.doesNotMatch(filtered.content[0].text, /show-line-15/);
		assert.match(filtered.content[0].text, /show-line-16/);
		const longer = await tool.execute("id", { just_options: { show: true, tail: 30 } });
		assert.match(longer.content[0].text, /show-line-11/);
		assert.doesNotMatch(longer.content[0].text, /show-line-10/);
		const full = await tool.execute("id", { just_options: { show: true, tail: 0 } });
		assert.equal(full.isError, false);
		assert.equal(full.details.truncated, false);
		assert.match(full.content[0].text, /show-line-01/);
		assert.match(full.content[0].text, /show-line-40/);
	});
});

test("terminal controls are removed from display but kept in the raw log", async () => fixture(`output:
    @printf '\\033]52;c;dGVzdA==\\007safe\\033[31mred\\033[0m\\n'; printf 'err\\033[2Jdone\\n' >&2
`, async (tool) => {
	const result = await tool.execute("id", {});
	assert.equal(result.isError, false);
	assert.match(result.content[0].text, /safered/);
	assert.match(result.content[0].text, /errdone/);
	assert.doesNotMatch(result.content[0].text, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
	const saved = await readFile(result.details.fullOutputPath);
	assert.ok(saved.includes(Buffer.from("\x1b]52;c;dGVzdA==\x07")));
	assert.ok(saved.includes(Buffer.from("err\x1b[2Jdone")));
}));

test("large output does not stop the process and grep selects late matches", async () => fixture(`output:
    @node -e "process.stdout.write('discard\\\\n'.repeat(50000) + 'needle\\\\n'); process.stderr.write('diagnostic\\\\n')"
`, async (tool) => {
	const result = await tool.execute("id", { just_options: { grep: "needle", tail: 1 } });
	assert.equal(result.isError, false);
	assert.match(result.content[0].text, /needle/);
	assert.match(result.content[0].text, /diagnostic/);
	const saved = await readFile(result.details.fullOutputPath, "utf8");
	assert.ok(Buffer.byteLength(saved) > 256 * 1024);
	assert.match(saved, /needle/);
	const noMatch = await tool.execute("id", { just_options: { grep: "not present" } });
	assert.equal(noMatch.isError, false);
	assert.match(noMatch.content[0].text, /no matches/i);
}));

test("grep finds matches beyond 64 MiB without stopping the recipe", { timeout: 30_000 }, async () => fixture(`output:
    @node -e "const f = require('fs'); const b = Buffer.from('discard\\\\n'.repeat(8192)); for (let i = 0; i < 1025; i++) f.writeSync(1, b); f.writeSync(1, 'needle\\\\n')"
`, async (tool) => {
	const result = await tool.execute("id", { just_options: { grep: "needle", tail: 1 } });
	assert.equal(result.isError, false);
	assert.match(result.content[0].text, /needle/);
	assert.doesNotMatch(result.content[0].text, /(?:grep|filter).*incomplete|incomplete.*(?:grep|filter)/i);
	assert.equal(result.details.fullOutputLines, 1025 * 8192 + 5);
	assert.ok((await stat(result.details.fullOutputPath)).size > 64 * 1024 * 1024);
}));

test("tail keeps UTF-8 output and applies byte limits to long lines", async () => fixture(`output:
    @node -e "process.stdout.write('first\\\\n' + 'é'.repeat(20000) + '\\\\nlast\\\\n')"
`, async (tool) => {
	const result = await tool.execute("id", { just_options: { tail: 2 } });
	assert.equal(result.isError, false);
	assert.equal(result.details.truncated, true);
	assert.match(result.content[0].text, /last/);
	assert.doesNotMatch(result.content[0].text, /�/);
	assert.match(await readFile(result.details.fullOutputPath, "utf8"), /first\né{20000}\nlast/);
}));

test("failure status survives grep and tail, with unfiltered output saved", async () => fixture(`output:
    @printf 'skip\\nmatch 1\\nmatch 2\\n'; printf 'err 1\\nerr 2\\n' >&2; exit 7
`, async (tool) => {
	const result = await tool.execute("id", { just_options: { grep: "^match 2$", tail: 2 } });
	assert.equal(result.isError, true);
	assert.equal(result.details.exitCode, 7);
	assert.match(result.content[0].text, /match 2/);
	assert.match(result.content[0].text, /err 2/);
	assert.doesNotMatch(result.content[0].text, /match 1|err 1|skip/);
	const saved = await readFile(result.details.fullOutputPath, "utf8");
	assert.match(saved, /skip\nmatch 1\nmatch 2/);
	assert.match(saved, /err 1\nerr 2/);
}));

test("an oversized grep line does not stop the recipe or lose the full output", async () => fixture(`output:
    @node -e "process.stdout.write('x'.repeat(9 * 1024 * 1024) + '\\\\nneedle\\\\n'); require('fs').writeFileSync('finished', 'yes')"
`, async (tool, dir) => {
	const result = await tool.execute("id", { just_options: { grep: "needle" } });
	assert.equal(result.isError, false);
	assert.equal(await readFile(join(dir, "finished"), "utf8"), "yes");
	assert.match(result.content[0].text, /(?:grep|filter).*incomplete|incomplete.*(?:grep|filter)/i);
	const saved = await readFile(result.details.fullOutputPath, "utf8");
	assert.match(saved, /x{100}.*needle/s);
	assert.ok(Buffer.byteLength(saved) > 9 * 1024 * 1024);
}));

test("a pathological regular expression does not hang or stop the recipe", { timeout: 20_000 }, async () => {
	if (process.env.JUST_TOOLS_REGEX_CHILD !== "1") {
		// An event-loop timeout cannot interrupt synchronous regex backtracking.
		// Run the check in a separate process group with a parent-enforced deadline.
		await new Promise<void>((resolve, reject) => {
			const env: NodeJS.ProcessEnv = { ...process.env, JUST_TOOLS_REGEX_CHILD: "1" };
			delete env.NODE_TEST_CONTEXT;
			const child = spawn(process.execPath, ["--test", "--test-name-pattern=^a pathological regular expression", fileURLToPath(import.meta.url)], {
				env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
			});
			let output = "";
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				try {
					if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
					else child.kill("SIGKILL");
				} catch { /* The process already exited. */ }
			}, 12_000);
			for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output = (output + chunk.toString()).slice(-8192); });
			child.once("error", (error) => { clearTimeout(timer); reject(error); });
			child.once("close", (code) => {
				clearTimeout(timer);
				if (timedOut) reject(new Error("Regex test exceeded the parent deadline"));
				else if (code !== 0) reject(new Error(`Regex test failed (exit ${code}): ${output}`));
				else if (!output.includes("a pathological regular expression")) reject(new Error(`Regex child did not run the test: ${output}`));
				else resolve();
			});
		});
		return;
	}
	await fixture(`output:
    @node -e "process.stdout.write('a'.repeat(35) + 'X\\\\n'); require('fs').writeFileSync('finished', 'yes')"
`, async (tool, dir) => {
		const result = await tool.execute("id", { just_options: { grep: "^(a+)+$" } });
		assert.equal(result.isError, false);
		assert.equal(await readFile(join(dir, "finished"), "utf8"), "yes");
		assert.match(result.content[0].text, /(?:grep|filter).*incomplete|incomplete.*(?:grep|filter)/i);
		assert.match(await readFile(result.details.fullOutputPath, "utf8"), /a{35}X/);

		const controller = new AbortController();
		await rm(join(dir, "finished"));
		const execution = tool.execute("id", { just_options: { grep: "^(a+)+$" } }, controller.signal);
		await waitForFile(join(dir, "finished"));
		controller.abort();
		const cancelled = await execution;
		assert.equal(cancelled.details.cancelled, true);
		assert.match(await readFile(cancelled.details.fullOutputPath, "utf8"), /a{35}X/);
	});
});

test("log finalization failure preserves the captured streams", { skip: typeof process.getuid === "function" && process.getuid() === 0 }, async () => fixture(`output:
    @printf 'standard output\\n'; printf 'standard error\\n' >&2; for i in $(seq 1 30); do echo "line $i"; done; chmod 500 logs
`, async (tool, dir) => {
	try {
		const result = await tool.execute("id", {});
		assert.equal(result.isError, true);
		assert.equal(result.details.incomplete, true);
		assert.equal(result.details.fullOutputPath, undefined);
		assert.equal(result.details.fullOutputLines, undefined);
		assert.match(result.content[0].text, /recoverable captures/i);
		assert.match(result.content[0].text, /Output truncated\. Read the available captured output in the files listed below/);
		assert.doesNotMatch(result.content[0].text, /full unfiltered output/);
		const captures: string[] = result.details.capturePaths;
		assert.equal(captures.length, 2);
		assert.match(await readFile(captures[0], "utf8"), /standard output/);
		assert.match(await readFile(captures[1], "utf8"), /standard error/);
	} finally { await chmod(join(dir, "logs"), 0o700); }
}));

test("deleted output directory is reported as unavailable", { skip: process.platform !== "linux" }, async () => fixture(`output:
    @for i in $(seq 1 30); do echo "line $i"; done; rm -rf logs
`, async (tool) => {
	const result = await tool.execute("id", {});
	assert.equal(result.isError, true);
	assert.equal(result.details.truncated, true);
	assert.equal(result.details.outputUnavailable, true);
	assert.equal(result.details.fullOutputPath, undefined);
	assert.equal(result.details.fullOutputLines, undefined);
	assert.equal(result.details.capturePaths, undefined);
	assert.match(result.content[0].text, /Output truncated\. The saved output files are unavailable/);
	assert.doesNotMatch(result.content[0].text, /Read the|Recoverable captures|Full output:/);
}));

test("cancellation during log finalization is reported", { timeout: 20_000 }, async () => fixture(`output:
    @node -e "const f = require('fs'); const b = Buffer.alloc(65536, 'x'); for (let i = 0; i < 256; i++) f.writeSync(1, b); for (let i = 0; i < 256; i++) f.writeSync(2, b)"
`, async (tool, dir) => {
	const logs = join(dir, "logs");
	await mkdir(logs, { mode: 0o700 });
	const controller = new AbortController();
	const watcher = watch(logs, (_event, name) => {
		if (name?.toString().endsWith(".out")) controller.abort();
	});
	try {
		const result = await tool.execute("id", {}, controller.signal);
		assert.equal(controller.signal.aborted, true);
		assert.equal(result.details.cancelled, true);
		assert.equal(result.isError, true);
		assert.ok((await stat(result.details.fullOutputPath)).size >= 32 * 1024 * 1024);
	} finally { watcher.close(); controller.abort(); }
}));

test("closing idle inherited pipes does not kill a background child", { timeout: 20_000 }, async () => fixture(`output:
    @node -e "require('child_process').spawn(process.execPath, ['background.cjs'], {stdio: 'inherit'}).unref()"
`, async (tool, dir) => {
	// The child writes `survived` only after the test releases it, which happens after the tool has returned.
	await writeFile(join(dir, "background.cjs"), `const fs = require('fs'); const timer = setInterval(() => { if (fs.existsSync('release')) { fs.writeFileSync('survived', ''); clearInterval(timer); } }, 20); setTimeout(() => process.exit(1), 15000);`);
	const result = await tool.execute("id", {});
	assert.equal(result.details.incomplete, true);
	await writeFile(join(dir, "release"), "");
	await waitForFile(join(dir, "survived"));
}));

test("cancellation escalates after the parent exits and pipes close", { timeout: 20_000 }, async () => fixture(`output:
    @node parent.cjs
`, async (tool, dir) => {
	await writeFile(join(dir, "parent.cjs"), `require('child_process').spawn(process.execPath, ['child.cjs'], {stdio: 'ignore'}).unref(); setInterval(() => {}, 1000);`);
	// The child ignores SIGTERM and publishes its pid atomically. It writes `child-survived` only if nothing kills it within 2.5 seconds.
	await writeFile(join(dir, "child.cjs"), `process.on('SIGTERM', () => {}); const fs = require('fs'); fs.writeFileSync('child-pid.tmp', String(process.pid)); fs.renameSync('child-pid.tmp', 'child-pid'); setTimeout(() => fs.writeFileSync('child-survived', ''), 2500);`);
	const controller = new AbortController();
	const execution = tool.execute("id", {}, controller.signal);
	try {
		await waitForFile(join(dir, "child-pid"), 5_000);
		const childPid = Number(await readFile(join(dir, "child-pid"), "utf8"));
		controller.abort();
		const result = await execution;
		assert.equal(result.details.cancelled, true);
		await waitUntilProcessIsGone(childPid);
		await assert.rejects(stat(join(dir, "child-survived")), { code: "ENOENT" });
	} finally { controller.abort(); await execution; }
}));

test("cancellation reports a partial saved log", async () => fixture(`output:
    @echo started; for i in $(seq 1 30); do echo "line $i"; done; touch ready; sleep 30
`, async (tool, dir) => {
	const controller = new AbortController();
	const execution = tool.execute("id", {}, controller.signal);
	try {
		await waitForFile(join(dir, "ready"));
		controller.abort();
		const result = await execution;
		assert.equal(result.isError, true);
		assert.equal(result.details.cancelled, true);
		assert.equal(result.details.incomplete, true);
		assert.equal(result.details.truncated, true);
		assert.match(result.content[0].text, /Output truncated\. Read the available captured output in the log file below/);
		assert.doesNotMatch(result.content[0].text, /full unfiltered output/);
		assert.ok(result.content[0].text.includes(`Partial output: ${result.details.fullOutputPath} (${result.details.fullOutputLines} lines)`));
		const saved = await readFile(result.details.fullOutputPath, "utf8");
		assert.equal(result.details.fullOutputLines, (saved.match(/\n/g) ?? []).length);
		assert.match(saved, /started/);
	} finally { controller.abort(); await execution; }
}));

// The tests below pin the runner result shape that index.ts renders: which fields
// are always present and which appear only in some situations.
async function runnerFixture(justfile: string, fn: (run: (options?: { grep?: RegExp; tail?: number; signal?: AbortSignal }) => Promise<Awaited<ReturnType<typeof runJust>>>, dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "just-tools-runner-"));
	try {
		await writeFile(join(dir, "justfile"), justfile);
		await fn((options = {}) => runJust(["--justfile", join(dir, "justfile"), "output"], { cwd: dir, outputDir: join(dir, "logs"), ...options }), dir);
	} finally { await rm(dir, { recursive: true, force: true }); }
}

const ALWAYS_PRESENT = ["cancelled", "code", "filterIncomplete", "fullOutputPath", "incomplete", "killed", "stderr", "stdout", "truncated"];
const CONDITIONAL = ["capturePaths", "fullOutputLines", "logError", "matched", "outputUnavailable"];

function assertAlwaysPresent(result: Record<string, unknown>): void {
	assert.deepEqual(ALWAYS_PRESENT.filter((key) => !Object.hasOwn(result, key)), [], "always-present fields");
	for (const key of ["cancelled", "filterIncomplete", "incomplete", "killed", "truncated"]) assert.equal(typeof result[key], "boolean", key);
	assert.equal(typeof result.code, "number");
	assert.equal(typeof result.stdout, "string");
	assert.equal(typeof result.stderr, "string");
	assert.equal(typeof result.fullOutputPath, "string");
}

function presentConditional(result: Record<string, unknown>): string[] {
	return CONDITIONAL.filter((key) => Object.hasOwn(result, key));
}

test("runner result of a plain run has only fullOutputLines among the conditional fields", async () => runnerFixture(`output:
    @echo out; echo err >&2
`, async (run) => {
	const result = await run();
	assertAlwaysPresent(result);
	assert.deepEqual(Object.keys(result).sort(), [...ALWAYS_PRESENT, "fullOutputLines"].sort());
	assert.deepEqual(presentConditional(result), ["fullOutputLines"]);
	assert.equal(result.code, 0);
	assert.equal(result.stdout, "out\n");
	assert.equal(result.stderr, "err\n");
	assert.equal(result.killed, false);
	assert.equal(result.cancelled, false);
	assert.equal(result.truncated, false);
	assert.equal(result.incomplete, false);
	assert.equal(result.filterIncomplete, false);
	assert.equal(result.fullOutputLines, 6);
}));

test("runner result carries matched exactly when a grep pattern is given", async () => runnerFixture(`output:
    @printf 'skip\\nmatch\\n'
`, async (run) => {
	const hit = await run({ grep: /^match$/ });
	assertAlwaysPresent(hit);
	assert.deepEqual(presentConditional(hit), ["fullOutputLines", "matched"]);
	assert.equal(hit.matched, true);
	assert.equal(hit.stdout, "match\n");
	assert.equal(hit.filterIncomplete, false);
	const miss = await run({ grep: /^absent$/ });
	assert.deepEqual(presentConditional(miss), ["fullOutputLines", "matched"]);
	assert.equal(miss.matched, false);
	assert.equal(miss.stdout, "");
	assert.equal(miss.filterIncomplete, false);
	assert.equal(miss.truncated, false);
	assert.equal((await run()).matched, undefined);
}));

test("runner result can be truncated with no grep match", async () => runnerFixture(`output:
    @echo only; for i in $(seq 1 30); do echo "err $i" >&2; done
`, async (run) => {
	const result = await run({ grep: /absent/, tail: 5 });
	assert.equal(result.matched, false);
	assert.equal(result.truncated, true, "stderr was cut to the tail");
	assert.equal(result.stdout, "");
	assert.equal(result.stderr, "err 26\nerr 27\nerr 28\nerr 29\nerr 30\n");
	assert.equal(result.filterIncomplete, false);
	assert.equal(result.incomplete, false);
	assert.deepEqual(presentConditional(result), ["fullOutputLines", "matched"]);
}));

test("runner result of a run cancelled before it starts is cancelled and incomplete but not truncated", async () => runnerFixture(`output:
    @touch ran; echo out
`, async (run, dir) => {
	const controller = new AbortController();
	controller.abort();
	const result = await run({ signal: controller.signal });
	assertAlwaysPresent(result);
	assert.equal(result.cancelled, true);
	assert.equal(result.incomplete, true);
	assert.equal(result.truncated, false);
	assert.equal(result.killed, false);
	assert.equal(result.code, -1);
	assert.equal(result.stdout, "");
	assert.equal(result.stderr, "");
	assert.equal(result.filterIncomplete, false);
	assert.deepEqual(presentConditional(result), ["fullOutputLines"]);
	assert.equal(result.fullOutputLines, 4, "an empty log still has its headers and separators");
	assert.match(await readFile(result.fullOutputPath, "utf8"), /^--- stdout \(0+ bytes\) ---\n\n--- stderr \(0+ bytes\) ---\n\n$/);
	await assert.rejects(stat(join(dir, "ran")), { code: "ENOENT" }, "the recipe never started");
}));

test("runner result of a pre-cancelled run with grep reports the filter as incomplete without matching", async () => runnerFixture(`output:
    @echo out
`, async (run) => {
	const controller = new AbortController();
	controller.abort();
	const result = await run({ grep: /out/, signal: controller.signal });
	assert.equal(result.cancelled, true);
	assert.equal(result.incomplete, true);
	assert.equal(result.matched, false);
	assert.equal(result.filterIncomplete, true);
	assert.equal(result.stdout, "");
	assert.deepEqual(presentConditional(result), ["fullOutputLines", "matched"]);
}));

test("runner result of a run cancelled mid-run with little output is cancelled and incomplete but not truncated", { timeout: 20_000 }, async () => runnerFixture(`output:
    @echo started; touch ready; sleep 30
`, async (run, dir) => {
	const controller = new AbortController();
	const execution = run({ signal: controller.signal });
	try {
		await waitForFile(join(dir, "ready"));
		controller.abort();
		const result = await execution;
		assertAlwaysPresent(result);
		assert.equal(result.cancelled, true);
		assert.equal(result.killed, false, "just handles SIGTERM itself and exits with 128 + 15");
		assert.equal(result.code, 143);
		assert.equal(result.incomplete, true);
		assert.equal(result.truncated, false);
		assert.equal(result.stdout, "started\n");
		assert.deepEqual(presentConditional(result), ["fullOutputLines"]);
	} finally { controller.abort(); await execution; }
}));

test("runner result marks the filter incomplete when a line exceeds the grep limit", async () => runnerFixture(`output:
    @node -e "process.stdout.write('x'.repeat(9 * 1024 * 1024) + '\\\\nneedle\\\\n')"
`, async (run) => {
	const result = await run({ grep: /needle/ });
	assert.equal(result.filterIncomplete, true);
	assert.equal(result.matched, true, "later lines are still matched");
	assert.equal(result.stdout, "needle\n");
	assert.equal(result.incomplete, false, "the process output itself is complete");
	assert.deepEqual(presentConditional(result), ["fullOutputLines", "matched"]);
}));

test("runner result reports captures and a log error when the log path is denied", { skip: typeof process.getuid === "function" && process.getuid() === 0 }, async () => runnerFixture(`output:
    @echo needle; chmod 500 logs
`, async (run, dir) => {
	try {
		const result = await run({ grep: /needle/ });
		assertAlwaysPresent(result);
		assert.deepEqual(presentConditional(result), ["capturePaths", "logError", "matched"]);
		assert.equal(result.incomplete, true);
		assert.equal(result.filterIncomplete, true, "a failed log finalization also marks the filter incomplete");
		assert.equal(result.matched, true);
		assert.equal(result.fullOutputLines, undefined);
		assert.equal(result.outputUnavailable, undefined);
		assert.match(result.logError!, /^Log finalization failed: /);
		assert.equal(result.capturePaths!.length, 2, "no log was linked into place");
		assert.deepEqual(result.capturePaths!.map((path) => path.slice(path.lastIndexOf("/") + 1)), ["stdout", "stderr"]);
		assert.ok(result.capturePaths![0].startsWith(join(dir, "logs", ".capture-")));
		assert.match(await readFile(result.capturePaths![0], "utf8"), /needle/);
	} finally { await chmod(join(dir, "logs"), 0o700); }
}));

test("runner result marks output unavailable when the output directory disappears", { skip: process.platform !== "linux" }, async () => runnerFixture(`output:
    @echo out; rm -rf logs
`, async (run) => {
	const result = await run();
	assertAlwaysPresent(result);
	assert.deepEqual(presentConditional(result), ["logError", "outputUnavailable"]);
	assert.equal(result.outputUnavailable, true);
	assert.equal(result.incomplete, true);
	assert.equal(result.truncated, false);
	assert.equal(result.fullOutputLines, undefined);
	assert.equal(result.capturePaths, undefined);
	assert.match(result.logError!, /Output directory was removed; its files are unavailable by path/);
}));

test("rendered text of a plain run, a grep with no match, and a filter warning is exact", async () => {
	await fixture(`output:
    @echo out; echo err >&2
`, async (tool) => {
		const plain = await tool.execute("id", {});
		assert.equal(plain.content[0].text, `Exit code: 0; cancelled: false; killed: false; truncated: false.\nstdout:\nout\n\nstderr:\nerr\n\nFull output: ${plain.details.fullOutputPath} (6 lines)`);
		assert.deepEqual(plain.details, { exitCode: 0, cancelled: false, killed: false, truncated: false, fullOutputPath: plain.details.fullOutputPath, fullOutputLines: 6, incomplete: false, filterIncomplete: false, logError: undefined, capturePaths: undefined, outputUnavailable: undefined });
		const miss = await tool.execute("id", { just_options: { grep: "absent" } });
		assert.equal(miss.content[0].text, `Exit code: 0; cancelled: false; killed: false; truncated: false.\nstdout:\n[No matches.]\nstderr:\nerr\n\nFull output: ${miss.details.fullOutputPath} (6 lines)`);
	});
	await fixture(`output:
    @node -e "process.stdout.write('x'.repeat(9 * 1024 * 1024) + '\\\\nneedle\\\\n')"
`, async (tool) => {
		const result = await tool.execute("id", { just_options: { grep: "needle" } });
		assert.equal(result.isError, false);
		assert.equal(result.content[0].text, `Exit code: 0; cancelled: false; killed: false; truncated: false.\nstdout:\nneedle\n\n[Warning: grep filtering is incomplete; matching lines may be omitted (a line exceeded the limit, matching timed out, or capture was incomplete).]\nstderr:\n\nFull output: ${result.details.fullOutputPath} (${result.details.fullOutputLines} lines)`);
	});
});

test("runner result of a run cancelled mid-run skips the grep filter and reports it incomplete", { timeout: 20_000 }, async () => runnerFixture(`output:
    @echo needle; touch ready; sleep 30
`, async (run, dir) => {
	const controller = new AbortController();
	const execution = run({ grep: /needle/, signal: controller.signal });
	try {
		await waitForFile(join(dir, "ready"));
		controller.abort();
		const result = await execution;
		assert.equal(result.cancelled, true);
		assert.equal(result.incomplete, true);
		assert.equal(result.filterIncomplete, true);
		assert.equal(result.matched, false, "the log holds needle, but filtering was skipped because the signal was already aborted");
		assert.equal(result.stdout, "");
		assert.match(await readFile(result.fullOutputPath, "utf8"), /needle/);
	} finally { controller.abort(); await execution; }
}));
