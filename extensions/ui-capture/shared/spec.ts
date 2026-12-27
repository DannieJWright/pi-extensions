import { createHash } from "node:crypto";
import { parseYaml } from "../../../lib/yaml.ts";

export const STEP_VERBS = ["goto", "fill", "press", "hover", "click", "scroll_to", "wait_for", "assert", "screenshot", "focus", "read", "measure", "eval"] as const;
export type StepVerb = (typeof STEP_VERBS)[number];
export type Step = { verb: StepVerb; target: unknown; [key: string]: unknown };
// Sub-shapes keep unknown values because each consumer reports its own problem wording for a wrong value:
// server and ready are read by the server manager and the driver, conditions by validateConditions.
// parseSpec itself only guarantees that each block is a mapping.
export type ReadySpec = Record<string, unknown>;
export type ServerSpec = Record<string, unknown>;
export type ConditionsSpec = Record<string, unknown>;
export type DiffSpec = Record<string, unknown>;
export type CaptureSpec = {
	feature: string; subphase: string | number; description: string;
	server: ServerSpec; conditions: ConditionsSpec; steps: Step[];
	diff?: DiffSpec; hash: string;
};

export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value !== null && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

const invalidComponent = (field: string) => `invalid ${field}: expected a safe path component`;

export function safeComponent(value: unknown, field: string): string {
	const text = String(value);
	if ((typeof value !== "string" && typeof value !== "number") || !text || text === "." || text === ".." || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(text)) throw new Error(invalidComponent(field));
	return text;
}

// The one extraction of the server's ready block; an absent block is an empty mapping.
export function readySpec(server: ServerSpec): ReadySpec {
	if (server.ready === undefined) return {};
	if (!record(server.ready)) throw new Error("server.ready must be a mapping");
	return server.ready;
}

// Highest TCP port number a server block may name.
export const MAX_PORT = 65535;
// A server that gives no ready timeout is waited for this many seconds; timeouts are configured in seconds.
export const DEFAULT_READY_TIMEOUT_SECONDS = 60;
export const MILLISECONDS_PER_SECOND = 1000;

const REQUIRED_FIELDS = ["feature", "subphase", "description", "server", "conditions", "steps"];

function nonEmptyString(value: unknown): boolean {
	return typeof value === "string" && value !== "";
}
function requireFields(doc: Record<string, unknown>): void {
	for (const field of REQUIRED_FIELDS) {
		const value = doc[field];
		if (value === undefined || value === null || value === "") throw new Error(`spec is missing ${field}`);
	}
}
function parseSubphase(value: unknown): string | number {
	if (typeof value !== "string" && typeof value !== "number") throw new Error(invalidComponent("subphase"));
	safeComponent(value, "subphase");
	return value;
}
function parseServer(value: unknown): ServerSpec {
	if (!record(value)) throw new Error("server must be a mapping");
	if (nonEmptyString(value.url) === nonEmptyString(value.start)) throw new Error("server requires exactly one of url or start");
	readySpec(value);
	if (value.detached === true && !nonEmptyString(value.stop)) throw new Error("detached server requires stop");
	return value;
}
function parseStep(value: unknown, index: number): Step {
	if (!record(value)) throw new Error(`step ${index + 1}: expected a verb`);
	const verbs = Object.keys(value).filter(key => STEP_VERBS.includes(key as StepVerb));
	if (verbs.length !== 1) throw new Error(`step ${index + 1}: expected one of ${STEP_VERBS.join(", ")}; got ${Object.keys(value).join(", ")}`);
	const [verb] = verbs as StepVerb[];
	const { [verb]: target, ...options } = value;
	if (verb === "screenshot" && record(target) && target.name !== undefined) safeComponent(target.name, `step ${index + 1} screenshot name`);
	return { verb, target, ...options };
}
function parseSteps(value: unknown): Step[] {
	if (!Array.isArray(value) || !value.length) throw new Error("spec has no steps");
	return value.map(parseStep);
}

