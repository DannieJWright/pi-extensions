import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolSchema } from "../../lib/schema.ts";
import { prepareJsonArguments } from "../../lib/args.ts";
import { inspectGit } from "./git.ts";

const paths = { type: "array", items: { type: "string" }, maxItems: 100, description: "Literal paths relative to dir when it is given, otherwise to the session working directory; no Git pathspec magic." };
const ref = { type: "string", description: "Simple commit hash, branch, or tag name (no revision operators)." };
// Shared optional run directory. inspectGit refuses a value that resolves outside the session working directory, so the schema only bounds its length.
const dir = { type: "string", maxLength: 4096, description: "Directory to run in. Absolute, or relative to the session working directory. Must exist, be a directory, and resolve inside the session working directory. Defaults to the session working directory." };
const definitions = [
	{ kind: "diff", description: "Inspects unstaged, staged, or committed range changes in a git repository. Use when you need to review git diffs before committing or reviewing code. Do not use for inspecting commit history or status (use git_r_log or git_r_status instead).", properties: { mode: { type: "string", enum: ["unstaged", "staged", "range"], description: "Defaults to unstaged; range requires from and to." }, from: ref, to: ref, paths, dir }, required: [] },
	{ kind: "status", description: "Inspects branch, index, working-tree and untracked status in a git repository. Use when you need to check current git state before committing or reviewing changes. Do not use for inspecting diffs or commit history (use git_r_diff or git_r_log instead).", properties: { dir }, required: [] },
	{ kind: "log", description: "Inspects bounded commit history in a git repository. Use when you need to review recent commits or find specific commits. Do not use for inspecting diffs or current status (use git_r_diff or git_r_status instead).", properties: { ref, limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum commits, default 20." }, paths, dir }, required: [] },
	{ kind: "show", description: "Inspects one commit and its changes in a git repository. Use when you need to review a specific commit's details and diffs. Do not use for inspecting commit history or current status (use git_r_log or git_r_status instead).", properties: { ref, paths, dir }, required: ["ref"] },
] as const;

export default function gitTools(pi: ExtensionAPI): void {
	for (const definition of definitions) {
		const parameters = toolSchema<Record<string, unknown>>({ type: "object", properties: definition.properties, required: definition.required, additionalProperties: false });
		pi.registerTool({
			name: `git_r_${definition.kind}`, label: `Git ${definition.kind}`, description: `${definition.description} Runs in dir when it is given, otherwise the session working directory, with bounded output and runtime.`,
			parameters,
			prepareArguments: (args) => prepareJsonArguments(parameters, args),
			async execute(_id, args, signal, _onUpdate, ctx) { return inspectGit(definition.kind, args, { cwd: ctx.cwd, signal }); },
		});
	}
}
