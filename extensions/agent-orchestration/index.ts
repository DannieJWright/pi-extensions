#!/usr/bin/env node
// Pi extension for the agent-orchestration selection tools. The workflow lives in skills/agent-orchestration/SKILL.md; the two query tools
// answer which model row a query resolves to, at what thinking level and parallel ceiling. Core logic stays in the modules this file imports so it is testable
// without a Pi session. Those two resolve only: they never dispatch work or track children, and unlike orchestrate_check they refuse with
// the problem list instead of reporting it as data.

import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUnsafe } from "typebox";
import { prepareJsonArguments } from "../../lib/args.ts";
import { toolSchema } from "../../lib/schema.ts";
import { THINKING_VOCABULARY } from "./constants.ts";
import { type LoadContext } from "./load.ts";
import { checkConfig } from "./validate.ts";
import { buildComplexityResponse, buildProviderResponse, checkQueryLabels, type ComplexityQueryInput, type ProviderQueryInput } from "./results.ts";
import { buildCheckResponse } from "./check-report.ts";
import { toolError, toolReply } from "../../lib/tool-reply.ts";
import { isObject } from "../../lib/objects.ts";

const PROVIDERS_TOOL = "orchestrate_providers";
const COMPLEXITIES_TOOL = "orchestrate_complexities";
const CHECK_TOOL = "orchestrate_check";

// These schemas decide presence and declared type. Label content belongs to checkQueryLabels, which runs after this gate and before anything is
// scored, so a label that is empty after trimming or shared by two queries reaches that function rather than being decided here. A node typed
// string cannot refuse a scalar, because Pi validates tool arguments through a coercing validator, so the type half of the same rule is decided
// by requireStringLabels at the argument stage. Value vocabularies are referenced through the constants constants.ts exports, never copied, and no
// signal field is required: a query with no signal is allowed because the default chain answers it.
const LABEL = { type: "string", minLength: 1, description: "What the query asks for. It identifies the query and is echoed back unchanged; it is not scored. Put the terms that should score in tags. A label that is empty after trimming is refused, and two queries cannot share one." };
const TAGS = { type: "array", items: { type: "string" }, description: "Single-word terms scored against the candidate's tags, taken from the configured tag inventory (orchestrate_check reports it). Prose left in the label does not score. An omitted or empty list means the query has no tag signal." };
const THINKING_LEVEL = { enum: [...THINKING_VOCABULARY], description: "Thinking level for the result. Omitted leaves the decision to the fill order." };
const PARALLEL_CEILING = { anyOf: [{ type: "integer", const: -1 }, { type: "integer", minimum: 1 }], description: "Parallel ceiling, where -1 means unlimited. Omitted leaves the decision to the fill order." };

const PROVIDER_QUERY = {
	type: "object",
	properties: {
		label: LABEL,
		provider: { type: "string", minLength: 1, description: "Provider name matched against providers.<name>." },
		model: { type: "string", minLength: 1, description: "Model id matched against models.<id> under the matched provider." },
		tags: TAGS,
		thinking: THINKING_LEVEL,
		parallel: PARALLEL_CEILING,
	},
	required: ["label"],
	additionalProperties: false,
};

const COMPLEXITY_QUERY = {
	type: "object",
	properties: {
		label: LABEL,
		role: { type: "string", minLength: 1, description: "Role entry inside the matched complexity, or its defaults when that complexity names no such role." },
		complexity: { type: "string", minLength: 1, description: "Complexity name matched against complexities.<name>." },
		tags: TAGS,
		thinking: THINKING_LEVEL,
		parallel: PARALLEL_CEILING,
	},
	required: ["label", "role"],
	additionalProperties: false,
};

const PROVIDERS_PARAMS = toolSchema<{ queries: QueryArguments<ProviderQueryInput>[] }>({
	type: "object",
	properties: { queries: { type: "array", items: PROVIDER_QUERY, description: "One entry per query, answered in request order with ids q1, q2, ... in that order." } },
	required: ["queries"],
	additionalProperties: false,
});

const COMPLEXITIES_PARAMS = toolSchema<{ queries: QueryArguments<ComplexityQueryInput>[] }>({
	type: "object",
	properties: { queries: { type: "array", items: COMPLEXITY_QUERY, description: "One entry per query, answered in request order with ids q1, q2, ... in that order." } },
	required: ["queries"],
	additionalProperties: false,
});

/* Nothing is accepted here, not even an optional path override or a detail level: the diagnostic reads the same resolved config the other two
   would, so an argument could only make it disagree with them. */
const CHECK_PARAMS = toolSchema<Record<string, never>>({ type: "object", properties: {}, additionalProperties: false });

// The config is read through the documented resolution order from the session root and the user's Pi home, so neither tool takes a path.
function callContext(ctx: ExtensionContext): LoadContext {
	return { cwd: ctx.cwd, home: homedir(), env: process.env };
}

