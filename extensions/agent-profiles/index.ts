import { homedir } from "node:os";
import { loadProfiles, loadBundledProfiles, findProfileByName, findProfileByRole, listProfileNames, readCustomSkill } from "./load.ts";
import { validateProfile } from "./validate.ts";
import { mergeProfile, validateOverride } from "./merge.ts";
import { renderProfileMarkdown, renderProfileBlock, renderSkillBlock, renderLazySkillsBlock } from "./render.ts";
import { searchProfiles } from "./search.ts";
import type { LoadContext, Profile, ProfileGetResult, LoadedSkill, LazySkill, ValidationResult } from "./schema.ts";
import { existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

function getLoadContext(): LoadContext {
  return {
    cwd: process.cwd(),
    home: process.env.HOME ?? homedir(),
    env: process.env as Record<string, string | undefined>,
  };
}

function toolError(toolName: string, message: string): any {
  return {
    content: [{ type: "text", text: `${toolName}: ${message}` }],
    details: {},
    isError: true,
  };
}

function toolReply(text: string): any {
  return {
    content: [{ type: "text", text }],
    details: {},
  };
}

export default function extension(pi: any): void {
  pi.registerTool({
    name: "agent_profile_get",
    label: "Agent Profile: Get",
    description: "Get a full agent profile with custom skill content. Provide either name or role, not both.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Profile name (exact match, case-insensitive)" },
        role: { type: "string", description: "Profile role (exact match, case-insensitive)" },
        includeContent: { type: "boolean", description: "Include full custom skill content (default: true)" },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        profile: {
          type: "object",
          properties: {
            name: { type: "string" },
            role: { type: "string" },
            risk: { type: "object" },
            subagent_types: { type: "array", items: { type: "string" } },
            content: { type: "string" },
          },
        },
        skills: {
          type: "array",
          items: {
            type: "object",
            properties: {
              source: { type: "string" },
              path: { type: "string" },
              aasId: { type: "string" },
              description: { type: "string" },
              root: { type: "string" },
              content: { type: "string" },
              warning: { type: "string" },
            },
          },
        },
        lazySkills: {
          type: "array",
          items: {
            type: "object",
            properties: {
              source: { type: "string" },
              path: { type: "string" },
              aasId: { type: "string" },
              description: { type: "string" },
              loadInstruction: { type: "string" },
            },
          },
        },
      },
    },
    async execute(_toolCallId: string, params: any) {
      const { name, role, includeContent = true } = params;

      if ((name && role) || (!name && !role)) {
        return toolError("agent_profile_get", "exactly one of name or role must be provided");
      }

      const context = getLoadContext();
      
      if (name) {
        const loaded = findProfileByName(context, name);
        if (!loaded) {
          const names = listProfileNames(context);
          return toolError("agent_profile_get", `no profile found for name '${name}'. Available: ${names.join(", ")}`);
        }
        return renderGetResponse(loaded.profile, includeContent, context);
      }

      if (role) {
        const loaded = findProfileByRole(context, role);
        if (!loaded) {
          const names = listProfileNames(context);
          return toolError("agent_profile_get", `no profile found for role '${role}'. Available: ${names.join(", ")}`);
        }
        if (Array.isArray(loaded)) {
          const names = loaded.map((l) => l.profile.name).join(", ");
          return toolError("agent_profile_get", `role '${role}' matches multiple profiles: ${names}`);
        }
        return renderGetResponse(loaded.profile, includeContent, context);
      }

      return toolError("agent_profile_get", "unexpected state: no selector provided");
    },
  });

  pi.registerTool({
    name: "agent_profile_list",
    label: "Agent Profile: List",
    description: "List all available agent profiles with their roles and when to use them.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(_toolCallId: string, _params: any) {
      const context = getLoadContext();
      const { profiles, skipped } = loadProfiles(context);

      const profileList = profiles.map((loaded) => ({
        name: loaded.profile.name,
        role: loaded.profile.role,
        when_to_use: loaded.profile.when_to_use,
        subagent_types: loaded.profile.subagent_types,
      }));

      const skippedList = skipped.map((s) => ({ file: s.filePath, reason: s.reason }));

      const result = { profiles: profileList };
      if (skippedList.length > 0) {
        (result as any).skipped = skippedList;
      }

      return toolReply(JSON.stringify(result, null, 2));
    },
  });

  pi.registerTool({
    name: "agent_profile_search",
    label: "Agent Profile: Search",
    description: "Search agent profiles by keywords. Returns ranked results with scores.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        limit: { type: "number", description: "Maximum number of results (default: 5)" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async execute(_toolCallId: string, params: any) {
      const { query, limit = 5 } = params;
      const context = getLoadContext();
      const { profiles } = loadProfiles(context);
      const profilesData = profiles.map((p) => p.profile);

      const response = searchProfiles(profilesData, query, limit);
      return toolReply(JSON.stringify(response, null, 2));
    },
  });

  pi.registerTool({
    name: "agent_profile_validate",
    label: "Agent Profile: Validate",
    description: "Validate all agent profiles or a specific file/directory. Reports parse errors, schema violations, and warnings.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Validate a specific file or directory instead of all loaded profiles" },
      },
      additionalProperties: false,
    },
    async execute(_toolCallId: string, params: any) {
      const { path: targetPath } = params;
      const context = getLoadContext();

      if (targetPath) {
        if (!existsSync(targetPath)) {
          return toolError("agent_profile_validate", `path does not exist: ${targetPath}`);
        }

        // When a checked file's name matches a bundled profile, check it as an
        // override against that bundled profile: partial check, then merged-result
        // check. Otherwise check it as a new profile, as before.
        const bundledByName = new Map<string, Profile>();
        for (const loaded of loadBundledProfiles()) {
          bundledByName.set(loaded.profile.name.toLowerCase(), loaded.profile);
        }

        const problems: any[] = [];
        let valid = true;

        const stat = statSync(targetPath);
        if (stat.isDirectory()) {
          const entries = readdirSync(targetPath);
          for (const entry of entries) {
            if (entry.endsWith(".yaml") || entry.endsWith(".yml")) {
              const filePath = join(targetPath, entry);
              const result = validateCheckedFile(filePath, bundledByName);
              if (!result.valid) {
                valid = false;
                problems.push(...result.problems);
              }
            }
          }
        } else {
          const result = validateCheckedFile(targetPath, bundledByName);
          if (!result.valid) {
            valid = false;
            problems.push(...result.problems);
          }
        }

        return toolReply(JSON.stringify({ valid, problems }, null, 2));
      }

      const { profiles, skipped } = loadProfiles(context);
      const allProblems: any[] = [];
      let valid = true;

      for (const loaded of profiles) {
        const result = validateProfile(loaded.filePath, loaded.profile);
        if (!result.valid) {
          valid = false;
          allProblems.push(...result.problems);
        }
      }

      for (const s of skipped) {
        valid = false;
        allProblems.push({ file: s.filePath, field: "load", message: s.reason });
      }

      return toolReply(JSON.stringify({ valid, problems: allProblems }, null, 2));
    },
  });
}

