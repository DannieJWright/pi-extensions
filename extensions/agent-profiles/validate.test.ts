import { test } from "node:test";
import assert from "node:assert/strict";
import { validateProfile, validateYAMLFile } from "./validate.ts";
import type { Profile } from "./schema.ts";

const VALID_PROFILE: Profile = {
  name: "test",
  role: "Tester",
  risk: { value: "safe", reason: "all skills are safe" },
  persona: "You are a tester.",
  core_mission: "Test everything thoroughly.",
  subagent_types: ["worker", "reviewer"],
  skills: [
    { aas: "prompt-engineering", description: "Design prompts" },
    { path: "/home/user/skills/test/SKILL.md", description: "Test skill" },
  ],
  boundary_rules: ["Does NOT write code"],
  expectations: ["Test thoroughly"],
};

test("validateProfile accepts a valid profile", () => {
  const result = validateProfile("test.yaml", VALID_PROFILE);
  assert.equal(result.valid, true);
  assert.deepEqual(result.problems, []);
});

test("validateProfile rejects non-object top level", () => {
  const result = validateProfile("test.yaml", "not an object");
  assert.equal(result.valid, false);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].field, "root");
});

test("validateProfile rejects null top level", () => {
  const result = validateProfile("test.yaml", null);
  assert.equal(result.valid, false);
  assert.equal(result.problems[0].field, "root");
});

test("validateProfile rejects array top level", () => {
  const result = validateProfile("test.yaml", [1, 2, 3]);
  assert.equal(result.valid, false);
  assert.equal(result.problems[0].field, "root");
});

test("validateProfile reports missing required fields", () => {
  const incomplete = { ...VALID_PROFILE };
  delete (incomplete as any).role;
  delete (incomplete as any).persona;
  
  const result = validateProfile("test.yaml", incomplete);
  assert.equal(result.valid, false);
  
  const fields = result.problems.map((p) => p.field);
  assert.ok(fields.includes("role"));
  assert.ok(fields.includes("persona"));
});

test("validateProfile reports empty required string fields", () => {
  const invalid = { ...VALID_PROFILE, persona: "" };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "persona"));
});

test("validateProfile reports empty required list fields", () => {
  const invalid = { ...VALID_PROFILE, skills: [] };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "skills"));
});

test("validateProfile reports invalid risk.value", () => {
  const invalid = { ...VALID_PROFILE, risk: { value: "invalid", reason: "test" } };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "risk.value"));
});

test("validateProfile reports missing risk.reason", () => {
  const invalid = { ...VALID_PROFILE, risk: { value: "safe" } };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "risk.reason"));
});

test("validateProfile reports empty risk.reason", () => {
  const invalid = { ...VALID_PROFILE, risk: { value: "safe", reason: "" } };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "risk.reason"));
});

test("validateProfile reports empty subagent_types list", () => {
  const invalid = { ...VALID_PROFILE, subagent_types: [] };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "subagent_types"));
});

test("validateProfile reports non-string subagent_types entries", () => {
  const invalid = { ...VALID_PROFILE, subagent_types: [1, 2] };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "subagent_types"));
});

test("validateProfile reports skill entry with both aas and path", () => {
  const invalid = {
    ...VALID_PROFILE,
    skills: [{ aas: "test", path: "/home/user/skills/test/SKILL.md" }],
  };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.message.includes("both 'aas' and 'path'")));
});

test("validateProfile reports skill entry with neither aas nor path", () => {
  const invalid = {
    ...VALID_PROFILE,
    skills: [{ description: "missing both" }],
  };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.message.includes("either 'aas' or 'path'")));
});

test("validateProfile reports invalid aas value", () => {
  const invalid = {
    ...VALID_PROFILE,
    skills: [{ aas: "invalid aas!" }],
  };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field.includes("aas")));
});

test("validateProfile reports relative path in skill entry", () => {
  const invalid = {
    ...VALID_PROFILE,
    skills: [{ path: "relative/path/SKILL.md" }],
  };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field.includes("path")));
});

test("validateProfile accepts tilde-prefixed path", () => {
  const valid = {
    ...VALID_PROFILE,
    skills: [{ path: "~/skills/test/SKILL.md" }],
  };
  const result = validateProfile("test.yaml", valid);
  assert.equal(result.valid, true);
});

test("validateProfile reports unknown top-level fields as warnings", () => {
  const invalid = { ...VALID_PROFILE, unknown_field: "should be warning" };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "unknown_field"));
});

test("validateProfile reports invalid when_to_use type", () => {
  const invalid = { ...VALID_PROFILE, when_to_use: 123 };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "when_to_use"));
});

test("validateProfile reports invalid content type", () => {
  const invalid = { ...VALID_PROFILE, content: 123 };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "content"));
});

test("validateProfile reports invalid output_standards type", () => {
  const invalid = { ...VALID_PROFILE, output_standards: "not a list" };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "output_standards"));
});

test("validateProfile reports invalid expertise_keywords type", () => {
  const invalid = { ...VALID_PROFILE, expertise_keywords: "not a list" };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "expertise_keywords"));
});

test("validateProfile reports invalid self_verification_checklist type", () => {
  const invalid = { ...VALID_PROFILE, self_verification_checklist: "not a list" };
  const result = validateProfile("test.yaml", invalid);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "self_verification_checklist"));
});

test("validateYAMLFile parses and validates valid YAML", () => {
  const yamlContent = `
name: test
role: Tester
risk:
  value: safe
  reason: test
persona: You are a tester.
core_mission: Test everything.
subagent_types: [worker, reviewer]
skills:
  - aas: prompt-engineering
boundary_rules:
  - Does NOT write code
expectations:
  - Test thoroughly
`;
  const result = validateYAMLFile("test.yaml", yamlContent);
  assert.equal(result.valid, true);
});

test("validateYAMLFile reports parse errors", () => {
  const yamlContent = "name: test\nrole: Tester\n  bad indentation: here";
  const result = validateYAMLFile("test.yaml", yamlContent);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "yaml" && p.message.includes("parse error")));
});