// The response shape both query tools return. Per-query status belongs on the query echo entry rather than at the top
// level or on a row, because one call can carry several queries: each entry carries best_score, tie and notes, and only
// a row sharing the top score carries tie itself. Presence and type belong to the tool schema; this module owns content:
// label text, which candidates pass the threshold, the cap, ties and the no-signal exception. Identity and attribute
// fill come from resolve.ts, and the gate (validate.ts) runs before anything is scored.

import { MODELS_SEGMENT, type ThinkingLevelName } from "./constants.ts";
import type { MergedConfig } from "./merge.ts";
import { candidateIdentity, entryIn, resolveComplexityRow, resolveProviderRow, type ResolvedRow } from "./resolve.ts";
import { scoreComplexityRows, scoreProviderRows, type ComplexityQuerySignals, type ProviderQuerySignals, type ScoredComplexityRow } from "./score.ts";
import { comparable, nameMatches } from "./terms.ts";
import type { EffectiveScoring } from "./validate.ts";

/** A providers query as the tool receives it: the required label plus the signals the scoring engine reads. */
export interface ProviderQueryInput extends ProviderQuerySignals {
	label: string;
}

/** A complexities query as the tool receives it: the required label plus the signals the engine reads and the role that selects an entry afterwards. */
export interface ComplexityQueryInput extends ComplexityQuerySignals {
	label: string;
}

/** What every query tool reports under effective_config: the threshold and the cap as they resolve, not as written in a file. */
export interface EffectiveConfigReport {
	threshold: number;
	result_cap: number;
}

/** One query echoed back in request order with its positional id (`q1`, `q2`, ...). The label is echoed unchanged and the name fields as written, null where absent; a complexities echo carries `role` where a providers echo carries provider and model. */
export interface QueryEchoEntry {
	id: string;
	label: string;
	tags: readonly string[];
	best_score: number;
	tie: boolean;
	notes: string[];
	provider?: string | null;
	model?: string | null;
	role?: string;
}

/** One result row keyed by its query id. Per-query status lives on the echo entry, never on a row; `tie` appears only on a row sharing the top score, and `role` and `complexity` are set by the complexities builder alone. */
export interface ResultRow {
	queryId: string;
	label: string;
	provider: string | null;
	model: string | null;
	thinking: ThinkingLevelName | null;
	parallel: number | null;
	score: number;
	truncated: boolean;
	source_layer: string;
	field_layers: Record<string, string>;
	tie?: true;
	role?: string;
	complexity?: string | null;
}

/** One call's response: echoes in request order, effective_config as it resolves, and every row in reported order. Rows for several queries follow each other in the order the caller listed the queries, so results stay grouped per query. */
export interface ToolResponse {
	queries: QueryEchoEntry[];
	effective_config: EffectiveConfigReport;
	results: ResultRow[];
}

/** Refuse any label that is not a non-empty string after trimming, and any label shared by two queries, with a line naming both positions. Labels compare exactly as written because they are echoed unchanged. */
export function checkQueryLabels(labels: readonly unknown[]): string[] {
	const problems: string[] = [];
	const firstSeen = new Map<string, number>();
	labels.forEach((label, index) => {
		if (typeof label !== "string" || label.trim() === "") {
			problems.push(`queries[${index}].label must be a non-empty string after trimming`);
			return;
		}
		const first = firstSeen.get(label);
		if (first === undefined) {
			firstSeen.set(label, index);
			return;
		}
		problems.push(`queries[${index}].label duplicates queries[${first}] ("${label}")`);
	});
	return problems;
}

/** What effective_config reports is what the engine uses, which is why this reads the resolved scoring rather than a document. */
function reportEffectiveConfig(scoring: EffectiveScoring): EffectiveConfigReport {
	return { threshold: scoring.threshold, result_cap: scoring.result_cap };
}

/** A query has no signal when its tags are empty and no name field was given; that case requests the default and is decided before scoring. Terms dropped by normalisation do not make an empty array empty. */
function hasNoSignals(tags: readonly string[], namedFields: readonly (string | null | undefined)[]): boolean {
	return tags.length === 0 && namedFields.every((field) => field === undefined || field === "");
}

/** Candidates at or above the inclusive threshold, highest score first, equal scores in config order. The whole passing set comes back even when the cap cuts it, because tie reporting covers candidates the cap removes. */
function passingInReportedOrder<T extends { score: number }>(candidates: readonly T[], threshold: number): T[] {
	return candidates.filter((candidate) => candidate.score >= threshold).sort((a, b) => b.score - a.score);
}

