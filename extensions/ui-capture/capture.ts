import { readFile } from "node:fs/promises";
import { openArtifactDirectory, readArtifact, type ArtifactDirectory } from "./artifacts/artifacts.ts";
import { isAbsolute, relative, resolve } from "node:path";
import { diffScreenshots, withCanvasCodec, type DiffResult, type ImageCodec, type ShotEvidence } from "./diff.ts";
import { createDriver, gitRoot } from "./driver.ts";
import { runGit } from "./git.ts";
import { CaptureServer, type Identity, type ServerResult, type ServerRuntime } from "./server/server.ts";
import { HostServerRuntime } from "./server/server-runtime.ts";
import { buildPhase, savePairCheck, ignoredOutputFilesWarning, PairNotCurrentError, publishSidecar, savePhase, validateCurrentPair, type PhaseEvidence, type PhaseName, type Sidecar } from "./sidecar.ts";
import { parseSpec, validateConditions, type CaptureSpec } from "./shared/spec.ts";
import { runSteps, type CaptureDriver, type StepsResult } from "./steps.ts";
import { combineCleanupErrors, errorText } from "./errors.ts";
import { readAllowedCommands } from "./shared/trust.ts";

type Driver = CaptureDriver & { shots: ShotEvidence[]; consoleErrors: string[]; page: unknown; screenshot(value?: unknown): Promise<ShotEvidence>; close(): Promise<void> };
type Dependencies = { runtime?: ServerRuntime; allowedCommands?: string[]; createDriver?: typeof createDriver; codec?: (page: unknown) => ImageCodec; artifacts?: string };
type Input = { root: string; path: string; text: string; spec: CaptureSpec };
// The recorded build state describes the project, not the active capture: its own artifact lock is held for the whole operation, so exactly that path is excluded here. Nothing else in the artifact directory is hidden, and an artifact directory outside the repository cannot appear in its status at all.
async function projectDirty(root: string, lockPath: string): Promise<boolean> {
	const args = ["status", "--porcelain"];
	const relativeLock = relative(root, lockPath);
	if (relativeLock && !isAbsolute(relativeLock) && !relativeLock.startsWith("..")) args.push("--", `:(exclude)${relativeLock}`);
	return await runGit(root, args) !== "";
}
const cancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error("capture cancelled"); };
const emptyFailure = (message: string): StepsResult => ({ ok: false, outcomes: [], measured: {}, read: { error: message } });

type Run = { input: Input; directory: ArtifactDirectory; phase: PhaseName; build: string; signal?: AbortSignal; url: string; result: StepsResult; driver?: Driver; closing?: Promise<void>; cleanupReported: boolean; abort(): void };
const closeDriver = (run: Run) => run.closing ??= run.driver ? run.driver.close() : Promise.resolve();
async function buildLabel(root: string, directory: ArtifactDirectory, label?: string): Promise<string> {
	const hash = await runGit(root, ["rev-parse", "--short", "HEAD"]);
	const dirty = await projectDirty(root, directory.lockPath);
	return `${hash}${dirty ? " dirty" : " clean"}${label ? ` (${label})` : ""}`;
}
// Checks for cancellation before and after each driver call, so a cancelled capture stops between steps.
class CancellableDriver implements CaptureDriver {
	private readonly driver: Driver;
	private readonly signal: AbortSignal | undefined;
	constructor(driver: Driver, signal?: AbortSignal) { this.driver = driver; this.signal = signal; }
	private async guarded<T>(call: Promise<T>): Promise<T> {
		const value = await call;
		cancelled(this.signal);
		return value;
	}
	async perform(...args: Parameters<CaptureDriver["perform"]>): Promise<unknown> {
		cancelled(this.signal);
		return this.guarded(this.driver.perform(...args));
	}
	async inspect(...args: Parameters<CaptureDriver["inspect"]>): ReturnType<CaptureDriver["inspect"]> {
		cancelled(this.signal);
		return this.guarded(this.driver.inspect(...args));
	}
	async wait(ms: number): Promise<void> {
		cancelled(this.signal);
		await this.guarded(this.driver.wait(ms));
	}
	now(): number { return this.driver.now(); }
}
async function readSelectedImages(run: Run, evidence: PhaseEvidence[], shots: ShotEvidence[], diff?: DiffResult): Promise<Array<{ path: string; data: string }>> {
	const name = run.input.spec.diff?.screenshot;
	if (name !== undefined && (typeof name !== "string" || !name)) throw new Error("diff.screenshot must be a screenshot name");
	if (shots.length > 1 && !name) throw new Error("diff.screenshot is required when more than one screenshot exists");
	const images: Array<{ path: string; data: string }> = [];
	if (!run.result.ok) return images;
	for (const item of evidence) {
		const selected = item.shots?.filter(shot => name === undefined || shot.name === name) ?? [];
		if (selected.length !== 1 || !item.images.some(image => image.path === selected[0].path)) throw new Error("Selected screenshot is not current evidence");
		images.push({ path: selected[0].path, data: (await readArtifact(run.directory, selected[0].path)).toString("base64") });
	}
	if (diff) images.push({ path: diff.mask, data: (await readArtifact(run.directory, diff.mask)).toString("base64") });
	return images;
}
async function closeAfterRun(run: Run): Promise<void> {
	try { await closeDriver(run); } catch (cleanupError) {
		run.cleanupReported = true;
		const failedStep = run.result.outcomes.find(outcome => !outcome.ok);
		if (failedStep) throw combineCleanupErrors(new Error(failedStep.error ?? "capture step failed"), cleanupError);
		throw cleanupError;
	}
}
// When the failure write fails the last published record still reports the run as incomplete, so it cannot be approved.
async function recordFailure(run: Run, error: unknown): Promise<unknown> {
	let failure = error;
	if (run.driver && !run.cleanupReported) {
		try { await closeDriver(run); } catch (cleanupError) { failure = combineCleanupErrors(error, cleanupError); }
	}
	const { result } = run;
	try { await savePhase({ dir: run.directory, specText: run.input.text, phase: run.phase, result: result.ok ? emptyFailure(errorText(failure)) : { ...result, read: { ...result.read, error: errorText(failure) } }, imageNames: [], build: run.build, url: run.url, consoleErrors: run.driver?.consoleErrors }); } catch (writeError) { failure = combineCleanupErrors(failure, writeError); }
	return failure;
}

