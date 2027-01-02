import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeProfile, validateOverride, FIELD_TABLE } from "./merge.ts";
import { loadProfiles } from "./load.ts";
import { validateProfile } from "./validate.ts";
import type { Profile, LoadContext } from "./schema.ts";

// Base profile for unit tests (matches bundled elma structure)
const BASE_PROFILE: Profile = {
  name: "elma",
  role: "Skill & Agent Authoring Specialist",
  risk: { value: "critical", reason: "derived from highest-ranked skill: writing-skills = critical" },
  persona: "You are a skill and agent authoring specialist.",
  core_mission: "Author, audit, and validate agent skills and profiles.",
  when_to_use: "Creating, editing, or auditing skills and agent profiles.",
  subagent_types: ["worker", "reviewer"],
  skills: [
    { aas: "prompt-engineering", description: "Design and debug prompts" },
    { aas: "ai-agents-architect", description: "Design agent architectures" },
    { aas: "skill-security-audit", description: "Audit skills for security" },
    { aas: "agent-evaluation", description: "Evaluate agent performance" },
    { path: "/home/user/skills/creating-skills/SKILL.md", description: "Authoring workflow" },
  ],
  boundary_rules: ["Does NOT write application or frontend code"],
  output_standards: ["Provide rationale for design choices"],
  expectations: ["Use creating-skills as the primary skill"],
  expertise_keywords: ["Skill authoring", "Agent design"],
  self_verification_checklist: ["Verify all skills load correctly"],
  content: "Additional profile content.",
};

// ========== Unit tests: mergeProfile ==========

test("mergeProfile: string replace (a)", () => {
  const override = { name: "elma", role: "New Role" };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.role, "New Role");
  assert.equal(merged.name, "elma"); // name stays base
});

test("mergeProfile: string append with \\n\\n join (a)", () => {
  const override = { name: "elma", "persona+": "Extra persona text." };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.persona, `${BASE_PROFILE.persona}\n\nExtra persona text.`);
});

test("mergeProfile: append to absent optional field (a)", () => {
  const baseNoContent: Profile = { ...BASE_PROFILE };
  delete (baseNoContent as any).content;
  const override = { name: "elma", content: "New content." };
  const merged = mergeProfile(baseNoContent, override);
  assert.equal(merged.content, "New content.");
});

test("mergeProfile: name+ refused by validateOverride (b)", () => {
  const override = { name: "elma", "name+": "Extra" };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field.includes("name") && p.message.includes("does not allow suffix")));
});

test("mergeProfile: role+ refused by validateOverride (b)", () => {
  const override = { name: "elma", "role+": "Extra" };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
});

test("mergeProfile: persona- refused by validateOverride (b)", () => {
  const override = { name: "elma", "persona-": "remove" };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
});

test("mergeProfile: list replace (c)", () => {
  const override = { name: "elma", boundary_rules: ["Rule 1", "Rule 2"] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.deepEqual(merged.boundary_rules, ["Rule 1", "Rule 2"]);
});

test("mergeProfile: list append (c)", () => {
  const override = { name: "elma", "boundary_rules+": ["New Rule"] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.deepEqual(merged.boundary_rules, [...BASE_PROFILE.boundary_rules, "New Rule"]);
});

test("mergeProfile: list remove (c)", () => {
  const override = { name: "elma", "boundary_rules-": ["Does NOT write application or frontend code"] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.deepEqual(merged.boundary_rules, []);
});

test("mergeProfile: all three list ops in one file, order replace then append then remove (c)", () => {
  // Base: [Foo, bar, baz] -> replace with [Foo], append [bar], remove [bar] -> [Foo]
  const base: Profile = { ...BASE_PROFILE, boundary_rules: ["Foo", "bar", "baz"] };
  const override = {
    name: "elma",
    boundary_rules: ["Foo"],
    "boundary_rules+": ["bar"],
    "boundary_rules-": ["bar"],
  };
  const merged = mergeProfile(base, override);
  assert.deepEqual(merged.boundary_rules, ["Foo"]);
});

test("mergeProfile: skill removal by aas, ignoring description (d)", () => {
  const override = { name: "elma", "skills-": [{ aas: "prompt-engineering", description: "Different desc" }] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.skills.length, 4);
  assert.ok(!merged.skills.some((s: any) => s.aas === "prompt-engineering"));
});

test("mergeProfile: skill removal by path, ignoring description (d)", () => {
  const override = { name: "elma", "skills-": [{ path: "/home/user/skills/creating-skills/SKILL.md", description: "Different" }] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.skills.length, 4);
  assert.ok(!merged.skills.some((s: any) => s.path === "/home/user/skills/creating-skills/SKILL.md"));
});

test("mergeProfile: skill removal item matching nothing is ignored (e)", () => {
  const override = { name: "elma", "skills-": [{ aas: "nonexistent" }] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.skills.length, 5); // all skills remain
});

test("mergeProfile: risk deep merge with reason+ appends (f)", () => {
  const override = { name: "elma", risk: { "reason+": "Consumer note." } };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.risk.value, "critical");
  assert.equal(merged.risk.reason, `${BASE_PROFILE.risk.reason}\n\nConsumer note.`);
});

test("mergeProfile: risk deep merge with value replace (f)", () => {
  const override = { name: "elma", risk: { value: "safe" } };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.risk.value, "safe");
  assert.equal(merged.risk.reason, BASE_PROFILE.risk.reason); // omitted field keeps base
});

test("mergeProfile: risk value+ refused by merged-result check (f)", () => {
  const override = { name: "elma", risk: { "value+": "safe" } };
  const partialCheck = validateOverride("test.yaml", override);
  assert.equal(partialCheck.valid, true); // value+ is allowed by partial check (string rule)
  const merged = mergeProfile(BASE_PROFILE, override);
  const finalCheck = validateProfile("test.yaml", merged);
  assert.equal(finalCheck.valid, false); // appended value not in RISK_VALUES
  assert.ok(finalCheck.problems.some((p) => p.field === "risk.value"));
});

test("mergeProfile: partial override file (only name and skills+) loads and merges (g)", () => {
  const override = { name: "elma", "skills+": [{ aas: "typescript-pro", description: "Project language" }] };
  const partialCheck = validateOverride("test.yaml", override);
  assert.equal(partialCheck.valid, true);
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.skills.length, 6);
  assert.ok(merged.skills.some((s: any) => s.aas === "typescript-pro"));
});