/** What one query reports about itself: everything observed plus the rows within the cap. `closest` is the best candidate seen whether or not it passed; top_score and tied_count describe the passing set before the cap. */
interface PassingSelection<T> {
	best_score: number;
	closest: T | undefined;
	emitted: T[];
	truncated: boolean;
	tie: boolean;
	top_score: number;
	tied_count: number;
}

function selectPassing<T extends { score: number }>(candidates: readonly T[], scoring: EffectiveScoring): PassingSelection<T> {
	const passing = passingInReportedOrder(candidates, scoring.threshold);
	let topScore = 0;
	for (const candidate of passing) if (candidate.score > topScore) topScore = candidate.score;
	let bestScore = 0;
	let closest: T | undefined;
	for (const candidate of candidates) {
		if (closest === undefined || candidate.score > bestScore) {
			bestScore = candidate.score;
			closest = candidate;
		}
	}
	// Scores are already rounded by the engines, so equality compares what would be reported.
	const tiedCount = passing.filter((candidate) => candidate.score === topScore).length;
	return {
		best_score: bestScore,
		closest,
		emitted: passing.slice(0, scoring.result_cap),
		truncated: passing.length > scoring.result_cap,
		tie: tiedCount > 1,
		top_score: topScore,
		tied_count: tiedCount,
	};
}

/** Notes come from one place each so wording stays consistent across the two tools. A status note belongs on the echo entry, which is where per-query state lives. */
function nothingPassedNote(id: string, threshold: number, bestScore: number, closestPath: string): string {
	if (closestPath === "") return `${id}: nothing passed and no candidate was scored for this query`;
	return `${id}: nothing passed, ${closestPath} scored ${bestScore}, which is below the inclusive threshold ${threshold}`;
}

function tieNote(id: string, count: number, score: number): string {
	return `${id}: ${count} rows share the top score ${score}, so the choice stays open for the user to resolve`;
}

function defaultChainNote(id: string, threshold: number, sourceLayer: string): string {
	const through = sourceLayer === "" ? "" : ` through ${sourceLayer}`;
	return `${id}: the query has no signal, so the default chain supplies this result at the threshold score ${threshold}${through}`;
}

/** The config path naming a candidate, spelled the way every other reported path here is spelled, so a note can name the closest candidate rather than only its score. */
function complexityCandidatePath(row: ScoredComplexityRow): string {
	return `complexities.${row.complexity}`;
}

