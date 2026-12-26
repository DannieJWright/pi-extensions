import { fork, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { safeComponent, type CaptureSpec } from "../shared/spec.ts";

// An open capture or pair check holds this exclusive file in its artifact directory for the whole operation.
export const ARTIFACT_LOCK = ".ui-capture.lock";
export type ArtifactDirectory = { dir: string; lockPath: string; read(name: string): Promise<Buffer>; publish(name: string, data: string | Buffer): Promise<void>; close(): Promise<void> };

function assertArtifactName(name: string): void {
	if (!name || basename(name) !== name || name === "." || name === ".." || name === ARTIFACT_LOCK) throw new Error(`invalid artifact name: ${name}`);
}

// Messages between the host and the artifact worker process (artifact-worker.cjs).
type WorkerRequest =
	| { op: "init"; root: { dev: number; ino: number }; feature: string; subphase: string }
	| { op: "unlock" }
	| { op: "read"; name: string }
	| { op: "publish"; name: string; data: string };
type WorkerResponse = { id: number; value?: unknown; error?: { message: string; code?: string } };
type PendingRequest = { resolve(value: unknown): void; reject(error: Error): void };

function workerError(error: NonNullable<WorkerResponse["error"]>): Error {
	const result = new Error(error.message) as NodeJS.ErrnoException;
	result.code = error.code;
	return result;
}

// A child with a pinned cwd gives Node relative directory operations on Linux
// and macOS without changing the host process's cwd or relying on /proc.
class ArtifactWorker {
	private readonly child: ChildProcess;
	private readonly pending = new Map<number, PendingRequest>();
	private sequence = 0;
	private ended: Error | undefined;
	private spawned = false;
	private exited = false;

	constructor(cwd: string) {
		this.child = fork(fileURLToPath(new URL("./artifact-worker.cjs", import.meta.url)), [], { cwd, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
		this.child.on("spawn", this.onSpawn);
		this.child.on("error", this.fail);
		this.child.on("disconnect", this.onDisconnect);
		this.child.on("exit", this.onExit);
		this.child.on("message", this.onMessage);
	}
	private onSpawn = (): void => { this.spawned = true; };
	private onDisconnect = (): void => this.fail(new Error("artifact worker disconnected"));
	private onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
		this.exited = true;
		this.fail(new Error(`artifact worker exited (${signal ?? code})`));
	};
	private fail = (error: Error): void => {
		this.ended ??= error;
		for (const request of this.pending.values()) request.reject(error);
		this.pending.clear();
	};
	private onMessage = (response: WorkerResponse): void => {
		const request = this.pending.get(response.id);
		if (!request) return;
		this.pending.delete(response.id);
		if (response.error) request.reject(workerError(response.error));
		else request.resolve(response.value);
	};
	request(message: WorkerRequest): Promise<unknown> {
		return new Promise<unknown>((resolve, reject) => {
			if (this.ended || !this.child.connected) { reject(this.ended ?? new Error("artifact worker disconnected")); return; }
			const id = ++this.sequence;
			this.pending.set(id, { resolve, reject });
			this.child.send({ id, ...message }, error => { if (error && this.pending.delete(id)) reject(error); });
		});
	}
	async disconnect(): Promise<void> {
		if (this.child.connected) this.child.disconnect();
		if (this.spawned && !this.exited) await new Promise<void>(resolve => this.child.once("exit", () => resolve()));
	}
}

export async function openArtifactDirectory(gitRoot: string, spec: CaptureSpec, override = "artifacts"): Promise<ArtifactDirectory> {
	if (process.platform !== "linux" && process.platform !== "darwin") throw new Error("secure artifact directories require Linux or macOS");
	const root = resolve(gitRoot, override);
	const feature = safeComponent(spec.feature, "feature"), subphase = safeComponent(spec.subphase, "subphase");
	await mkdir(root, { recursive: true });
	const canonicalRoot = await realpath(root);
	const handle = await open(canonicalRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		const rootStat = await handle.stat();
		const worker = new ArtifactWorker(canonicalRoot);
		let locked = false;
		// Captures the mutable `locked` flag and the worker so close() unlocks only once and only after init succeeded.
		const close = async (): Promise<void> => {
			try { if (locked) { locked = false; await worker.request({ op: "unlock" }); } }
			finally { await worker.disconnect(); }
		};
		try { await worker.request({ op: "init", root: { dev: rootStat.dev, ino: rootStat.ino }, feature, subphase }); locked = true; }
		catch (error) { await close(); throw error; }
		return workerDirectory(worker, join(root, feature, subphase), close);
	} finally { await handle.close(); }
}

function workerDirectory(worker: ArtifactWorker, dir: string, close: () => Promise<void>): ArtifactDirectory {
	return {
		dir, lockPath: join(dir, ARTIFACT_LOCK),
		read: async name => {
			assertArtifactName(name);
			const encoded = await worker.request({ op: "read", name });
			if (typeof encoded !== "string") throw new Error("artifact worker returned no data");
			return Buffer.from(encoded, "base64");
		},
		publish: async (name, data) => { assertArtifactName(name); await worker.request({ op: "publish", name, data: Buffer.from(data).toString("base64") }); },
		close,
	};
}

export async function readArtifact(dir: ArtifactDirectory, name: string): Promise<Buffer> {
	assertArtifactName(name);
	return dir.read(name);
}

export async function publishArtifact(dir: ArtifactDirectory, name: string, data: string | Buffer): Promise<void> {
	assertArtifactName(name);
	return dir.publish(name, data);
}
