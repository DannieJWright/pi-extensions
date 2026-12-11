// Unit tests for term and role normalisation. Every input is a literal string written in the test, so nothing
// here reads a config file, a real home directory, or any live Pi state.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_TERM_LENGTH, normalizeRole, normalizeTerm } from "./config.ts";

test("a term is lowercased with its surrounding punctuation stripped", () => {
	assert.equal(normalizeTerm("Cheap"), "cheap");
	assert.equal(normalizeTerm('"local"'), "local");
	assert.equal(normalizeTerm("(remote),"), "remote");
	assert.equal(normalizeTerm("  dumb  "), "dumb");
	assert.equal(normalizeTerm("low."), "low");
});

test("punctuation inside a name stays part of the term", () => {
	// A model id is matched as written, so only the edges are stripped.
	assert.equal(normalizeTerm("qwen3.8-flash-next,"), "qwen3.8-flash-next");
	assert.equal(normalizeTerm("'low-complexity'"), "low-complexity");
});

test("terms shorter than three characters after stripping are skipped", () => {
	assert.equal(MIN_TERM_LENGTH, 3);
	assert.equal(normalizeTerm("lo"), null);
	assert.equal(normalizeTerm("a"), null);
	assert.equal(normalizeTerm('"x"'), null);
	// Stripping can bring a term below the minimum, which is still a skip.
	assert.equal(normalizeTerm("'ab'"), null);
	assert.equal(normalizeTerm("..."), null);
	// The boundary itself passes: exactly three characters is a usable substring signal.
	assert.equal(normalizeTerm("low"), "low");
	assert.equal(normalizeTerm("'abc'"), "abc");
});

test("one token is normalised as one term; splitting prose into tokens is the caller's job", () => {
	// The skill turns prose into terms before calling the tools, so internal whitespace is not split here.
	assert.equal(normalizeTerm("cheap local"), "cheap local");
});

test("a plural role is reduced to its singular form", () => {
	assert.equal(normalizeRole("reviewers"), "reviewer");
	assert.equal(normalizeRole("workers"), "worker");
	// Both spellings reach the same key, which is what makes the lookup unambiguous.
	assert.equal(normalizeRole("Reviewers"), normalizeRole("reviewer"));
});

test("roles are trimmed and lowercased before the trailing s is removed", () => {
	assert.equal(normalizeRole("  reviewers  "), "reviewer");
	assert.equal(normalizeRole("Scout"), "scout");
	// Only one s is taken off, so this reads oddly but matches the config key through the same function.
	assert.equal(normalizeRole("analysis"), "analysi", "only the final s goes, not the whole is ending");
	assert.equal(normalizeRole("logs"), "log");
});

test("the same function on both sides makes a role match its config key", () => {
	// `process` is normalised on the query side and on the config key alike, so they compare equal.
	assert.equal(normalizeRole("Process"), normalizeRole("process"));
	assert.equal(normalizeRole("PROCESS"), "proces");
	for (const role of ["worker", "reviewer", "scout"]) {
		assert.equal(normalizeRole(role.toUpperCase()), normalizeRole(` ${role} `), `${role}: case and padding do not change the key`);
	}
});

test("a role with no trailing s is left alone", () => {
	assert.equal(normalizeRole("worker"), "worker");
	assert.equal(normalizeRole("github"), "github");
	assert.equal(normalizeRole(""), "");
	assert.equal(normalizeRole("   "), "");
	assert.equal(normalizeRole("s"), "");
});
