// Shows the model a bounded part of the process output: the clipping Display and the grep
// filter that runs in a terminable worker thread.
import type { FileHandle } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { Worker } from "node:worker_threads";

// Per-stream output limits applied to the text shown to the model.
const MAX_BYTES = 24 * 1024;
const MAX_LINES = 1000;
// A single stdout line larger than this is reported as oversized rather than filtered.
const MAX_GREP_LINE_BYTES = 8 * 1024 * 1024;
// The grep worker is stopped when it makes no progress for this long (for example a regexp that backtracks forever).
const GREP_TIMEOUT_MS = 4000;
// Memory limits for the grep worker thread.
const GREP_WORKER_OLD_GENERATION_MB = 128;
const GREP_WORKER_YOUNG_GENERATION_MB = 16;
// Reserve a fixed-size header so the larger capture can become the final log.
const HEADER_DIGITS = 20;

export const header = (name: string, size: number) => Buffer.from(`--- ${name} (${String(size).padStart(HEADER_DIGITS, "0")} bytes) ---\n`);

export function clip(text: string, bytes: number, tail: boolean): string {
	const buffer = Buffer.from(text);
	if (buffer.length <= bytes) return text;
	if (bytes <= 0) return "";
	if (!tail) return new StringDecoder("utf8").write(buffer.subarray(0, bytes));
	let start = buffer.length - bytes;
	while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
	return buffer.subarray(start).toString("utf8");
}

export class Display {
	private lines: string[] = [];
	private bytes = 0;
	private fragment = "";
	private fragmentBytes = 0;
	private fragmentClipped = false;
	private decoder = new StringDecoder("utf8");
	truncated = false;
	matched = false;

	private readonly tail: number | undefined;
	constructor(tail: number | undefined) {
		this.tail = tail;
	}

	get isTail(): boolean { return this.tail !== undefined; }

	write(chunk: Buffer): void {
		this.consume(this.decoder.write(chunk));
	}

	finish(): string {
		this.consume(this.decoder.end());
		if (this.fragmentBytes || this.fragmentClipped) this.line(false);
		return this.lines.join("");
	}

	private consume(text: string): void {
		let start = 0;
		for (;;) {
			const end = text.indexOf("\n", start);
			const part = end < 0 ? text.slice(start) : text.slice(start, end);
			this.addFragment(part);
			if (end < 0) return;
			this.line(true);
			start = end + 1;
		}
	}

	private addFragment(part: string): void {
		const added = Buffer.byteLength(part);
		this.fragmentBytes += added;
		if (this.fragmentBytes <= MAX_BYTES) {
			this.fragment += part;
		} else {
			this.fragment = clip(this.fragment + part, MAX_BYTES, this.tail !== undefined);
			this.fragmentClipped = true;
		}
	}

	private line(newline: boolean): void {
		this.addLine(this.fragment + (newline ? "\n" : ""), this.fragmentClipped);
		this.fragment = "";
		this.fragmentBytes = 0;
		this.fragmentClipped = false;
	}

	addLine(line: string, clipped: boolean): void {
		const isTail = this.tail !== undefined;
		const maxLines = isTail ? Math.min(this.tail!, MAX_LINES) : MAX_LINES;
		if (!isTail && (this.lines.length >= maxLines || this.bytes >= MAX_BYTES)) {
			this.truncated = true;
			return;
		}
		if (clipped || Buffer.byteLength(line) > MAX_BYTES) this.truncated = true;
		line = clip(line, MAX_BYTES, isTail);
		this.lines.push(line);
		this.bytes += Buffer.byteLength(line);
		if (isTail) {
			while (this.lines.length > maxLines) {
				this.bytes -= Buffer.byteLength(this.lines.shift()!);
				this.truncated = true;
			}
			while (this.bytes > MAX_BYTES && this.lines.length > 1) {
				const excess = this.bytes - MAX_BYTES;
				const first = this.lines[0];
				const size = Buffer.byteLength(first);
				if (size <= excess) {
					this.lines.shift();
					this.bytes -= size;
				} else {
					this.lines[0] = clip(first, size - excess, true);
					this.bytes += Buffer.byteLength(this.lines[0]) - size;
				}
				this.truncated = true;
			}
		} else if (this.bytes > MAX_BYTES) {
			const last = this.lines.length - 1;
			const size = Buffer.byteLength(this.lines[last]);
			this.lines[last] = clip(this.lines[last], size - (this.bytes - MAX_BYTES), false);
			this.bytes += Buffer.byteLength(this.lines[last]) - size;
			this.truncated = true;
		}
	}
}

