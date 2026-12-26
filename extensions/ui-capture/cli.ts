#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { CaptureService } from "./capture.ts";
import { errorMessage } from "../../lib/errors.ts";
import { isMainModule } from "../../lib/main-module.ts";

const usage = "Usage: node extensions/ui-capture/cli.ts server <start|stop|status|logs> <spec> [tail] | run <before|after> <spec> [build] [--package-directory <dir>] | check <spec> <answers.json> [--force]";
const serverActions = ["start", "stop", "status", "logs"] as const;
type ServerAction = (typeof serverActions)[number];

function isServerAction(value: string | undefined): value is ServerAction {
	return serverActions.includes(value as ServerAction);
}
function isValidTail(rawTail: string | undefined, action: ServerAction): boolean {
	if (rawTail === undefined) return true;
	return /^\d+$/.test(rawTail) && (action === "status" || action === "logs");
}
function serverCommand(rest: string[], cwd: string, service: CaptureService): Promise<unknown> {
	const [action, spec, rawTail, ...extra] = rest;
	if (!spec || !isServerAction(action) || extra.length || !isValidTail(rawTail, action)) throw new Error(usage);
	return service.server(cwd, action, spec, rawTail === undefined ? undefined : Number(rawTail));
}

type RunOptions = { build?: string; packageDirectory?: string };
function parsePackageDirectory(options: string[], index: number, current: string | undefined): string {
	const value = options[index];
	if (current !== undefined || !value || value === "--package-directory") throw new Error(usage);
	return value;
}
function parseRunOptions(options: string[]): RunOptions {
	const parsed: RunOptions = {};
	for (let i = 0; i < options.length; i++) {
		if (options[i] === "--package-directory") parsed.packageDirectory = parsePackageDirectory(options, ++i, parsed.packageDirectory);
		else if (parsed.build === undefined) parsed.build = options[i];
		else throw new Error(usage);
	}
	return parsed;
}
async function runCommand(rest: string[], cwd: string, service: CaptureService): Promise<unknown> {
	const [phase, spec, ...options] = rest;
	if (!spec || (phase !== "before" && phase !== "after")) throw new Error(usage);
	const { build, packageDirectory } = parseRunOptions(options);
	const { images, ...result } = await service.run(cwd, spec, phase, build, undefined, packageDirectory);
	if (!result.ok) throw new Error(JSON.stringify(result));
	return { ...result, images: images.map(image => image.path) };
}

async function readAnswers(path: string): Promise<unknown> {
	const text = await readFile(path, "utf8");
	try { return JSON.parse(text); }
	catch (error) { throw new Error(`answers file is not valid JSON: ${path}: ${errorMessage(error)}`, { cause: error }); }
}
async function checkCommand(rest: string[], cwd: string, service: CaptureService): Promise<unknown> {
	const [spec, path, force, ...extra] = rest;
	if (!spec || !path || (force !== undefined && force !== "--force") || extra.length) throw new Error(usage);
	const result = await service.check(cwd, spec, await readAnswers(path), force === "--force");
	return result.pair_check;
}

export async function main(args: string[], cwd = process.cwd(), service = new CaptureService()): Promise<unknown> {
	const [command, ...rest] = args;
	if (command === "server") return serverCommand(rest, cwd, service);
	if (command === "run") return runCommand(rest, cwd, service);
	if (command === "check") return checkCommand(rest, cwd, service);
	throw new Error(usage);
}

// A failed command reports its error on stderr and ends the process with a non-zero exit code.
function reportFailure(error: unknown): void {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
if (isMainModule(import.meta.url)) {
	main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2)), reportFailure);
}
