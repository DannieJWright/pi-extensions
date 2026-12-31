import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles, findProfileByName, findProfileByRole, listProfileNames, readCustomSkill } from "./load.ts";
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
  - path: /home/user/skills/creating/SKILL.md
    description: The authoring workflow
boundary_rules:
  - Does NOT write application or frontend code
expectations:
  - Use creating-skills as the primary skill
expertise_keywords:
  - Skill authoring
`;

const INVALID_PROFILE_YAML = `
name: invalid
role: Invalid
risk:
  value: invalid_value
  reason: ""
persona: ""
core_mission: Test
subagent_types: []
skills:
  - aas: valid
boundary_rules:
  - Rule
expectations:
  - Expectation
`;

async function createFixture(name: string, profiles: Record<string, string>): Promise<{ context: LoadContext; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), `agent-profiles-${name}-`));
  const cwd = join(dir, "workspace");
  const home = join(dir, "home");
  
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  
  const profilesDir = join(cwd, "profiles");
  await mkdir(profilesDir, { recursive: true });
  
  // Inject fixture profiles through the config file so loading never depends on cwd.
  await mkdir(join(home, ".pi", "agent"), { recursive: true });
  await writeFile(join(home, ".pi", "agent", "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(profilesDir)}\n`);
  
  for (const [filename, content] of Object.entries(profiles)) {
    await writeFile(join(profilesDir, filename), content);
  }

  const context: LoadContext = {
    cwd,
    home,
    env: { HOME: home },
  };

  const cleanup = async () => {
    await rm(dir, { recursive: true, force: true });
  };

  return { context, cleanup };
}

test("loadProfiles loads valid profiles from bundled directory", async () => {
  const { context, cleanup } = await createFixture("basic", {});
  
  try {
    const result = loadProfiles(context);
    // Empty fixture dir: the roster came from the bundled directory, resolved relative to load.ts.
    const names = result.profiles.map((p) => p.profile.name);
    assert.ok(names.includes("elma"));
    assert.ok(names.includes("holly"));
    assert.ok(names.includes("ryan"));
    assert.equal(result.skipped.length, 0);
  } finally {
    await cleanup();
  }
});

test("loadProfiles skips invalid profiles", async () => {
  const { context, cleanup } = await createFixture("invalid", { "elma.yaml": VALID_PROFILE_YAML, "invalid.yaml": INVALID_PROFILE_YAML });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.profiles.length, 3);
    assert.equal(result.skipped.length, 1);
    assert.ok(result.skipped[0].filePath.includes("invalid.yaml"));
  } finally {
    await cleanup();
  }
});

test("loadProfiles loads .yml files as well as .yaml", async () => {
  const { context, cleanup } = await createFixture("yml", { "elma.yml": VALID_PROFILE_YAML });
  
  try {
    const result = loadProfiles(context);
    assert.equal(result.profiles.length, 3);
    assert.ok(result.profiles.some((p) => p.profile.name === "elma"));
  } finally {
    await cleanup();
  }
});

