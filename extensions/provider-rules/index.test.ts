// Tests for the extension entry point: loading, rule application and truncation recovery, run
// against a fake ExtensionAPI and an isolated HOME so no personal config is read.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import providerRules from "./index.ts";
import { limitMessage, RECOVERY_CUSTOM_TYPE } from "./recovery.ts";

type Handler = (event: any, ctx: any) => unknown;

const CONFIG = `{
  "providers": { "strata": { "sequentialSubagents": true, "text": { "sequentialSubagents": "Run one subagent at a time." } } },
  "localProviders": ["strata"],
  "recovery": { "prompt": "Work through the task one at a time.", "maxAttempts": 2, "thinkingLevel": "low" }
}`;

interface Harness {
	handlers: Map<string, Handler>;
	commands: Map<string, { handler: (args: string, ctx: any) => Promise<void> }>;
	levels: string[];
	notes: { text: string; level: string }[];
	ctx: any;
}

function install(): Harness {
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
	const levels: string[] = [];
	const notes: { text: string; level: string }[] = [];
	const api = {
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		registerCommand: (name: string, def: { handler: (args: string, ctx: any) => Promise<void> }) => commands.set(name, def),
		setThinkingLevel: (level: string) => levels.push(level),
		getThinkingLevel: () => "high",
	} as unknown as ExtensionAPI;
	providerRules(api);
	const ctx = {
		hasUI: true,
		ui: { notify: (text: string, level: string) => notes.push({ text, level }) },
		model: { provider: "strata", id: "qwen" },
		thinkingLevel: "high",
	};
	return { handlers, commands, levels, notes, ctx };
}

function truncatedTurn() {
	return {
		outcome: "completed",
		message: { role: "assistant", stopReason: "length", content: [{ type: "thinking" }] },
		toolResults: [],
		entries: [{ type: "existing" }],
		messageEntryId: "m1",
	};
}

