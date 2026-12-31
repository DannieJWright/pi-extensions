import { test } from "node:test";
import assert from "node:assert/strict";
import { searchProfiles } from "./search.ts";
import type { Profile } from "./schema.ts";

const PROFILE_ELMA: Profile = {
  name: "elma",
  role: "Skill & Agent Authoring Specialist",
  risk: { value: "critical", reason: "test" },
  persona: "You are a skill and agent authoring specialist.",
  core_mission: "Author, audit, and validate agent skills and profiles.",
  when_to_use: "Creating, editing, or auditing skills and agent profiles.",
  subagent_types: ["worker", "reviewer"],
  skills: [],
  boundary_rules: ["Does NOT write code"],
  expectations: ["Test thoroughly"],
  expertise_keywords: ["Skill authoring", "Prompt engineering"],
};

const PROFILE_RYAN: Profile = {
  name: "ryan",
  role: "Senior Developer",
  risk: { value: "critical", reason: "test" },
  persona: "You are a senior developer.",
  core_mission: "Review all code changes and design decisions.",
  subagent_types: ["reviewer"],
  skills: [],
  boundary_rules: ["Does NOT author skills"],
  expectations: ["Review all code"],
  expertise_keywords: ["React", "TypeScript", "Code review"],
};

const PROFILE_NATHAN: Profile = {
  name: "nathan",
  role: "Full-Stack Developer",
  risk: { value: "safe", reason: "test" },
  persona: "You are a full-stack developer.",
  core_mission: "Write and review code.",
  subagent_types: ["worker"],
  skills: [],
  boundary_rules: ["Does NOT architect"],
  expectations: ["Write code"],
  expertise_keywords: ["TypeScript", "Node.js", "React"],
};

const ALL_PROFILES = [PROFILE_ELMA, PROFILE_RYAN, PROFILE_NATHAN];

test("searchProfiles ranks by name exact match with weight 5", () => {
  const result = searchProfiles(ALL_PROFILES, "elma");
  
  assert.ok(result.results.length > 0);
  assert.equal(result.results[0].name, "elma");
  assert.equal(result.results[0].score >= 5, true);
});

test("searchProfiles matches role with weight 4", () => {
  const result = searchProfiles(ALL_PROFILES, "specialist");
  
  assert.ok(result.results.length > 0);
  assert.equal(result.results[0].name, "elma");
});

test("searchProfiles matches expertise_keywords with weight 3", () => {
  const result = searchProfiles(ALL_PROFILES, "TypeScript");
  
  assert.ok(result.results.length > 0);
  const ryanIdx = result.results.findIndex((r) => r.name === "ryan");
  const nathanIdx = result.results.findIndex((r) => r.name === "nathan");
  assert.ok(ryanIdx >= 0 || nathanIdx >= 0);
});

test("searchProfiles matches when_to_use with weight 2", () => {
  const result = searchProfiles(ALL_PROFILES, "creating");
  
  assert.ok(result.results.length > 0);
  assert.equal(result.results[0].name, "elma");
});

test("searchProfiles matches core_mission with weight 1", () => {
  const result = searchProfiles(ALL_PROFILES, "validate");
  
  assert.ok(result.results.length > 0);
  assert.equal(result.results[0].name, "elma");
});

test("searchProfiles splits query on whitespace and punctuation", () => {
  const result = searchProfiles(ALL_PROFILES, "skill authoring");
  
  assert.ok(result.results.length > 0);
  assert.equal(result.results[0].name, "elma");
  assert.ok(result.results[0].score > 5);
});

test("searchProfiles is case-insensitive", () => {
  const resultLower = searchProfiles(ALL_PROFILES, "elma");
  const resultUpper = searchProfiles(ALL_PROFILES, "ELMA");
  
  assert.equal(resultLower.results[0].name, "elma");
  assert.equal(resultUpper.results[0].name, "elma");
});

test("searchProfiles respects limit parameter", () => {
  const result = searchProfiles(ALL_PROFILES, "developer", 1);
  
  assert.equal(result.results.length, 1);
});

test("searchProfiles returns message and names when no results", () => {
  const result = searchProfiles(ALL_PROFILES, "nonexistentterm");
  
  assert.equal(result.results.length, 0);
  assert.ok(result.message);
  assert.ok(result.names);
  assert.equal(result.names.length, 3);
});

test("searchProfiles returns message and names for empty query", () => {
  const result = searchProfiles(ALL_PROFILES, "");
  
  assert.equal(result.results.length, 0);
  assert.ok(result.message);
  assert.ok(result.names);
});

test("searchProfiles sorts by score descending then name ascending", () => {
  const profiles = [
    { ...PROFILE_ELMA, expertise_keywords: ["skill authoring", "prompt engineering"] },
    { ...PROFILE_RYAN, expertise_keywords: ["skill authoring", "react"] },
  ];
  
  const result = searchProfiles(profiles, "skill authoring");
  
  assert.ok(result.results.length >= 2);
  const scores = result.results.map((r) => r.score);
  for (let i = 0; i < scores.length - 1; i++) {
    assert.ok(scores[i] >= scores[i + 1]);
    if (scores[i] === scores[i + 1]) {
      assert.ok(result.results[i].name <= result.results[i + 1].name);
    }
  }
});

test("searchProfiles substring matching works for keywords", () => {
  const result = searchProfiles(ALL_PROFILES, "author");
  
  assert.ok(result.results.length > 0);
  const elmaIdx = result.results.findIndex((r) => r.name === "elma");
  assert.ok(elmaIdx >= 0);
});