test("loadProfiles ignores subdirectories", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agent-profiles-subdir-"));
  const cwd = join(dir, "workspace");
  const home = join(dir, "home");
  const profilesDir = join(cwd, "profiles");
  
  await mkdir(join(profilesDir, "subdir"), { recursive: true });
  await writeFile(join(profilesDir, "subdir", "subdirghost.yaml"), VALID_PROFILE_YAML.replace("name: elma", "name: subdirghost"));
  await mkdir(home, { recursive: true });
  
  const context: LoadContext = { cwd, home, env: { HOME: home } };
  
  try {
    const result = loadProfiles(context);
    // No config here: bundled profiles load; the subdirectory profile must not appear.
    const names = result.profiles.map((p) => p.profile.name);
    assert.ok(!names.includes("subdirghost"));
    assert.ok(names.includes("elma"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("loadProfiles applies overrides from config directories", async () => {
  const { context, cleanup } = await createFixture(
    "override",
    { "elma.yaml": VALID_PROFILE_YAML }
  );
  
  try {
    const extraDir = join(context.home, "extra-profiles");
    await mkdir(extraDir, { recursive: true });
    
    const overrideProfile = VALID_PROFILE_YAML.replace("role: Skill & Agent Authoring Specialist", "role: Override Role");
    await writeFile(join(extraDir, "elma.yaml"), overrideProfile);
    
    const configPath = join(context.home, ".pi", "agent");
    await mkdir(configPath, { recursive: true });
    await writeFile(join(configPath, "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(join(context.cwd, "profiles"))}\n  - ~/extra-profiles\n`);
    
    const result = loadProfiles(context);
    assert.equal(result.profiles.length, 3);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.role, "Override Role");
  } finally {
    await cleanup();
  }
});

test("loadProfiles handles tilde-prefixed config paths", async () => {
  const { context, cleanup } = await createFixture(
    "tilde",
    { "elma.yaml": VALID_PROFILE_YAML }
  );
  
  try {
    const extraDir = join(context.home, "extra-profiles");
    await mkdir(extraDir, { recursive: true });
    
    const overrideProfile = VALID_PROFILE_YAML.replace("role: Skill & Agent Authoring Specialist", "role: Tilde Role");
    await writeFile(join(extraDir, "elma.yaml"), overrideProfile);
    
    const configPath = join(context.home, ".pi", "agent");
    await mkdir(configPath, { recursive: true });
    await writeFile(join(configPath, "agent-profiles.yaml"), `profile_dirs:\n  - ${JSON.stringify(join(context.cwd, "profiles"))}\n  - ~/extra-profiles\n`);
    
    const result = loadProfiles(context);
    assert.equal(result.profiles.length, 3);
    const elma = result.profiles.find((p) => p.profile.name === "elma");
    assert.ok(elma);
    assert.equal(elma!.profile.role, "Tilde Role");
  } finally {
    await cleanup();
  }
});

test("findProfileByName finds profile by exact name (case-insensitive)", async () => {
  const { context, cleanup } = await createFixture("find-name", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const found = findProfileByName(context, "elma");
    assert.ok(found);
    assert.equal(found!.profile.name, "elma");
    
    const foundUpper = findProfileByName(context, "ELMA");
    assert.ok(foundUpper);
    assert.equal(foundUpper!.profile.name, "elma");
    
    const notFound = findProfileByName(context, "nonexistent");
    assert.equal(notFound, null);
  } finally {
    await cleanup();
  }
});

test("findProfileByRole finds profile by exact role (case-insensitive)", async () => {
  const { context, cleanup } = await createFixture("find-role", { "elma.yaml": VALID_PROFILE_YAML });
  
  try {
    const found = findProfileByRole(context, "Skill & Agent Authoring Specialist");
    assert.ok(found);
    assert.ok(!Array.isArray(found));
    assert.equal((found as any).profile.name, "elma");
    
    const foundLower = findProfileByRole(context, "skill & agent authoring specialist");
    assert.ok(foundLower);
    assert.ok(!Array.isArray(foundLower));
    
    const notFound = findProfileByRole(context, "Nonexistent Role");
    assert.equal(notFound, null);
  } finally {
    await cleanup();
  }
});

test("findProfileByRole returns array when role matches multiple profiles", async () => {
  const profile1 = VALID_PROFILE_YAML.replace("name: elma", "name: profile1").replace("role: Skill & Agent Authoring Specialist", "role: Same Role");
  const profile2 = VALID_PROFILE_YAML.replace("name: elma", "name: profile2").replace("role: Skill & Agent Authoring Specialist", "role: Same Role");
  
  const { context, cleanup } = await createFixture("find-role-multi", {
    "profile1.yaml": profile1,
    "profile2.yaml": profile2,
  });
  
  try {
    const found = findProfileByRole(context, "Same Role");
    assert.ok(Array.isArray(found));
    assert.equal((found as any).length, 2);
  } finally {
    await cleanup();
  }
});

test("listProfileNames returns sorted list of profile names", async () => {
  const { context, cleanup } = await createFixture("list-names", {
    "zebra.yaml": VALID_PROFILE_YAML.replace("name: elma", "name: zebra"),
    "alpha.yaml": VALID_PROFILE_YAML.replace("name: elma", "name: alpha"),
  });
  
  try {
    const names = listProfileNames(context);
    assert.ok(names.includes("alpha"));
    assert.ok(names.includes("zebra"));
    assert.deepEqual(names, [...names].sort());
  } finally {
    await cleanup();
  }
});

test("readCustomSkill reads existing file", async () => {
  const { context, cleanup } = await createFixture("skill-read", {});
  
  try {
    const skillPath = join(context.home, "skills", "test", "SKILL.md");
    await mkdir(join(context.home, "skills", "test"), { recursive: true });
    await writeFile(skillPath, "This is a test skill.");
    
    const result = readCustomSkill({ path: "~/skills/test/SKILL.md" }, context);
    assert.equal(result.content, "This is a test skill.");
    assert.equal(result.warning, null);
  } finally {
    await cleanup();
  }
});

test("readCustomSkill returns warning for non-existent file", async () => {
  const { context, cleanup } = await createFixture("skill-missing", {});
  
  try {
    const result = readCustomSkill({ path: "~/skills/nonexistent/SKILL.md" }, context);
    assert.equal(result.content, null);
    assert.ok(result.warning);
    assert.ok(result.warning.includes("Could not read"));
    assert.ok(result.warning.includes("not found"));
  } finally {
    await cleanup();
  }
});

test("readCustomSkill returns warning for unreadable file", async () => {
  const { context, cleanup } = await createFixture("skill-unreadable", {});
  
  try {
    const skillPath = join(context.home, "skills", "test", "SKILL.md");
    await mkdir(join(context.home, "skills", "test"), { recursive: true });
    await writeFile(skillPath, "Test content");
    
    const result = readCustomSkill({ path: "/root/forbidden/SKILL.md" }, context);
    assert.equal(result.content, null);
    assert.ok(result.warning);
    assert.ok(result.warning.includes("Could not read"));
  } finally {
    await cleanup();
  }
});