// Config file discovery and parsing. Nothing here reads os.homedir() or process.env directly; index.ts and
// check.ts supply { cwd, home, env } once, at the edge. The types a parsed file carries (ConfigSource,
// ParsedDocument) are owned here because the loader produces them; merge.ts and later modules consume them.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentDirectory } from "../../lib/agent-dir.ts";
import { errorMessage } from "../../lib/errors.ts";
import { parseYaml } from "../../lib/yaml.ts";

/** Config file base name at every root. `.yml` is accepted too; when both exist at one root `.yaml` wins. */
export const CONFIG_BASENAME = "agent-orchestration";

/** When this variable names a file, that file is the whole config and no root is read. A relative path resolves from the injected cwd. */
export const ENV_PATH_NAME = "PI_AGENT_ORCHESTRATION_PATH";

/** Root values reported in sources, highest priority first. */
export type SourceRoot = "workspace" | "pi" | "agent";

/** A source entry names either a root or the env var that replaced every root. */
export type SourceEntryRoot = SourceRoot | typeof ENV_PATH_NAME;

/** Everything the loader needs from the process, supplied once by the caller at the edge. */
export interface LoadContext {
	cwd: string;
	home: string;
	env: Record<string, string | undefined>;
}

export type SourceStatus = "read" | "absent" | "unreadable" | "unparseable";

export interface ConfigSource {
	root: SourceEntryRoot;
	path: string;
	/** What happened to the file. Callers decide on this, not on the reason text. */
	status: SourceStatus;
	/** True only when the file's contents were parsed into documents; the same as status `read`. */
	read: boolean;
	/** Why the file did not contribute: absent, unreadable, or unparseable. Empty when it was read. */
	reason: string;
}

export interface ParsedDocument {
	source: ConfigSource;
	values: Record<string, unknown>;
}

export interface LoadResult {
	ok: boolean;
	problems: string[];
	warnings: string[];
	/** One entry per root in priority order, or the single entry naming the env var when it is set. */
	sources: ConfigSource[];
	/** The files actually parsed, in the same priority order. Merging reads them highest priority first. */
	documents: ParsedDocument[];
}

/** Roots in priority order, highest first. */
function rootsInPriorityOrder(context: LoadContext): { root: SourceRoot; dir: string }[] {
	return [
		{ root: "workspace", dir: join(context.cwd, ".agents") },
		{ root: "pi", dir: agentDirectory(context.home) },
		{ root: "agent", dir: join(context.home, ".agents", "configs") },
	];
}

/** `.yaml` wins when both spellings are present; the ignored file is returned so the caller can warn about it. */
function pickFile(dir: string): { path: string; ignored?: string } | null {
	const yaml = join(dir, `${CONFIG_BASENAME}.yaml`);
	const yml = join(dir, `${CONFIG_BASENAME}.yml`);
	if (existsSync(yaml)) return existsSync(yml) ? { path: yaml, ignored: yml } : { path: yaml };
	if (existsSync(yml)) return { path: yml };
	return null;
}

/** The file ENV_PATH_NAME names, resolved from the injected cwd, or undefined when the variable is unset or empty. */
export function envConfigPath(context: LoadContext): string | undefined {
	const envPath = context.env[ENV_PATH_NAME];
	return envPath ? resolve(context.cwd, envPath) : undefined;
}

/** Read and parse one file into `result`, recording its status on `source`. A parse failure names the file and its line number. */
function recordRead(result: LoadResult, source: ConfigSource, namedByEnv: boolean): void {
	let text: string;
	try {
		text = readFileSync(source.path, "utf8");
	} catch (error) {
		// Only a file the user named by name is a problem; an unreadable root stays a report entry.
		source.status = "unreadable";
		source.reason = `could not be read: ${errorMessage(error)}`;
		if (namedByEnv) result.problems.push(`${source.path}: ${source.reason}`);
		else result.warnings.push(`${source.root} root file ${source.path} could not be read, so its settings are not part of this result`);
		return;
	}
	let values: Record<string, unknown>;
	try {
		values = parseYaml(text);
	} catch (error) {
		const detail = errorMessage(error);
		source.status = "unparseable";
		source.reason = `could not be parsed: ${detail}`;
		result.problems.push(`${source.path}: ${detail}`);
		return;
	}
	source.status = "read";
	source.read = true;
	source.reason = "";
	result.documents.push({ source, values });
}

function emptyLoadResult(): LoadResult {
	return { ok: false, problems: [], warnings: [], sources: [], documents: [] };
}

/** Read one file the caller named: it is the whole config and no root is consulted. A failure to read or parse it is a problem, because that exact file was asked for. */
export function loadNamedFile(path: string): LoadResult {
	const result = emptyLoadResult();
	const source: ConfigSource = { root: ENV_PATH_NAME, path, read: false, status: "absent", reason: "file not present" };
	result.sources.push(source);
	recordRead(result, source, true);
	result.ok = result.problems.length === 0;
	return result;
}

export function loadConfigFiles(context: LoadContext): LoadResult {
	const result = emptyLoadResult();
	const envPath = envConfigPath(context);
	if (envPath) return loadNamedFile(envPath);
	for (const { root, dir } of rootsInPriorityOrder(context)) {
		const source: ConfigSource = { root, path: join(dir, `${CONFIG_BASENAME}.yaml`), read: false, status: "absent", reason: "file not present" };
		result.sources.push(source);
		const chosen = pickFile(dir);
		if (!chosen) continue;
		source.path = chosen.path;
		if (chosen.ignored) result.warnings.push(`${root} root used ${source.path}, ignored ${chosen.ignored}`);
		recordRead(result, source, false);
	}
	result.ok = result.problems.length === 0;
	return result;
}