describe("provider-rules extension", () => {
	let home: string;
	let savedHome: string | undefined;

	beforeEach(async () => {
		savedHome = process.env.HOME;
		home = await mkdtemp(join(tmpdir(), "provider-rules-index-"));
		process.env.HOME = home;
		await mkdir(join(home, ".pi", "agent"), { recursive: true });
	});

	afterEach(async () => {
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
		await rm(home, { recursive: true, force: true });
	});

	const writeConfig = (text: string) => writeFile(join(home, ".pi", "agent", "provider-rules.jsonc"), text);

	test("registers its hooks and the command", () => {
		const h = install();
		for (const name of ["session_start", "before_agent_start", "turn_end", "agent_settled"]) assert.ok(h.handlers.has(name), name);
		assert.ok(h.commands.has("provider-rules"));
	});

	test("a missing config is silent and changes nothing", async () => {
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const sections: Record<string, string> = {};
		h.handlers.get("before_agent_start")!({ systemPromptOptions: { sections } }, h.ctx);
		assert.deepEqual(sections, {});
		assert.deepEqual(h.notes, []);
	});

	test("session_start loads the config and before_agent_start applies the rules", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const sections: Record<string, string> = {};
		h.handlers.get("before_agent_start")!({ systemPromptOptions: { sections } }, h.ctx);
		assert.ok(Object.values(sections).includes("Run one subagent at a time."));
	});

	test("a config with problems is reported as a warning", async () => {
		await writeConfig(`{ "localProviders": "nope" }`);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		assert.ok(h.notes.some((note) => note.level === "warning"));
	});

	test("turn_end reverts a thinking-only truncation and continues with the recovery prompt", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const result = (await h.handlers.get("turn_end")!(truncatedTurn(), h.ctx)) as any;
		assert.equal(result.continue, true);
		assert.deepEqual(result.entries[0], { type: "existing" });
		assert.deepEqual(result.entries[1], { type: "context_edit", targetId: "m1", replacement: null });
		assert.equal(result.entries[2].customType, RECOVERY_CUSTOM_TYPE);
		assert.equal(result.entries[2].content, "Work through the task one at a time.");
		assert.deepEqual(h.levels, ["low"]);
	});

	test("turn_end ignores a model that is not a local provider", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const ctx = { ...h.ctx, model: { provider: "cloud", id: "big" } };
		assert.equal(await h.handlers.get("turn_end")!(truncatedTurn(), ctx), undefined);
		assert.deepEqual(h.levels, []);
	});

	test("turn_end ignores a normal response", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const turn = { ...truncatedTurn(), message: { role: "assistant", stopReason: "stop", content: [{ type: "text" }] } };
		assert.equal(await h.handlers.get("turn_end")!(turn, h.ctx), undefined);
	});

	test("turn_end stops after the attempt limit and reports it once", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		const turn = h.handlers.get("turn_end")!;
		await turn(truncatedTurn(), h.ctx);
		await turn(truncatedTurn(), h.ctx);
		assert.equal(await turn(truncatedTurn(), h.ctx), undefined);
		assert.equal(await turn(truncatedTurn(), h.ctx), undefined);
		assert.equal(h.notes.filter((note) => note.text.includes(limitMessage(2))).length, 1);
	});

	test("agent_settled restores a lowered thinking level", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		await h.handlers.get("turn_end")!(truncatedTurn(), h.ctx);
		await h.handlers.get("agent_settled")!({}, h.ctx);
		assert.deepEqual(h.levels, ["low", "high"]);
		await h.handlers.get("agent_settled")!({}, h.ctx);
		assert.deepEqual(h.levels, ["low", "high"]);
	});

	test("a failed re-read drops the previous rules and reports a problem", async () => {
		await writeConfig(CONFIG);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		// A directory cannot be read as a file: the read fails with EISDIR, not ENOENT.
		const broken = join(home, "broken.jsonc");
		await mkdir(broken);
		await h.commands.get("provider-rules")!.handler(broken, h.ctx);

		const sections: Record<string, string> = {};
		h.handlers.get("before_agent_start")!({ systemPromptOptions: { sections } }, h.ctx);
		assert.deepEqual(sections, {});
		assert.equal(await h.handlers.get("turn_end")!(truncatedTurn(), h.ctx), undefined);
		assert.ok(h.notes.some((note) => note.level === "error" && note.text.startsWith("provider-rules: ") && note.text.includes("EISDIR")));
		const report = h.notes.at(-1)!;
		assert.ok(report.text.includes(broken));
		assert.ok(report.text.includes("problems:"));
		assert.ok(report.text.includes("EISDIR"));
	});

	test("a config with a syntax error is reported as an error and applies no rules", async () => {
		await writeConfig(`{ "providers": `);
		const h = install();
		await h.handlers.get("session_start")!({}, h.ctx);
		assert.ok(h.notes.some((note) => note.level === "error" && note.text.includes("not valid JSONC")));
	});

	test("without a UI the messages go to stderr", async () => {
		await writeConfig(`{ "localProviders": "nope" }`);
		const h = install();
		const writes: string[] = [];
		const original = process.stderr.write;
		process.stderr.write = ((chunk: string) => { writes.push(String(chunk)); return true; }) as typeof process.stderr.write;
		try {
			await h.handlers.get("session_start")!({}, { ...h.ctx, hasUI: false, ui: undefined });
		} finally {
			process.stderr.write = original;
		}
		assert.deepEqual(h.notes, []);
		assert.ok(writes.some((text) => text.includes("localProviders: must be an array of provider ids.")));
	});

	test("the command re-reads a config path given as its argument", async () => {
		const path = join(home, "other.jsonc");
		await writeFile(path, CONFIG);
		const h = install();
		await h.commands.get("provider-rules")!.handler(path, h.ctx);
		const report = h.notes.at(-1)!;
		assert.equal(report.level, "info");
		assert.ok(report.text.includes(path));
	});
});