test("mergeProfile: full-copy override gives same result as before (h)", () => {
  // Full-copy override with plain keys should produce same result as replacement
  const fullCopy: Profile = {
    name: "elma",
    role: "New Role",
    risk: { value: "safe", reason: "All safe" },
    persona: "New persona.",
    core_mission: "New mission.",
    when_to_use: "New when.",
    subagent_types: ["reviewer"],
    skills: [{ aas: "new-skill" }],
    boundary_rules: ["New rule"],
    output_standards: ["New standard"],
    expectations: ["New expectation"],
    expertise_keywords: ["New keyword"],
    self_verification_checklist: ["New check"],
    content: "New content.",
  };
  const override = { ...fullCopy };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.deepEqual(merged, fullCopy);
});

test("mergeProfile: null clears optional string (m)", () => {
  const override = { name: "elma", when_to_use: null };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.when_to_use, undefined);
});

test("mergeProfile: null clears optional list (m)", () => {
  const override = { name: "elma", output_standards: null };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.output_standards, undefined);
});

test("mergeProfile: null clears field inside risk (m)", () => {
  const override = { name: "elma", risk: { reason: null } };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.risk.value, "critical");
  assert.equal(merged.risk.reason, undefined);
});

test("mergeProfile: skills null with skills+ gives only new skills (n)", () => {
  const override = { name: "elma", skills: null, "skills+": [{ aas: "typescript-pro" }] };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.skills.length, 1);
  assert.equal((merged.skills[0] as any).aas, "typescript-pro");
});

test("mergeProfile: string 'undefined' kept as text, not sentinel (q)", () => {
  const override = { name: "elma", when_to_use: "undefined" };
  const merged = mergeProfile(BASE_PROFILE, override);
  assert.equal(merged.when_to_use, "undefined");
});

// ========== Unit tests: validateOverride ==========

test("validateOverride: name: null refused (p)", () => {
  const override = { name: null };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "name" && p.message.includes("may not be null")));
});

test("validateOverride: skills+: null refused (p)", () => {
  const override = { name: "elma", "skills+": null };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
});

test("validateOverride: skills-: null refused (p)", () => {
  const override = { name: "elma", "skills-": null };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, false);
});

test("validateOverride: required fields may be absent (plan 2c)", () => {
  const override = { name: "elma", "skills+": [{ aas: "new-skill" }] };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, true);
});

test("validateOverride: plain key null allowed except name (plan 2d)", () => {
  const override = { name: "elma", persona: null, "skills+": [{ aas: "x" }] };
  const result = validateOverride("test.yaml", override);
  assert.equal(result.valid, true);
});

// ========== Integration tests: loadProfiles ==========

