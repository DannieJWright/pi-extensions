import test from "node:test";
import assert from "node:assert/strict";
import { toolError, toolReply } from "./tool-reply.ts";

test("toolReply returns one text block, empty details by default, and no error flag", () => {
	assert.deepEqual(toolReply("done"), { content: [{ type: "text", text: "done" }], details: {} });
	assert.deepEqual(toolReply("done", { ok: true }).details, { ok: true });
});

test("toolError names the tool, then the message of an Error", () => {
	assert.deepEqual(toolError("git_r_status", new Error("boom")), { content: [{ type: "text", text: "git_r_status: boom" }], details: {}, isError: true });
});

test("toolError accepts a message string and any other thrown value", () => {
	assert.equal(toolError("ledger_work", "rejected").content[0].text, "ledger_work: rejected");
	assert.equal(toolError("capture_run", 42).content[0].text, "capture_run: 42");
});