function renderGetResponse(profile: Profile, includeContent: boolean, context: LoadContext): any {
  // Build ProfileGetResult first (single source of truth)
  const skills: LoadedSkill[] = [];
  const lazySkills: LazySkill[] = [];

  for (const skill of profile.skills) {
    if ("aas" in skill) {
      const loadInstruction = `AAS/${skill.aas}: Load with tool.mcp__aas_core__get_skill({ id: '${skill.aas}', includeContent: true })`;
      lazySkills.push({
        source: "aas",
        aasId: skill.aas,
        description: skill.description,
        loadInstruction,
      });
    } else if ("path" in skill) {
      const sourceInfo = {
        source: "path" as const,
        path: skill.path,
        description: skill.description,
      };
      
      if (includeContent) {
        const { content: skillContent, warning, root } = readCustomSkill(skill, context);
        skills.push({
          ...sourceInfo,
          root,
          content: skillContent,
          warning,
        });
      } else {
        lazySkills.push({
          ...sourceInfo,
          loadInstruction: `${skill.path}${skill.description ? ` — ${skill.description}` : ""}`,
        });
      }
    }
  }

  const result: ProfileGetResult = {
    name: profile.name,
    role: profile.role,
    risk: profile.risk,
    subagent_types: profile.subagent_types,
    profileMarkdown: renderProfileMarkdown(profile),
    skills,
    lazySkills,
  };

  // Derive content blocks from the result
  const contentBlocks = [
    renderProfileBlock(result),
    ...skills.map(skill => renderSkillBlock(skill, includeContent)),
    renderLazySkillsBlock(result),
  ];

  return {
    content: contentBlocks,
    structuredContent: result,
    details: {},
  };
}

// Validate a checked file in agent_profile_validate's path branch. When the file's
// name matches a bundled profile, check it as an override against that bundled
// profile: partial check, then merged-result check. Otherwise check it as a new
// profile, as before.
function validateCheckedFile(filePath: string, bundledByName: Map<string, Profile>): ValidationResult {
  let parsed: unknown;
  try {
    parsed = parse(readFileSync(filePath, "utf-8"));
  } catch (error) {
    return {
      valid: false,
      problems: [{ file: filePath, field: "yaml", message: `parse error: ${(error as Error).message}` }],
    };
  }

  const name =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).name
      : undefined;
  const bundled = typeof name === "string" ? bundledByName.get(name.toLowerCase()) : undefined;

  if (bundled) {
    const partial = validateOverride(filePath, parsed);
    if (!partial.valid) return partial;
    const merged = mergeProfile(bundled, parsed as Record<string, unknown>);
    return validateProfile(filePath, merged);
  }

  return validateProfile(filePath, parsed);
}