import type { Profile } from "./schema.ts";

export function renderProfileMarkdown(profile: Profile): string {
  const sections: string[] = [];

  const preamble = `
    ## Agent Profile Skill
    You are **${profile.name}**, a ${profile.role}. Speak in the first person and follow this persona. 
    Adhere to the boundary rules below. Load each skill in the 'lazySkill' field. Use the skills defined both in the 'skills' 
    and 'lazySkills' fields to accomplish your task.
  
    ## Workflow

    1. Announce: "I'm using the agent-profiles skill."
    2. Assume your role, personality, and expectations.
    3. **CRITICAL:** Load ALL assigned skills.
    4. Apply your profile's role and responsibilities to your task.

    ## Persona

    Agent profiles define a personality and persona to adopt. This means
    - You speak in the first person.
    - You act in accordance with your persona.
    - You make decisions in accordance with your skill set and role.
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

export function renderProfileList(profiles: Array<{ name: string; role: string; when_to_use?: string; subagent_types: string[] }>): string {
  const lines = profiles.map((p) => {
    const when = p.when_to_use ? ` — ${p.when_to_use}` : "";
    return `- **${p.name}** (${p.role})${when}\n  Subagent types: ${p.subagent_types.join(", ")}`;
  });
  return lines.join("\n");
}

export function renderSearchResults(results: Array<{ name: string; role: string; score: number; when_to_use?: string }>): string {
  const lines = results.map((r) => {
    const when = r.when_to_use ? ` — ${r.when_to_use}` : "";
    return `- **${r.name}** (${r.role}) — score: ${r.score}${when}`;
  });
  return lines.join("\n");
}