export class CaptureService {
	private runtime: ServerRuntime;
	private deps: Dependencies;
	private owned = new Map<string, { root: string; path: string; identity: Identity }>();
	constructor(deps: Dependencies = {}) { this.deps = deps; this.runtime = deps.runtime ?? new HostServerRuntime(); }
	private async input(cwd: string, specPath: string): Promise<Input> {
		const root = await gitRoot(cwd), path = resolve(root, specPath), text = await readFile(path, "utf8");
		return { root, path, text, spec: parseSpec(text) };
	}
	private async manager(): Promise<CaptureServer> { return new CaptureServer(this.runtime, this.deps.allowedCommands ?? await readAllowedCommands()); }
	private async start(input: Input, signal?: AbortSignal) {
		cancelled(signal);
		const manager = await this.manager(), key = JSON.stringify([input.root, input.path]);
		const result = await manager.start(input.root, input.path, input.spec.server, identity => {
			this.owned.set(key, { root: input.root, path: input.path, identity });
		}, signal);
		cancelled(signal);
		return result;
	}
	async server(cwd: string, action: "start" | "stop" | "status" | "logs", specPath: string, tail?: number, signal?: AbortSignal): Promise<object> {
		const input = await this.input(cwd, specPath); cancelled(signal);
		if (action === "start") return this.start(input, signal);
		const manager = await this.manager();
		if (action === "stop") {
			const stopped = await manager.stop(input.root, input.path, input.spec.server);
			if (stopped) this.owned.delete(JSON.stringify([input.root, input.path]));
			return { stopped };
		}
		if (action === "status") return manager.status(input.root, input.path, input.spec.server, tail);
		if (action === "logs") return { logs: await manager.logs(input.root, input.path, input.spec.server, tail) };
		throw new Error(`Unknown server action: ${action}`);
	}
	async shutdown(): Promise<void> {
		const manager = await this.manager();
		const errors: string[] = [];
		for (const item of this.owned.values()) {
			try { await manager.stopIfOwned(item.root, item.path, item.identity); } catch (error) { errors.push(errorText(error)); }
		}
		this.owned.clear();
		if (errors.length) throw new Error(errors.join("; "));
	}
	private async directory(input: Input) { return openArtifactDirectory(input.root, input.spec, this.deps.artifacts ?? process.env.UI_CAPTURE_ARTIFACTS ?? "artifacts"); }
	async check(cwd: string, specPath: string, answers: unknown, force = false) {
		const input = await this.input(cwd, specPath);
		validateConditions(input.spec.conditions);
		const directory = await this.directory(input);
		try { return await savePairCheck(directory, input.text, answers, force); } finally { await directory.close(); }
	}
	async run(cwd: string, specPath: string, phase: PhaseName, label?: string, signal?: AbortSignal, packageDirectory?: string) {
		if (phase !== "before" && phase !== "after") throw new Error("phase must be before or after");
		if (packageDirectory !== undefined && !packageDirectory) throw new Error("packageDirectory must be a non-empty path");
		const input = await this.input(cwd, specPath);
		validateConditions(input.spec.conditions);
		const directory = await this.directory(input);
		try {
			const build = await buildLabel(input.root, directory, label);
			await savePhase({ dir: directory, specText: input.text, phase, result: emptyFailure("capture started"), imageNames: [], build, url: "" });
			const run: Run = { input, directory, phase, build, signal, url: "", result: emptyFailure("capture failed"), cleanupReported: false, abort: () => { void closeDriver(run).catch(() => {}); } };
			try { return await this.capture(run, packageDirectory); }
			catch (error) { throw await recordFailure(run, error); }
			finally { signal?.removeEventListener("abort", run.abort); }
		} finally { await directory.close(); }
	}
	private async capture(run: Run, packageDirectory?: string) {
		const { input, directory, phase, signal } = run;
		const server = await this.start(input, signal); run.url = server.url;
		const driver = await this.openDriver(run, server, packageDirectory);
		run.result = await runSteps(new CancellableDriver(driver, signal), input.spec);
		cancelled(signal);
		if (run.result.ok && !input.spec.steps.some(step => step.verb === "screenshot")) await driver.screenshot();
		cancelled(signal);
		const shots = run.result.ok ? driver.shots : [];
		// The completed phase is published only after browser cleanup has succeeded, so a process interrupted before this point or a failed cleanup cannot leave approvable evidence.
		const sidecar = await buildPhase({ dir: directory, specText: input.text, phase, result: run.result, imageNames: shots.map(shot => shot.path), build: run.build, url: run.url, consoleErrors: driver.consoleErrors, shots });
		const diff = await this.diffCurrentPair(run, driver, sidecar);
		const evidence = diff ? [sidecar.phases.before!, sidecar.phases.after!] : [sidecar.phases[phase]!];
		const images = run.result.ok ? await readSelectedImages(run, evidence, shots, diff) : [];
		const files = ["capture.yaml", "sidecar.json", ...evidence.flatMap(item => item.images.map(image => image.path)), ...(diff ? [diff.mask] : [])];
		const response = { ok: run.result.ok, phase, dir: directory.dir, build: run.build, url: run.url, restarted: server.restarted ?? false, log: server.restarted ? server.logs : undefined, outcomes: run.result.outcomes, measured: run.result.measured, read: run.result.read, diff, warning: await ignoredOutputFilesWarning(input.root, directory.dir, files), images };
		await closeAfterRun(run);
		cancelled(signal);
		await publishSidecar(directory, input.text, sidecar);
		return response;
	}
	private async openDriver(run: Run, server: ServerResult, packageDirectory?: string): Promise<Driver> {
		const { input, signal } = run;
		// The result url is redacted; the driver needs the configured external URL with any credentials.
		const baseUrl = typeof input.spec.server.url === "string" && !input.spec.server.start ? input.spec.server.url : server.url;
		const driver = run.driver = await (this.deps.createDriver ?? createDriver)({ root: input.root, spec: input.spec, baseUrl, outputDir: run.directory, phase: run.phase, signal, packageDirectory }) as Driver;
		signal?.addEventListener("abort", run.abort, { once: true });
		cancelled(signal);
		return driver;
	}
	// The recorded mask hash and the phase evidence it was computed from are what a later pair check verifies. Returns the diff when both phases form a current complete pair.
	private async diffCurrentPair(run: Run, driver: Driver, sidecar: Sidecar): Promise<DiffResult | undefined> {
		try { await validateCurrentPair(sidecar, run.directory, run.input.spec); }
		catch (error) {
			// No current complete pair yet.
			if (error instanceof PairNotCurrentError) return undefined;
			throw error;
		}
		const before = sidecar.phases.before!, after = sidecar.phases.after!;
		const beforeShots = before.shots, afterShots = after.shots;
		if (!beforeShots || !afterShots) throw new Error("Current pair lacks screenshot bounds");
		const compare = (codec: ImageCodec) => diffScreenshots({ dir: run.directory, before: beforeShots, after: afterShots, diff: run.input.spec.diff, codec });
		const diff = this.deps.codec ? await compare(this.deps.codec(driver.page)) : await withCanvasCodec(driver.page, compare);
		cancelled(run.signal);
		sidecar.diff = { conditions_match: true, ...diff, evidence: { before: before.evidence_id, after: after.evidence_id } };
		return diff;
	}
}
