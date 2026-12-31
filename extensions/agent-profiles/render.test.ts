import { test } from "node:test";
import assert from "node:assert/strict";
import { renderProfileMarkdown, renderProfileList, renderSearchResults } from "./render.ts";
import type { Profile } from "./schema.ts";

const FULL_PROFILE: Profile = {
  name: "elma",
  role: "Skill & Agent Authoring Specialist",
  risk: { value: "critical", reason: "derived from highest-ranked skill" },
  persona: "You are a skill and agent authoring specialist.",
  core_mission: "Author, audit, and validate agent skills and profiles.",
  when_to_use: "Creating, editing, or auditing skills and agent profiles.",
  subagent_types: ["worker", "reviewer"],
  skills: [],
  boundary_rules: ["Does NOT write application code", "Does NOT make architecture decisions"],
  output_standards: ["Findings are severity-ordered"],
  expectations: ["Use creating-skills as primary", "Validate all frontmatter"],
  expertise_keywords: ["Skill authoring", "Prompt engineering"],
  self_verification_checklist: ["Pre-deploy checklist run"],
  content: "## Roster Knowledge\n\n| Profile | Strengths |\n|---------|-----------|\n| elma | Skills |",
};

test("renderProfileMarkdown includes all sections for full profile", () => {
  const markdown = renderProfileMarkdown(FULL_PROFILE);
  
  assert.ok(markdown.includes("You are **elma**"));
  assert.ok(markdown.includes("## Persona"));
  assert.ok(markdown.includes("You are a skill and agent authoring specialist."));
  assert.ok(markdown.includes("## Core Mission"));
  assert.ok(markdown.includes("Author, audit, and validate agent skills and profiles."));
  assert.ok(markdown.includes("## When to Use"));
  assert.ok(markdown.includes("Creating, editing, or auditing skills and agent profiles."));
  assert.ok(markdown.includes("## Subagent Types"));
  assert.ok(markdown.includes("worker, reviewer"));
  assert.ok(markdown.includes("## Boundary Rules"));
  assert.ok(markdown.includes("Does NOT write application code"));
  assert.ok(markdown.includes("## Output Standards"));
  assert.ok(markdown.includes("Findings are severity-ordered"));
  assert.ok(markdown.includes("## Expectations"));
  assert.ok(markdown.includes("1. Use creating-skills as primary"));
  assert.ok(markdown.includes("2. Validate all frontmatter"));
  assert.ok(markdown.includes("## Expertise Keywords"));
  assert.ok(markdown.includes("Skill authoring"));
  assert.ok(markdown.includes("## Self-Verification Checklist"));
  assert.ok(markdown.includes("- [ ] Pre-deploy checklist run"));
  assert.ok(markdown.includes("## Roster Knowledge"));
});

test("renderProfileMarkdown omits optional sections when not present", () => {
  const minimal: Profile = {
    name: "test",
    role: "Tester",
    risk: { value: "safe", reason: "test" },
    persona: "You are a tester.",
    core_mission: "Test everything.",
    subagent_types: ["worker"],
    skills: [],
    boundary_rules: ["Does NOT write code"],
    expectations: ["Test thoroughly"],
  };
  
  const markdown = renderProfileMarkdown(minimal);
  
  assert.ok(!markdown.includes("## When to Use"));
  assert.ok(!markdown.includes("## Output Standards"));
  assert.ok(!markdown.includes("## Expertise Keywords"));
  assert.ok(!markdown.includes("## Self-Verification Checklist"));
  assert.ok(!markdown.includes("## Roster Knowledge"));
});

test("renderProfileMarkdown includes preamble with name and role", () => {
  const markdown = renderProfileMarkdown(FULL_PROFILE);
  const lines = markdown.split("\n");
  assert.ok(lines[0].includes("**elma**"));
  assert.ok(lines[0].includes("Skill & Agent Authoring Specialist"));
});

test("renderProfileList formats profiles correctly", () => {
  const profiles = [
    { name: "elma", role: "Author", when_to_use: "Authoring", subagent_types: ["worker"] },
    { name: "ryan", role: "Developer", subagent_types: ["reviewer"] },
  ];
  
  const result = renderProfileList(profiles);
  
  assert.ok(result.includes("**elma**"));
  assert.ok(result.includes("Author"));
  assert.ok(result.includes("Authoring"));
  assert.ok(result.includes("**ryan**"));
  assert.ok(result.includes("Developer"));
  assert.ok(result.includes("Subagent types: worker"));
});

test("renderSearchResults formats results with scores", () => {
  const results = [
    { name: "elma", role: "Author", score: 10, when_to_use: "Authoring" },
    { name: "ryan", role: "Developer", score: 5 },
  ];
  
  const result = renderSearchResults(results);
  
  assert.ok(result.includes("**elma**"));
  assert.ok(result.includes("score: 10"));
  assert.ok(result.includes("**ryan**"));
  assert.ok(result.includes("score: 5"));
});