/* Arguments reach here already validated against the strict schema, so every field present has its declared type. Only absence needs deciding: an omitted optional field stays absent because that is what makes a query have no signal for it, while tags is read as an empty list, which is how the response builders see no tag signal. */
// The schema allows tags to be omitted, so the arguments type marks it optional where the query inputs require it.
type QueryArguments<Q extends { tags: readonly string[] }> = Omit<Q, "tags"> & { tags?: readonly string[] };

function readQueries<Q extends { tags?: readonly string[] }>(queries: readonly Q[]): (Q & { tags: readonly string[] })[] {
	return queries.map((query) => ({ ...query, tags: query.tags ?? [] }));
}

// Both tools refuse with the problem list unchanged, one line per problem, before anything is scored, and do nothing when there is no problem
// to report. The gate runs first, so a call with both a bad value and a duplicate label reports only the config problems.
function refuse(problems: readonly string[]): void {
	if (problems.length > 0) throw new Error(problems.join("\n"));
}

/* Presence stays the schema's decision, so only a label the caller actually sent can be refused here: a number, boolean or bigint arrives as
   String(value) once Pi's coercing validator has run, which is why this reads the arguments before that validator. JSON-encoded text is decoded
   first because it can carry a scalar too, but its validity check goes through the same coercing validator, so on that path the original type is
   already gone and the handler sees the converted string. Label content still belongs to checkQueryLabels, which runs after the config gate. An
   error thrown from an argument hook reaches the caller as its message unchanged, without the tool-name prefix the handlers add. */
function requireStringLabels<Params>(params: TUnsafe<Params>, args: unknown): Params {
	const prepared: unknown = prepareJsonArguments(params, args);
	if (!isObject(prepared)) return prepared as Params;
	const problems: string[] = [];
	(Array.isArray(prepared.queries) ? prepared.queries : []).forEach((query, index) => {
		if (isObject(query) && "label" in query && typeof query.label !== "string") problems.push(`queries[${index}].label must be a string`);
	});
	refuse(problems);
	return prepared as Params;
}

export default function agentOrchestration(pi: ExtensionAPI): void {
	pi.registerTool({
		name: PROVIDERS_TOOL,
		label: "Agent orchestration providers",
		description: `Tooling for agent-orchestration skill. Used to determine what LLMs and providers to use when spawning subagents. Each query scores its explicit 
		name fields and its single-word tags, while labels are an identifier only. Rows at or above the scoring threshold are reported 
		with a thinking level and parallel ceiling based on the query. Use it to choose what models to use when dispatching subagents. 
		It resolves only, never dispatches or tracks work, and refuses with the problem list when the config is invalid. 
		Always invoke the associated the associated agent-orchestration skill before using these tools`,
		parameters: PROVIDERS_PARAMS,
		prepareArguments: (args) => requireStringLabels(PROVIDERS_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const gate = checkConfig(callContext(ctx));
				refuse(gate.problems);
				const queries = readQueries(params.queries);
				refuse(checkQueryLabels(queries.map((query) => query.label)));
				return toolReply(JSON.stringify(buildProviderResponse(gate.merged, queries, gate.scoring), null, 2));
			} catch (error) {
				return toolError(PROVIDERS_TOOL, error);
			}
		},
	});

	pi.registerTool({
		name: COMPLEXITIES_TOOL,
		label: "Agent orchestration complexities",
		description: `Resolve complexity entries for a set of queries against the merged agent-orchestration config: each query scores its explicit complexity name field and its single-word tags, since the label is an identifier only, and the entries at or above the threshold are reported through their role entry with the thinking level and parallel ceiling the fill order supplies. Use it to choose what to dispatch. It resolves only, never dispatches or tracks work, and refuses with the problem list when the config is invalid.`,
		parameters: COMPLEXITIES_PARAMS,
		prepareArguments: (args) => requireStringLabels(COMPLEXITIES_PARAMS, args),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const gate = checkConfig(callContext(ctx));
				refuse(gate.problems);
				const queries = readQueries(params.queries);
				refuse(checkQueryLabels(queries.map((query) => query.label)));
				return toolReply(JSON.stringify(buildComplexityResponse(gate.merged, queries, gate.scoring), null, 2));
			} catch (error) {
				return toolError(COMPLEXITIES_TOOL, error);
			}
		},
	});

	/* Read-only diagnostic: the same gate, reported as data rather than refused, plus the flat inventory of names, tags and roles the caller needs
	   before it can build a query. There is no argument to read and nothing to score, so no label rule runs here either. */
	pi.registerTool({
		name: CHECK_TOOL,
		label: "Agent orchestration check",
		description: `Read the merged agent-orchestration config without scoring anything: which files were read from each root, the effective threshold, cap, weights and top-level defaults as they resolve, and the sorted unique inventory of provider and model names, complexity names, role entries and tags. Takes no arguments. Use it at the start of an orchestration when roles or tags are unknown, so the inventory comes from the config instead of being guessed. Reports problems as ok: false with the same lines the other tools would refuse with.`,
		parameters: CHECK_PARAMS,
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const gate = checkConfig(callContext(ctx));
			return toolReply(JSON.stringify(buildCheckResponse(gate), null, 2));
		},
	});
}