async function createFixture(name: string, profiles: Record<string, string>): Promise<{ context: LoadContext; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), `agent-profiles-merge-${name}-`));
  const cwd = join(dir, "workspace");
  const home = join(dir, "home");
  
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  
  const profilesDir = join(cwd, "profiles");
  await mkdir(profilesDir, { recursive: true });
  
  // Inject fixture profiles through config file so loading never depends on cwd.
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  await writeFile(join(home, ".pi", "agent", "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(profilesDir)}\n`);
  
  for (const [filename, content] of Object.entries(profiles)) {
    await writeFile(join(profilesDir, filename), content);
  }

  const context: LoadContext = { cwd, home, env: { HOME: home } };
  const cleanup = async () => { await rm(dir, { recursive: true, force: true }); };
  return { context, cleanup };
}

const VALID_OVERRIDE_YAML = `
name: elma
role: Override Role
risk:
  value: safe
  reason: All safe
persona: Override persona.
core_mission: Override mission.
when_to_use: Override when.
subagent_types: [reviewer]
skills:
  - aas: override-skill
boundary_rules:
  - Override rule
expectations:
  - Override expectation
expertise_keywords:
  - Override keyword
`;

test("loadProfiles: partial override loads and merges (g integration)", async () => {
  const overrideYaml = `
name: elma
skills+:
  - aas: typescript-pro
    description: Project language
`;
  const { context, cleanup } = await createFixture("partial-override", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 0);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.ok(elma!.profile.skills.some((s: any) => s.aas === "typescript-pro"));
    assert.ok(elma!.profile.skills.some((s: any) => s.aas === "prompt-engineering")); // base skill remains
  } finally {
    await cleanup();
  }
});

test("loadProfiles: full-copy override gives same result as before (h integration)", async () => {
  const { context, cleanup } = await createFixture("full-copy", { "elma.yaml": VALID_OVERRIDE_YAML });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 0);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.role, "Override Role");
    assert.equal(elma!.profile.risk.value, "safe");
  } finally {
    await cleanup();
  }
});

test("loadProfiles: two override directories layer in order (i)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agent-profiles-layer-"));
  const cwd = join(dir, "workspace");
  const home = join(dir, "home");
  const profilesDir1 = join(cwd, "profiles1");
  const profilesDir2 = join(cwd, "profiles2");
  
  await mkdir(profilesDir1, { recursive: true });
  await mkdir(profilesDir2, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  
  // First override: role "First Override"
  await writeFile(join(profilesDir1, "elma.yaml"), VALID_OVERRIDE_YAML.replace("role: Override Role", "role: First Override"));
  // Second override: role "Second Override" (layers on top of first)
  await writeFile(join(profilesDir2, "elma.yaml"), VALID_OVERRIDE_YAML.replace("role: Override Role", "role: Second Override"));
  
  await writeFile(join(home, ".pi", "agent", "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(profilesDir1)}\n  - ${JSON.stringify(profilesDir2)}\n`);
  
  const context: LoadContext = { cwd, home, env: { HOME: home } };
  
  try {
    const result = loadProfiles(context);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.role, "Second Override"); // second override wins
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("loadProfiles: invalid override is skipped, base profile survives, file appears in skipped (j)", async () => {
  // Override with invalid risk value
  const invalidOverride = VALID_OVERRIDE_YAML.replace("value: safe", "value: invalid_risk");
  const { context, cleanup } = await createFixture("invalid-override", { "elma.yaml": invalidOverride });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].filePath.includes("elma.yaml"));
    assert.ok(result.skipped[0].reason.includes("invalid"));
    
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.role, "Skill & Agent Authoring Specialist"); // base role survives
  } finally {
    await cleanup();
  }
});

test("loadProfiles: suffixed key in new profile file is refused (k)", async () => {
  // New profile (name doesn't match bundled) with suffixed key
  const newYaml = `
name: brand-new-profile
role: New Profile
risk:
  value: safe
  reason: Safe
persona: New persona.
core_mission: New mission.
subagent_types: [worker]
skills:
  - aas: new-skill
boundary_rules:
  - New rule
expectations:
  - New expectation
"skills+":
  - aas: another-skill
`;
  const { context, cleanup } = await createFixture("new-with-suffix", { "new-profile.yaml": newYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].filePath.includes("new-profile.yaml"));
    assert.ok(result.skipped[0].reason.includes("unknown field"));
    assert.ok(!result.profiles.some((p) => p.profile.name === "brand-new-profile"));
  } finally {
    await cleanup();
  }
});

test("loadProfiles: null, ~, and empty value each clear optional string (m integration)", async () => {
  const yamlNull = VALID_OVERRIDE_YAML.replace("when_to_use: Override when.", "when_to_use: null");
  const yamlTilde = VALID_OVERRIDE_YAML.replace("when_to_use: Override when.", "when_to_use: ~");
  const yamlEmpty = VALID_OVERRIDE_YAML.replace("when_to_use: Override when.", "when_to_use:");
  
  for (const [name, yaml] of [["null", yamlNull], ["tilde", yamlTilde], ["empty", yamlEmpty]] as const) {
    const { context, cleanup } = await createFixture(`null-clear-${name}`, { "elma.yaml": yaml });
    try {
      const result = loadProfiles(context);
      const elma = result.profiles.find((p) => p.profile.name === "elma");
      assert.ok(elma);
      assert.equal(elma!.profile.when_to_use, undefined);
    } finally {
      await cleanup();
    }
  }
});

