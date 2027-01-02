import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import extension from "./index.ts";
import type { LoadContext } from "./schema.ts";

const VALID_PROFILE_YAML = `
name: elma
role: Skill & Agent Authoring Specialist
risk:
  value: critical
  reason: derived from highest-ranked skill
persona: You are a skill and agent authoring specialist.
core_mission: Author, audit, and validate agent skills and profiles.
when_to_use: Creating, editing, or auditing skills and agent profiles.
subagent_types: [worker, reviewer]
skills:
  - aas: prompt-engineering
    description: Design and debug prompts
  - path: ~/skills/creating/SKILL.md
    description: The authoring workflow
boundary_rules:
  - Does NOT write application or frontend code
expectations:
  - Use creating-skills as the primary skill
expertise_keywords:
  - Skill authoring
`;

const tools: Record<string, any> = {};
extension({ registerTool: (tool: any) => { tools[tool.name] = tool; } } as unknown as Parameters<typeof extension>[0]);

const textOf = (result: any): string => result.content.map((part: any) => part.text).join("");

async function createFixture(name: string, profiles: Record<string, string>): Promise<{ context: LoadContext; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), `agent-profiles-int-${name}-`));
  const cwd = join(dir, "workspace");
  const home = join(dir, "home");
  const profilesDir = join(cwd, "profiles");
  
  await mkdir(profilesDir, { recursive: true });
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  
  // Inject fixture profiles through the config file so loading never depends on cwd.
  await writeFile(join(home, ".pi", "agent", "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(profilesDir)}\n`);
  
  for (const [filename, content] of Object.entries(profiles)) {
    await writeFile(join(profilesDir, filename), content);
  }

  const context: LoadContext = { cwd, home, env: { HOME: home } };
  const cleanup = async () => { await rm(dir, { recursive: true, force: true }); };
  return { context, cleanup };
}

async function callTool(toolName: string, args: any, context: LoadContext): Promise<any> {
  const tool = tools[toolName];
  const previousHome = process.env.HOME;
  process.env.HOME = context.home;
  
  try {
    const validated = validateToolArguments(tool, { type: "toolCall", id: "test", name: toolName, arguments: args } as any);
    const result = await tool.execute("test", validated, undefined, undefined, { cwd: context.cwd });
    return result;
  } finally {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
  }
}

test("agent_profile_get returns error when both name and role are provided", async () => {
  const { context, cleanup } = await createFixture("bad-selector-both", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", { name: "elma", role: "Specialist" }, context);
    assert.ok(result.isError);
    assert.ok(textOf(result).includes("exactly one"));
  } finally {
    await cleanup();
  }
});

test("agent_profile_get returns error when neither name nor role is provided", async () => {
  const { context, cleanup } = await createFixture("bad-selector-none", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", {}, context);
    assert.ok(result.isError);
    assert.ok(textOf(result).includes("exactly one"));
  } finally {
    await cleanup();
  }
});

test("agent_profile_get returns error for unknown name with available names", async () => {
  const { context, cleanup } = await createFixture("unknown-name", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", { name: "nonexistent" }, context);
    assert.ok(result.isError);
    assert.ok(textOf(result).includes("no profile found"));
    assert.ok(textOf(result).includes("elma"));
  } finally {
    await cleanup();
  }
});

test("agent_profile_get returns profile by name with full content", async () => {
  const { context, cleanup } = await createFixture("get-by-name", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", { name: "elma" }, context);
    assert.ok(!result.isError);
    
    const data = result.structuredContent;
    assert.equal(data.name, "elma");
    assert.equal(data.role, "Skill & Agent Authoring Specialist");
    assert.ok(data.profileMarkdown.includes("Persona"));
    assert.ok(data.profileMarkdown.includes("Core Mission"));
    assert.ok(data.profileMarkdown.includes("Subagent Types"));
    assert.ok(data.profileMarkdown.includes("worker, reviewer"));
    assert.ok(Array.isArray(data.skills));
    assert.ok(Array.isArray(data.lazySkills));
    assert.ok(data.lazySkills.some((s: any) => s.aasId === "prompt-engineering" || s.loadInstruction.includes("prompt-engineering")));
  } finally {
    await cleanup();
  }
});

test("agent_profile_get returns profile by role", async () => {
  const { context, cleanup } = await createFixture("get-by-role", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", { role: "Skill & Agent Authoring Specialist" }, context);
    assert.ok(!result.isError);
    
    const data = result.structuredContent;
    assert.equal(data.name, "elma");
  } finally {
    await cleanup();
  }
});

test("agent_profile_get returns short form when includeContent is false", async () => {
  const { context, cleanup } = await createFixture("short-form", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_get", { name: "elma", includeContent: false }, context);
    assert.ok(!result.isError);
    
    const data = result.structuredContent;
    assert.ok(data.profileMarkdown.includes("Subagent Types"));
    assert.ok(Array.isArray(data.skills));
    assert.equal(data.skills.length, 0);
    assert.ok(data.lazySkills.some((s: any) => s.path === "~/skills/creating/SKILL.md" || s.loadInstruction.includes("~/skills/creating/SKILL.md")));
  } finally {
    await cleanup();
  }
});

test("agent_profile_get handles missing skill file with warning", async () => {
  const profileWithMissingSkill = VALID_PROFILE_YAML.replace("~/skills/creating/SKILL.md", "/nonexistent/skill/SKILL.md");
  const { context, cleanup } = await createFixture("missing-skill", { "elma.yaml": profileWithMissingSkill });
  
  try {
    const result = await callTool("agent_profile_get", { name: "elma" }, context);
    assert.ok(!result.isError);
    
    const data = result.structuredContent;
    assert.ok(Array.isArray(data.skills));
    assert.ok(data.skills.some((s: any) => s.warning && (s.warning.includes("Could not read") || s.warning.includes("not found"))));
  } finally {
    await cleanup();
  }
});

test("agent_profile_list returns all profiles sorted by name", async () => {
  const { context, cleanup } = await createFixture("list", {
    "elma.yaml": VALID_PROFILE_YAML,
    "ryan.yaml": VALID_PROFILE_YAML.replace("name: elma", "name: ryan").replace("role: Skill & Agent Authoring Specialist", "role: Senior Developer").replace("when_to_use: Creating, editing, or auditing skills and agent profiles.", "when_to_use: Reviewing code changes."),
  });
  
  try {
    const result = await callTool("agent_profile_list", {}, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.ok(Array.isArray(data.profiles));
    // Bundled elma/ryan now parse; fixture profiles override their same-name bundled profiles.
    const names = data.profiles.map((p: any) => p.name);
    assert.ok(names.includes("elma"));
    assert.ok(names.includes("holly"));
    assert.ok(names.includes("ryan"));
    for (const p of data.profiles) assert.ok(p.subagent_types);
  } finally {
    await cleanup();
  }
});

test("agent_profile_search returns ranked results", async () => {
  const { context, cleanup } = await createFixture("search", {
    "elma.yaml": VALID_PROFILE_YAML,
    "ryan.yaml": VALID_PROFILE_YAML.replace("name: elma", "name: ryan").replace("role: Skill & Agent Authoring Specialist", "role: Senior Developer").replace("expertise_keywords:\n  - Skill authoring", "expertise_keywords:\n  - Code review"),
  });
  
  try {
    const result = await callTool("agent_profile_search", { query: "skill authoring" }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.ok(Array.isArray(data.results));
    assert.ok(data.results.length > 0);
    assert.equal(data.results[0].name, "elma");
  } finally {
    await cleanup();
  }
});

test("agent_profile_search returns message for no matches", async () => {
  const { context, cleanup } = await createFixture("search-nomatch", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_search", { query: "nonexistentterm" }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.results.length, 0);
    assert.ok(data.message);
    assert.ok(Array.isArray(data.names));
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate returns valid for clean profiles", async () => {
  const { context, cleanup } = await createFixture("validate-clean", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_validate", {}, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, true);
    assert.equal(data.problems.length, 0);
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate reports errors for invalid profiles", async () => {
  const invalidProfile = VALID_PROFILE_YAML.replace("value: critical", "value: invalid");
  const { context, cleanup } = await createFixture("validate-errors", { "elma.yaml": invalidProfile });
  
  try {
    const result = await callTool("agent_profile_validate", {}, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, false);
    assert.ok(data.problems.length > 0);
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate reports skipped profiles as errors", async () => {
  const invalidProfile = VALID_PROFILE_YAML.replace("value: critical", "value: invalid");
  const { context, cleanup } = await createFixture("validate-skipped", { "elma.yaml": VALID_PROFILE_YAML, "invalid.yaml": invalidProfile });
  
  try {
    const result = await callTool("agent_profile_validate", {}, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, false);
    assert.ok(data.problems.some((p: any) => p.field === "load"));
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate accepts path parameter for single file", async () => {
  const { context, cleanup } = await createFixture("validate-path", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const targetPath = join(context.cwd, "profiles", "elma.yaml");
    const result = await callTool("agent_profile_validate", { path: targetPath }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, true);
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate accepts path parameter for directory", async () => {
  const { context, cleanup } = await createFixture("validate-dir", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const targetPath = join(context.cwd, "profiles");
    const result = await callTool("agent_profile_validate", { path: targetPath }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, true);
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate returns error for non-existent path", async () => {
  const { context, cleanup } = await createFixture("validate-badpath", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const result = await callTool("agent_profile_validate", { path: "/nonexistent/path" }, context);
    assert.ok(result.isError);
    assert.ok(textOf(result).includes("does not exist"));
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate path on override file checks against bundled profile (l)", async () => {
  // Fixture elma.yaml has name matching bundled elma, so it should be checked as an override
  const { context, cleanup } = await createFixture("validate-override-path", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const targetPath = join(context.cwd, "profiles", "elma.yaml");
    const result = await callTool("agent_profile_validate", { path: targetPath }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    // VALID_PROFILE_YAML is a full-copy override with valid fields, so merged result should be valid
    assert.equal(data.valid, true);
  } finally {
    await cleanup();
  }
});

test("agent_profile_validate path on override with invalid merged result reports problems (l)", async () => {
  // Override that clears a required field (persona: null) -> merged result invalid -> problems reported
  const invalidOverride = VALID_PROFILE_YAML.replace("persona: You are a skill and agent authoring specialist.", "persona: null");
  const { context, cleanup } = await createFixture("validate-override-invalid", { "elma.yaml": invalidOverride });
  
  try {
    const targetPath = join(context.cwd, "profiles", "elma.yaml");
    const result = await callTool("agent_profile_validate", { path: targetPath }, context);
    assert.ok(!result.isError);
    
    const data = JSON.parse(textOf(result));
    assert.equal(data.valid, false);
    assert.ok(data.problems.length > 0);
    assert.ok(data.problems.some((p: any) => p.field === "persona"));
  } finally {
    await cleanup();
  }
});