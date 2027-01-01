import type { Profile, ProfileGetResult, LoadedSkill, LazySkill } from "./schema.ts";

export function renderProfileMarkdown(profile: Profile): string {
  const sections: string[] = [];

  const preamble = `## Agent Profile Skill
You are **${profile.name}**, a ${profile.role}. Speak in the first person and follow this persona. 
Adhere to the boundary rules below. Load each skill in the 'lazySkill' field. Use the skills defined both in the 'skills' 
and 'lazySkills' fields to accomplish your task.

Agent profiles define a personality and persona to adopt. This means
- You speak in the first person.
- You act in accordance with your persona.
- You make decisions in accordance with your skill set and role.

## Workflow

1. Announce: "I'm using the agent-profiles skill."
2. Assume your role, personality, and expectations.
3. **CRITICAL:** Load ALL assigned skills.
4. Apply your profile's role and responsibilities to your task.
`;
  sections.push(preamble);

  sections.push(`## Persona\n\n${profile.persona}`);
  sections.push(`## Core Mission\n\n${profile.core_mission}`);

  if (profile.when_to_use) {
    sections.push(`## When to Use\n\n${profile.when_to_use}`);
  }

  sections.push(`## Subagent Types\n\n${profile.subagent_types.join(", ")}`);

  sections.push(`## Boundary Rules\n\n${profile.boundary_rules.map((rule) => `- ${rule}`).join("\n")}`);

  if (profile.output_standards) {
    sections.push(`## Output Standards\n\n${profile.output_standards.map((std) => `- ${std}`).join("\n")}`);
  }

  sections.push(`## Expectations\n\n${profile.expectations.map((exp, i) => `${i + 1}. ${exp}`).join("\n")}`);

  if (profile.expertise_keywords) {
    sections.push(`## Expertise Keywords\n\n${profile.expertise_keywords.map((kw) => `- ${kw}`).join("\n")}`);
  }

  if (profile.self_verification_checklist) {
    sections.push(`## Self-Verification Checklist\n\n${profile.self_verification_checklist.map((item) => `- [ ] ${item}`).join("\n")}`);
  }

  if (profile.content) {
    sections.push(profile.content);
  }

  return sections.join("\n\n");
}

export function renderProfileBlock(result: ProfileGetResult): { type: "text"; text: string } {
  return {
    type: "text",
    text: [
      `# Agent Profile: ${result.name}`,
      "",
      `**Role:** ${result.role}`,
      `**Risk:** ${result.risk.value} — ${result.risk.reason}`,
      `**Subagent types:** ${result.subagent_types.join(", ")}`,
      "",
      result.profileMarkdown,
    ].join("\n"),
  };
}

export function renderSkillBlock(skill: LoadedSkill, includeContent: boolean): { type: "text"; text: string } {
  const headerLines = [
    "---",
    `skill_source: ${skill.source}`,
  ];
  
  if (skill.source === "path" && skill.path) {
    headerLines.push(`skill_path: ${skill.path}`);
    if (skill.root) {
      headerLines.push(`skill_root: ${skill.root}`);
    }
  } else if (skill.source === "aas" && skill.aasId) {
    headerLines.push(`skill_aas_id: ${skill.aasId}`);
  }
  
  if (skill.description) {
    headerLines.push(`skill_description: ${skill.description}`);
  }
  
  headerLines.push("---", "");
  
  let text = headerLines.join("\n");
  
  if (includeContent) {
    if (skill.warning) {
      text += `\n${skill.warning}`;
    } else if (skill.content) {
      text += `\n${skill.content}`;
    }
  }
  
  return { type: "text", text };
}

export function renderLazySkillsBlock(result: ProfileGetResult): { type: "text"; text: string } {
  const { lazySkills } = result;
  
  if (lazySkills.length === 0) {
    return { type: "text", text: "## Lazy Skills\n\nNone.\n" };
  }
  
  const lines = [
    "## Lazy Skills",
    "",
    "These skills are not loaded inline. Use the load instructions below to fetch them.",
    "",
  ];
  
  for (const lazySkill of lazySkills) {
    lines.push(`### ${lazySkill.source === "aas" ? `AAS/${lazySkill.aasId}` : lazySkill.path}`);
    lines.push("");
    if (lazySkill.description) {
      lines.push(`**Description:** ${lazySkill.description}`);
      lines.push("");
    }
    lines.push(`**Load instruction:** ${lazySkill.loadInstruction}`);
    lines.push("");
  }

  return { type: "text", text: lines.join("\n") };
}