test("loadProfiles: null clears field inside risk (m integration)", async () => {
  const overrideYaml = VALID_OVERRIDE_YAML.replace("reason: All safe", "reason: null");
  const { context, cleanup } = await createFixture("null-risk-reason", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    // Clearing required risk.reason causes merged result to fail validation, so override is skipped
    assert.equal(result.skipped.length, 1);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.risk.reason, "derived from highest-ranked skill: writing-skills = critical"); // base survives
  } finally {
    await cleanup();
  }
});

test("loadProfiles: clearing required field skips override and keeps base (o)", async () => {
  // persona: null -> merged result lacks persona (required) -> override skipped
  const overrideYaml = VALID_OVERRIDE_YAML.replace("persona: Override persona.", "persona: null");
  const { context, cleanup } = await createFixture("null-persona", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    // Base persona survives (full bundled elma persona text)
    assert.ok(elma!.profile.persona.includes("You are a skill and agent authoring specialist"));
    assert.ok(elma!.profile.persona.length > "Override persona.".length);
  } finally {
    await cleanup();
  }
});

test("loadProfiles: clearing risk skips override and keeps base (o)", async () => {
  const overrideYaml = VALID_OVERRIDE_YAML.replace(/risk:\n  value: safe\n  reason: All safe/, "risk: null");
  const { context, cleanup } = await createFixture("null-risk", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.risk.value, "critical"); // base survives
  } finally {
    await cleanup();
  }
});

test("loadProfiles: clearing subagent_types skips override and keeps base (o)", async () => {
  const overrideYaml = VALID_OVERRIDE_YAML.replace("subagent_types: [reviewer]", "subagent_types: ~");
  const { context, cleanup } = await createFixture("null-subagent", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.ok(elma!.profile.subagent_types.includes("worker")); // base survives
  } finally {
    await cleanup();
  }
});

test("loadProfiles: name: null refused and skipped (p integration)", async () => {
  const overrideYaml = VALID_OVERRIDE_YAML.replace("name: elma", "name: null");
  const { context, cleanup } = await createFixture("null-name", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    // name: null is not an override (name is not a string), so it's treated as a new profile
    // and fails validation (name missing) -> skipped
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].filePath.includes("elma.yaml"));
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma); // bundled elma still loads
  } finally {
    await cleanup();
  }
});

test("loadProfiles: skills+: null refused and skipped (p integration)", async () => {
  const overrideYaml = `
name: elma
skills+: null
`;
  const { context, cleanup } = await createFixture("null-skills-plus", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].reason.includes("may not be null"));
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.skills.length, 5); // base skills remain
  } finally {
    await cleanup();
  }
});

test("loadProfiles: new profile without risk or subagent_types is refused (r)", async () => {
  const newYaml = `
name: brand-new-profile
role: New Profile
persona: New persona.
core_mission: New mission.
skills:
  - aas: new-skill
boundary_rules:
  - New rule
expectations:
  - New expectation
`;
  const { context, cleanup } = await createFixture("new-missing-fields", { "new-profile.yaml": newYaml });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].reason.includes("required field missing"));
    assert.ok(!result.profiles.some((p) => p.profile.name === "brand-new-profile"));
  } finally {
    await cleanup();
  }
});

test("loadProfiles: records sources for merged profiles", async () => {
  const overrideYaml = `
name: elma
skills+:
  - aas: typescript-pro
`;
  const { context, cleanup } = await createFixture("sources", { "elma.yaml": overrideYaml });
  
  try {
    const result = loadProfiles(context);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.ok(Array.isArray(elma!.sources));
    assert.equal(elma!.sources.length, 2); // bundled + override
    assert.ok(elma!.filePath.includes("elma.yaml")); // last file that changed
  } finally {
    await cleanup();
  }
});

test("validateProfile: new profile without risk is refused (r)", () => {
  const profileWithoutRisk = { ...BASE_PROFILE };
  delete (profileWithoutRisk as any).risk;
  const result = validateProfile("test.yaml", profileWithoutRisk);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "risk" && p.message.includes("required field missing")));
});

test("validateProfile: new profile without subagent_types is refused (r)", () => {
  const profileWithoutSubagent = { ...BASE_PROFILE };
  delete (profileWithoutSubagent as any).subagent_types;
  const result = validateProfile("test.yaml", profileWithoutSubagent);
  assert.equal(result.valid, false);
  assert.ok(result.problems.some((p) => p.field === "subagent_types" && p.message.includes("required field missing")));
});