export function parseSpec(text: string): CaptureSpec {
	const doc = parseYaml(text);
	requireFields(doc);
	safeComponent(doc.feature, "feature");
	const subphase = parseSubphase(doc.subphase);
	if (typeof doc.feature !== "string" || typeof doc.description !== "string") throw new Error("feature and description must be strings");
	const server = parseServer(doc.server);
	if (!record(doc.conditions)) throw new Error("conditions must be a mapping");
	const steps = parseSteps(doc.steps);
	const diff = doc.diff;
	if (diff !== undefined && !record(diff)) throw new Error("diff must be a mapping");
	return { ...doc, feature: doc.feature, subphase, description: doc.description, server, conditions: doc.conditions, steps, ...(diff === undefined ? {} : { diff }), hash: createHash("sha256").update(canonicalJson(doc)).digest("hex") };
}

export function parseViewport(value: unknown): { width: number; height: number } | undefined {
	if (value === undefined) return undefined;
	const match = typeof value === "string" ? /^(\d+)x(\d+)$/.exec(value) : null;
	if (!match || !Number(match[1]) || !Number(match[2])) throw new Error("conditions.viewport must be WIDTHxHEIGHT");
	return { width: Number(match[1]), height: Number(match[2]) };
}

function validateTheme(theme: unknown): void {
	if (theme !== "light" && theme !== "dark") throw new Error("conditions.theme must be light or dark");
}
function validateLocale(locale: unknown): void {
	if (typeof locale !== "string") throw new Error("conditions.locale must be a string");
}
function validatePermissions(permissions: unknown): void {
	if (!Array.isArray(permissions) || !permissions.every(p => typeof p === "string")) throw new Error("conditions.permissions must be an array of strings");
}
function validateEntry(entry: unknown): void {
	if (entry !== null && typeof entry !== "string") throw new Error("conditions.entry must be a string");
}
function validateStorage(storage: unknown): void {
	if (!record(storage)) throw new Error("conditions.storage must be a mapping");
	if (!Object.values(storage).every(v => typeof v === "string")) throw new Error("conditions.storage values must be strings");
}
function validateThemeStorage(themeStorage: unknown, theme: unknown): void {
	if (!record(themeStorage)) throw new Error("conditions.theme_storage must be a mapping");
	const name = themeStorage["key"];
	if (name !== undefined && (typeof name !== "string" || !name || !theme)) throw new Error("theme_storage.key requires a theme and a non-empty key");
}
function validateClock(clock: unknown): void {
	const usable = typeof clock === "string" ? clock !== "" : typeof clock === "number" && Number.isFinite(clock);
	if (!usable || Number.isNaN(new Date(clock as string | number).valueOf())) throw new Error("conditions.clock must be a valid date");
}

// Checks condition values without normalizing them; unknown keys are ignored.
export function validateConditions(conditions: ConditionsSpec): void {
	parseViewport(conditions.viewport);
	if (conditions.theme !== undefined) validateTheme(conditions.theme);
	if (conditions.locale !== undefined) validateLocale(conditions.locale);
	if (conditions.permissions !== undefined) validatePermissions(conditions.permissions);
	if (conditions.storage !== undefined) validateStorage(conditions.storage);
	if (conditions.theme_storage !== undefined) validateThemeStorage(conditions.theme_storage, conditions.theme);
	if (conditions.clock !== undefined) validateClock(conditions.clock);
	if (conditions.entry !== undefined) validateEntry(conditions.entry);
}

// Port expansion returns a new server block; the canonical input remains unchanged.
export function substitutePort(server: ServerSpec, port: number): ServerSpec {
	if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) throw new Error("invalid port");
	const replace = (value: string) => value.replaceAll("{port}", String(port));
	const result = { ...server };
	if (typeof server.start === "string") result.start = replace(server.start);
	if (record(server.env)) result.env = Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, typeof v === "string" ? replace(v) : v]));
	return result;
}