// Matching happens only in this worker, which can be terminated even when a
// JavaScript regexp backtracks forever. Messages are acknowledged to bound the
// amount of filtered output queued in memory.
const GREP_WORKER = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { readSync } = require('node:fs');
const { StringDecoder } = require('node:string_decoder');
const pattern = new RegExp(workerData.source, workerData.flags);
const decoder = new StringDecoder('utf8');
let fragment = '', bytes = 0, oversized = false, incomplete = false;
let batch = [], batchBytes = 0;
async function flush() {
  if (!batch.length) return;
  const items = batch; batch = []; batchBytes = 0;
  await new Promise(resolve => { parentPort.once('message', resolve); parentPort.postMessage({ items }); });
}
async function line(newline) {
  if (oversized) incomplete = true;
  else {
    pattern.lastIndex = 0;
    if (pattern.test(fragment)) {
      let data = Buffer.from(fragment + (newline ? '\n' : ''));
      const clipped = data.length > workerData.displayLimit;
      if (clipped) {
        if (workerData.tail) {
          let start = data.length - workerData.displayLimit;
          while (start < data.length && (data[start] & 0xc0) === 0x80) start++;
          data = data.subarray(start);
        } else {
          const d = new StringDecoder('utf8');
          data = Buffer.from(d.write(data.subarray(0, workerData.displayLimit)));
        }
      }
      batch.push({ text: data.toString('utf8'), clipped }); batchBytes += data.length + 32;
      if (batchBytes >= 65536 || batch.length >= 512) await flush();
    }
  }
  fragment = ''; bytes = 0; oversized = false;
}
async function consume(text) {
  let start = 0;
  for (;;) {
    const end = text.indexOf('\n', start);
    const part = end < 0 ? text.slice(start) : text.slice(start, end);
    bytes += Buffer.byteLength(part);
    if (bytes > workerData.lineLimit) { oversized = true; fragment = ''; }
    else if (!oversized) fragment += part;
    if (end < 0) return;
    await line(true); start = end + 1;
  }
}
(async () => {
  const buffer = Buffer.allocUnsafe(65536);
  let position = workerData.start, left = workerData.size;
  while (left > 0) {
    const n = readSync(workerData.fd, buffer, 0, Math.min(buffer.length, left), position);
    if (!n) { incomplete = true; break; }
    position += n; left -= n;
    await consume(decoder.write(buffer.subarray(0, n)));
    parentPort.postMessage({ progress: true });
  }
  if (left === 0) {
    await consume(decoder.end());
    if (bytes || oversized) await line(false);
  } else if (bytes || oversized) incomplete = true;
  await flush();
  parentPort.postMessage({ done: true, incomplete });
})().catch(error => parentPort.postMessage({ error: String(error) }));
`;

type GrepMessage = { items?: { text: string; clipped: boolean }[]; progress?: boolean; done?: boolean; incomplete?: boolean; error?: string };

// Applies the grep filter to the captured stdout and feeds matching lines into the display.
export async function filterOutput(file: FileHandle, size: number, pattern: RegExp, display: Display, signal?: AbortSignal): Promise<boolean> {
	// A signal aborted before this call never fires its listener, so check it here.
	if (signal?.aborted) return true;
	return new Promise<boolean>((resolveFilter) => {
		const state = startGrepWorker(file, size, pattern, display, signal, resolveFilter);
		if (!state) return;
		const { worker, finish, progress, isDone } = state;
		worker.on("message", (message: GrepMessage) => {
			if (!isDone()) handleGrepMessage(message, worker, display, finish, progress);
		});
		worker.once("error", () => finish(true));
		worker.once("exit", () => finish(true));
	});
}

type GrepState = { worker: Worker; finish: (incomplete: boolean) => void; progress: () => void; isDone: () => boolean };

function startGrepWorker(file: FileHandle, size: number, pattern: RegExp, display: Display, signal: AbortSignal | undefined, resolveFilter: (incomplete: boolean) => void): GrepState | undefined {
	let worker: Worker;
	try {
		worker = new Worker(GREP_WORKER, { eval: true, resourceLimits: { maxOldGenerationSizeMb: GREP_WORKER_OLD_GENERATION_MB, maxYoungGenerationSizeMb: GREP_WORKER_YOUNG_GENERATION_MB }, workerData: {
			fd: file.fd, start: header("stdout", 0).length, size, source: pattern.source, flags: pattern.flags,
			lineLimit: MAX_GREP_LINE_BYTES, displayLimit: MAX_BYTES, tail: display.isTail,
		} });
	} catch { resolveFilter(true); return undefined; }
	let done = false;
	let timer = setTimeout(() => finish(true), GREP_TIMEOUT_MS);
	const finish = (incomplete: boolean) => {
		if (done) return;
		done = true;
		clearTimeout(timer);
		signal?.removeEventListener("abort", abort);
		void worker.terminate().then(() => resolveFilter(incomplete), () => resolveFilter(true));
	};
	const abort = () => finish(true);
	const progress = () => { clearTimeout(timer); timer = setTimeout(() => finish(true), GREP_TIMEOUT_MS); };
	signal?.addEventListener("abort", abort, { once: true });
	return { worker, finish, progress, isDone: () => done };
}

function handleGrepMessage(message: GrepMessage, worker: Worker, display: Display, finish: (incomplete: boolean) => void, progress: () => void): void {
	if (message.items) {
		for (const item of message.items) { display.matched = true; display.addLine(item.text, item.clipped); }
		progress();
		worker.postMessage(null);
	} else if (message.progress) progress();
	else if (message.done) finish(!!message.incomplete);
	else if (message.error) finish(true);
}

