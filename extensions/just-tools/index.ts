import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TUnsafe } from "typebox";
import { toolSchema } from "../../lib/schema.ts";
import { argvFor, optionsName, schemaFor } from "./arguments.ts";
import { collectRecipes, mergeConfig, parseRecipeFilter, selectRecipes, toolName, type Config, type Recipe } from "./recipes.ts";
import { errorCode, errorMessage } from "../../lib/errors.ts";
import type { RunJustResult } from "./runner.ts";

// The arguments are checked by the handler below, so they stay opaque here.
type JustArguments = Record<string, unknown>;

const JUSTFILE_NAMES = ["justfile", "Justfile", ".justfile", ".Justfile"];
// Maximum length of a grep pattern in the just_options.grep option.
const GREP_PATTERN_MAX_LENGTH = 65536;
// Max buffer sizes for the just --json and just --summary invocations.
const JUST_JSON_MAX_BUFFER = 8 * 1024 * 1024;
const JUST_SUMMARY_MAX_BUFFER = 1024 * 1024;

function safeText(value: string): string {
	return stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

const RUN_OPTION_KEYS = ["grep", "show", "tail"];

// Takes the option object out of the tool arguments and checks that it is an object.
function takeOptions(args: unknown, optionKey: string): { input: JustArguments; opts: Record<string, unknown> } {
	if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected an argument object");
	const input = { ...args } as JustArguments;
	const options = Object.hasOwn(input, optionKey) ? input[optionKey] : {};
	delete input[optionKey];
	if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error(`${optionKey} must be an object`);
	return { input, opts: options as Record<string, unknown> };
}

// Refuses unknown option names and option values of the wrong type.
function checkOptionTypes(opts: Record<string, unknown>, optionKey: string): void {
	for (const key of Object.keys(opts)) if (!RUN_OPTION_KEYS.includes(key)) throw new Error(`Unknown ${optionKey} option ${key}`);
	if (opts.show !== undefined && typeof opts.show !== "boolean") throw new Error(`${optionKey}.show must be a boolean`);
	if (opts.grep !== undefined && typeof opts.grep !== "string") throw new Error(`${optionKey}.grep must be a string`);
	if (opts.tail !== undefined && !Number.isSafeInteger(opts.tail)) throw new Error(`${optionKey}.tail must be a safe integer`);
}

// Compiles the grep option, or returns undefined when no grep was given.
function compileGrep(grep: unknown): RegExp | undefined {
	if (typeof grep !== "string") return undefined;
	if (grep.length > GREP_PATTERN_MAX_LENGTH) throw new Error(`grep regular expression exceeds ${GREP_PATTERN_MAX_LENGTH} characters`);
	try { return new RegExp(grep); }
	catch (error) { throw new Error(`Invalid grep regular expression: ${errorMessage(error)}`, { cause: error }); }
}

// Splits a tool call into the recipe arguments and the validated run options.
// A tail of zero or below means "no tail": the start of each stream is shown.
function parseRunOptions(args: unknown, optionKey: string): { input: JustArguments; pattern: RegExp | undefined; show: boolean; tail: number | undefined } {
	const { input, opts } = takeOptions(args, optionKey);
	checkOptionTypes(opts, optionKey);
	const requestedTail = (opts.tail as number | undefined) ?? 25;
	const tail = requestedTail > 0 ? requestedTail : undefined;
	return { input, pattern: compileGrep(opts.grep), show: opts.show === true, tail };
}

// Builds the log status line for renderResult.
function buildLogStatus(result: RunJustResult): string {
	if (result.outputUnavailable) return "Output files are unavailable.";
	if (result.capturePaths) return `Log finalization failed. Recoverable captures: ${result.capturePaths.join(", ")}`;
	const outputLabel = result.incomplete ? "Partial output" : "Full output";
	const lineCount = result.fullOutputLines === undefined ? "line count unavailable" : `${result.fullOutputLines} lines`;
	return `${outputLabel}: ${result.fullOutputPath} (${lineCount})`;
}

// Builds the truncation notice for renderResult.
function buildTruncationNotice(result: RunJustResult): string {
	if (!result.truncated) return "";
	if (result.outputUnavailable) return "\n[Output truncated. The saved output files are unavailable.]";
	if (result.capturePaths) return "\n[Output truncated. Read the available captured output in the files listed below.]";
	const outputLabel = result.incomplete ? "available captured" : "full unfiltered";
	return `\n[Output truncated. Read the ${outputLabel} output in the log file below.]`;
}

// Turns a runner result into the tool result. The grep pattern is needed to tell
// "no matches" from "no filter".
function renderResult(result: RunJustResult, pattern: RegExp | undefined) {
	const status = `Exit code: ${result.code}; cancelled: ${result.cancelled}; killed: ${result.killed}; truncated: ${result.truncated}.`;
	const noMatch = pattern && !result.matched && !result.filterIncomplete ? `[No matches${result.incomplete ? "; process output may be incomplete" : ""}.]` : "";
	const filterWarning = result.filterIncomplete ? "\n[Warning: grep filtering is incomplete; matching lines may be omitted (a line exceeded the limit, matching timed out, or capture was incomplete).]" : "";
	const logStatus = buildLogStatus(result);
	const truncationNotice = buildTruncationNotice(result);
	const logWarning = result.logError ? `\n[Warning: ${result.logError}]` : "";
	return {
		content: [{ type: "text" as const, text: safeText(`${status}\nstdout:\n${result.stdout}${noMatch}${filterWarning}\nstderr:\n${result.stderr}${truncationNotice}\n${logStatus}${logWarning}`) }],
		details: { exitCode: result.code, cancelled: result.cancelled, killed: result.killed, truncated: result.truncated, fullOutputPath: result.capturePaths || result.outputUnavailable ? undefined : result.fullOutputPath, fullOutputLines: result.fullOutputLines, incomplete: result.incomplete, filterIncomplete: result.filterIncomplete, logError: result.logError, capturePaths: result.capturePaths, outputUnavailable: result.outputUnavailable },
		isError: result.code !== 0 || result.cancelled || result.killed || result.incomplete,
	};
}

async function findJustfile(cwd: string): Promise<string | undefined> {
	for (const name of JUSTFILE_NAMES) {
		const path = join(cwd, name);
		try {
			if ((await stat(path)).isFile()) return path;
		} catch (error) {
			if (errorCode(error) !== "ENOENT") throw error;
		}
	}
	return undefined;
}

// Builds an error for a failed just --json or just --summary invocation.
function buildExecError(name: string, result: { code: number; killed: boolean; truncated: boolean; stderr: string }): Error {
	const truncated = result.truncated ? " (output exceeded limit)" : "";
	const detail = result.stderr || `exit ${result.code}`;
	return new Error(`just ${name} failed${truncated}: ${detail}`);
}

// Reads one recipe filter config file; a missing file is an empty config.
async function readConfig(path: string): Promise<Config> {
	try {
		return parseRecipeFilter(await readFile(path, "utf8"), path);
	} catch (error) {
		if (errorCode(error) === "ENOENT") return {};
		throw error;
	}
}

// Runs just with one introspection flag and returns its stdout.
async function execJust(pi: ExtensionAPI, cwd: string, justfile: string, flag: string, maxBuffer: number): Promise<string> {
	const result = await pi.exec("just", ["--justfile", justfile, flag], { cwd, maxBuffer });
	if (result.code !== 0 || result.killed || result.truncated) throw buildExecError(flag, result);
	return result.stdout;
}

// Lists the recipes that pass the global and local filter configs.
async function loadRecipes(pi: ExtensionAPI, cwd: string, justfile: string): Promise<Recipe[]> {
	const globalConfigPath = join(homedir(), ".pi", "just-tools.jsonc");
	const localConfigPath = join(cwd, ".pi", "just-tools.jsonc");
	const config = mergeConfig(await readConfig(globalConfigPath), await readConfig(localConfigPath));
	const metadata = await execJust(pi, cwd, justfile, "--json", JUST_JSON_MAX_BUFFER);
	const summary = await execJust(pi, cwd, justfile, "--summary", JUST_SUMMARY_MAX_BUFFER);
	const publicNames = new Set(summary.trim().split(/\s+/).filter(Boolean));
	return selectRecipes(collectRecipes(JSON.parse(metadata), publicNames), config);
}

// Gives each recipe a tool name and refuses duplicates and names already registered.
function defineTools(pi: ExtensionAPI, recipes: Recipe[]) {
	const existing = new Set(pi.getAllTools().map((tool) => tool.name));
	const names = new Map<string, string>();
	return recipes.map((recipe) => {
		const name = toolName(recipe.path);
		const previous = names.get(name);
		if (previous !== undefined) throw new Error(`Tool name conflict: ${name} (${previous}, ${recipe.path})`);
		if (existing.has(name)) throw new Error(`Tool name conflict: ${name} (${recipe.path}; already registered)`);
		names.set(name, recipe.path);
		return { recipe, name, parameters: schemaFor(recipe) };
	});
}

// Runs one recipe for a tool call and turns every failure into an error result.
async function executeRecipe(args: unknown, signal: AbortSignal | undefined, tool: { recipe: Recipe; optionKey: string; cwd: string; justfile: string; outputDir?: string }) {
	try {
		const { input, pattern, show, tail } = parseRunOptions(args, tool.optionKey);
		const argv = argvFor(tool.justfile, tool.recipe, input, show);
		if (signal?.aborted) return { content: [{ type: "text" as const, text: "Cancelled before execution." }], details: { cancelled: true }, isError: true };
		const { runJust } = await import("./runner.ts");
		return renderResult(await runJust(argv, { cwd: tool.cwd, signal, grep: pattern, tail, outputDir: tool.outputDir }), pattern);
	} catch (error) {
		const message = errorMessage(error);
		const cancelled = !!signal?.aborted;
		return { content: [{ type: "text" as const, text: safeText(`${cancelled ? "Cancelled" : "Could not run"} ${tool.recipe.path}: ${message}`) }], details: { cancelled }, isError: true };
	}
}

export default function justTools(pi: ExtensionAPI, settings: { outputDir?: string } = {}): void {
	pi.on("session_start", async (_event, ctx) => {
		const cwd = resolve(ctx.cwd);
		const warn = (message: string) => ctx.ui.notify(`just-tools: ${message}`, "warning");
		try {
			const justfile = await findJustfile(cwd);
			if (!justfile) return;
			const definitions = defineTools(pi, await loadRecipes(pi, cwd, justfile));
			for (const { recipe, name, parameters } of definitions) {
				const optionKey = optionsName(recipe);
				pi.registerTool<TUnsafe<JustArguments>, Record<string, unknown>>({
					name,
					label: `just ${recipe.path}`,
					description: `Run just recipe ${recipe.path} in ${cwd}. ${recipe.doc ?? ""} Use ${optionKey}.grep for a focused stdout filter. ${optionKey}.tail defaults to 25 lines per stream; set it to 0 or a negative integer to return the start instead. Use ${optionKey}.show to show the current recipe instead of running it. Full unfiltered stdout and stderr are saved to a file whose path is returned. Runs outside the bash sandbox; parsing the justfile can evaluate expressions even when showing. Each displayed stream is limited to 24 KiB and 1,000 lines.`,
					parameters: toolSchema<JustArguments>(parameters),
					async execute(_id, args, signal) {
						return executeRecipe(args, signal, { recipe, optionKey, cwd, justfile, outputDir: settings.outputDir });
					},
				});
			}
		} catch (error) {
			warn(errorMessage(error));
		}
	});
}