/** A row in reported shape from what the resolver returned plus the score that put it here. The caller moves the resolver's notes onto the echo entry, leaving none on the row. */
function reportedRow(queryId: string, label: string, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow {
	const row: ResultRow = {
		queryId,
		label,
		provider: resolved.provider,
		model: resolved.model,
		thinking: resolved.thinking,
		parallel: resolved.parallel,
		score,
		truncated,
		source_layer: resolved.source_layer,
		field_layers: { ...resolved.field_layers },
	};
	if (tied) row.tie = true;
	return row;
}

/** The note written when rows outside the matched provider group were left out of a providers query. */
function outsideGroupNote(id: string): string {
	return `${id}: rows outside the matched provider group were left out`;
}

/** The provider keys a `provider` field names: every key that matches through nameMatches and has at least one model, since a provider without models has no scored unit. */
function providerGroup(merged: MergedConfig, providerField: string): string[] {
	const wanted = comparable(providerField);
	const providersBlock = entryIn(merged.values, "providers") ?? {};
	return Object.keys(providersBlock).filter((key) => {
		const models = entryIn(entryIn(providersBlock, key), MODELS_SEGMENT);
		return models !== undefined && Object.keys(models).length > 0 && nameMatches(wanted, comparable(key));
	});
}

/** What one tool contributes to buildResponse: how its query is echoed, what counts as a signal, which candidates are scored, and how a candidate is resolved and reported. */
interface ResponseRules<Q extends { label: string; tags: readonly string[] }, C extends { score: number }> {
	echo(query: Q, id: string): QueryEchoEntry;
	hasNoSignals(query: Q): boolean;
	/** The candidates this query is scored over. Notes about candidates left out are pushed on the echo here. */
	prepare(query: Q, id: string, echo: QueryEchoEntry): { candidates: readonly C[] };
	resolve(query: Q, candidates: readonly C[]): ResolvedRow;
	report(query: Q, id: string, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow;
	closestPath(candidate: C): string;
}

/** The query loop both tools share: threshold, cap, ties, best_score and note order. Labels were already checked by checkQueryLabels. Status notes come first on the entry, then each row's notes in emitted order. */
function buildResponse<Q extends { label: string; tags: readonly string[] }, C extends { score: number }>(queries: readonly Q[], scoring: EffectiveScoring, rules: ResponseRules<Q, C>): ToolResponse {
	const response: ToolResponse = { queries: [], effective_config: reportEffectiveConfig(scoring), results: [] };
	queries.forEach((query, index) => {
		const id = `q${index + 1}`;
		const echo = rules.echo(query, id);
		response.queries.push(echo);
		if (rules.hasNoSignals(query)) {
			// No signal means nothing to score, so the default chain answers instead of the threshold. An empty candidates list is exactly what resolveProviderRow and resolveComplexityRow read as "nothing matched".
			const resolved = rules.resolve(query, []);
			// The agent explicitly requested the default, so the row reports the effective threshold as its score and never reads as below it.
			echo.best_score = scoring.threshold;
			echo.notes.push(defaultChainNote(id, scoring.threshold, resolved.source_layer));
			echo.notes.push(...resolved.notes);
			response.results.push(rules.report(query, id, resolved, scoring.threshold, false, false));
			return;
		}
		const { candidates } = rules.prepare(query, id, echo);
		const selection = selectPassing(candidates, scoring);
		echo.best_score = selection.best_score;
		echo.tie = selection.tie;
		if (selection.emitted.length === 0) {
			const closestPath = selection.closest === undefined ? "" : rules.closestPath(selection.closest);
			echo.notes.push(nothingPassedNote(id, scoring.threshold, selection.best_score, closestPath));
			return;
		}
		if (selection.tie) echo.notes.push(tieNote(id, selection.tied_count, selection.top_score));
		for (const candidate of selection.emitted) {
			const resolved = rules.resolve(query, [candidate]);
			echo.notes.push(...resolved.notes);
			const tied = selection.tie && candidate.score === selection.top_score;
			response.results.push(rules.report(query, id, resolved, candidate.score, selection.truncated, tied));
		}
	});
	return response;
}

/** Builds one providers call's response. A query naming a provider is scored over that provider group only; rows outside it are left out with a note, and a group where nothing passed gives the nothing-passed state, because the threshold is absolute. */
export function buildProviderResponse(merged: MergedConfig, queries: readonly ProviderQueryInput[], scoring: EffectiveScoring): ToolResponse {
	return buildResponse(queries, scoring, {
		echo: (query, id) => ({ id, label: query.label, tags: [...query.tags], best_score: 0, tie: false, notes: [], provider: query.provider ?? null, model: query.model ?? null }),
		hasNoSignals: (query) => hasNoSignals(query.tags, [query.provider, query.model]),
		prepare: (query, id, echo) => {
			const allRows = scoreProviderRows(merged, query, scoring);
			const group = query.provider ? providerGroup(merged, query.provider) : undefined;
			const rows = group === undefined ? allRows : allRows.filter((row) => group.includes(row.provider));
			if (rows.length < allRows.length) echo.notes.push(outsideGroupNote(id));
			return { candidates: rows };
		},
		resolve: (query, candidates) => resolveProviderRow(merged, query, candidates),
		report: (query, id, resolved, score, truncated, tied) => reportedRow(id, query.label, resolved, score, truncated, tied),
		closestPath: (candidate) => candidateIdentity(candidate).source_layer,
	});
}

/** A complexities row: the shared shape plus `role` as the caller gave it and `complexity`, the entry resolution selected, which may differ from the one named. */
function reportedComplexityRow(queryId: string, label: string, role: string | undefined, resolved: ResolvedRow, score: number, truncated: boolean, tied: boolean): ResultRow {
	const row = reportedRow(queryId, label, resolved, score, truncated, tied);
	if (role !== undefined) row.role = role;
	row.complexity = resolved.complexity ?? null;
	return row;
}

/** Builds one complexities call's response through the same rules as the providers builder; only what counts as a signal differs, and the echo carries role. */
export function buildComplexityResponse(merged: MergedConfig, queries: readonly ComplexityQueryInput[], scoring: EffectiveScoring): ToolResponse {
	return buildResponse(queries, scoring, {
		echo: (query, id) => {
			const echo: QueryEchoEntry = { id, label: query.label, tags: [...query.tags], best_score: 0, tie: false, notes: [] };
			if (query.role !== undefined) echo.role = query.role;
			return echo;
		},
		hasNoSignals: (query) => hasNoSignals(query.tags, [query.complexity]),
		prepare: (query) => ({ candidates: scoreComplexityRows(merged, query, scoring) }),
		resolve: (query, candidates) => resolveComplexityRow(merged, query, candidates),
		report: (query, id, resolved, score, truncated, tied) => reportedComplexityRow(id, query.label, query.role, resolved, score, truncated, tied),
		closestPath: complexityCandidatePath,
	});
}
