// Client side of the supervisor control protocol. The `hello:`/`stop:`/`result:` proof messages must stay
// identical to the server side in ../fixtures/legacy-supervisor.mjs (test-only stand-in for the removed supervisor).
// Sunset: remove this file, controlSupervisor and the fixture at the next minor release (see the ui-capture README).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import type { Identity } from "./server.ts";

type ControlConnection = { request(message: object): Promise<unknown>; close(): void };
type ConnectControl = (address: string) => Promise<ControlConnection>;

function proof(secret: string, message: string): string {
	return createHmac("sha256", secret).update(message).digest("hex");
}
function isValidProof(actual: unknown, expected: string): boolean {
	return typeof actual === "string" && /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

// Longest wait for the supervisor, and the most response text accepted from it before the reply is refused.
const CONTROL_TIMEOUT_MS = 8000;
const MAX_CONTROL_RESPONSE_CHARACTERS = 4096;

type PendingRequest = { resolve(value: unknown): void; reject(error: Error): void };

// One request at a time over a newline-delimited JSON socket.
class SupervisorConnection implements ControlConnection {
	private readonly socket: Socket;
	private buffer = "";
	private pending: PendingRequest | undefined;
	private failure: Error | undefined;

	constructor(address: string) {
		this.socket = createConnection(`\0ui-capture-${address}`);
		this.socket.setEncoding("utf8");
		this.socket.setTimeout(CONTROL_TIMEOUT_MS, this.onTimeout);
		this.socket.on("error", this.fail);
		this.socket.on("close", this.onClose);
		this.socket.on("data", this.onData);
	}
	private fail = (error: Error): void => {
		this.failure = error;
		this.pending?.reject(error);
		this.pending = undefined;
		this.socket.destroy();
	};
	private onTimeout = (): void => this.fail(new Error("Supervisor control timed out"));
	private onClose = (): void => { if (!this.failure) this.fail(new Error("Supervisor control closed")); };
	private onData = (chunk: string): void => {
		this.buffer += chunk;
		if (this.buffer.length > MAX_CONTROL_RESPONSE_CHARACTERS) { this.fail(new Error("Invalid supervisor response")); return; }
		const end = this.buffer.indexOf("\n");
		if (end < 0) return;
		if (!this.pending || end !== this.buffer.length - 1) { this.fail(new Error("Unexpected supervisor response")); return; }
		this.resolveResponse(this.buffer.slice(0, end), this.pending);
	};
	private resolveResponse(line: string, request: PendingRequest): void {
		try {
			const response = JSON.parse(line);
			this.buffer = "";
			this.pending = undefined;
			request.resolve(response);
		} catch { this.fail(new Error("Invalid supervisor response")); }
	}
	connected(): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			this.socket.once("connect", resolve);
			this.socket.once("error", reject);
		});
	}
	request(message: object): Promise<unknown> {
		if (this.failure) return Promise.reject(this.failure);
		if (this.pending) return Promise.reject(new Error("Supervisor request already pending"));
		return new Promise((resolve, reject) => { this.pending = { resolve, reject }; this.socket.write(`${JSON.stringify(message)}\n`); });
	}
	close(): void { this.socket.destroy(); }
}

async function connectControl(address: string): Promise<ControlConnection> {
	const connection = new SupervisorConnection(address);
	await connection.connected();
	return connection;
}

export async function controlSupervisor(identity: Identity, action: "verify" | "stop", connect: ConnectControl = connectControl): Promise<void> {
	const control = identity.control;
	if (!control || !/^[a-f0-9]{32}$/.test(control.address) || !/^[a-f0-9]{64}$/.test(control.secret)) throw new Error("Unverified supervisor identity");
	const connection = await connect(control.address);
	try {
		const nonce = randomBytes(32).toString("hex");
		const hello = await connection.request({ action: "hello", nonce }) as { proof?: unknown };
		if (!hello || !isValidProof(hello.proof, proof(control.secret, `hello:${nonce}`))) throw new Error("Unverified supervisor response");
		if (action === "stop") {
			const result = await connection.request({ action: "stop", proof: proof(control.secret, `stop:${nonce}`) }) as { proof?: unknown; error?: unknown };
			if (!result || typeof result.error !== "string" || !isValidProof(result.proof, proof(control.secret, `result:${nonce}:${result.error}`))) throw new Error("Unverified supervisor result");
			if (result.error) throw new Error(result.error);
		}
	} finally { connection.close(); }
}
