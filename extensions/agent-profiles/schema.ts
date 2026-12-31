export type RiskValue = "none" | "safe" | "critical" | "offensive";

export interface Risk {
  value: RiskValue;
  reason: string;
}

export interface SkillEntryAAS {
  aas: string;
  description?: string;
}

// TODO - add support for external refs too
export interface SkillEntryPath {
  path: string;
  description?: string;
}

export type SkillEntry = SkillEntryAAS | SkillEntryPath;

export interface Profile {
  name: string;
  role: string;
  risk: Risk;
  persona: string;
  core_mission: string;
  when_to_use?: string;
  subagent_types: string[];
  skills: SkillEntry[];
  boundary_rules: string[];
  output_standards?: string[];
  expectations: string[];
  expertise_keywords?: string[];
  self_verification_checklist?: string[];
  content?: string;
}

export interface ValidationResult {
  valid: boolean;
  problems: ValidationProblem[];
}

export interface ValidationProblem {
  file: string;
  field: string;
  message: string;
}

export interface ConfigFile {
  profile_dirs: string[];
}

export interface LoadContext {
  cwd: string;
  home: string;
  env: Record<string, string | undefined>;
}

// ProfileGetResult and related types for agent_profile_get structured output

export interface SkillSource {
  source: "path" | "aas";
  path?: string;
  aasId?: string;
  description?: string;
}

export interface LoadedSkill extends SkillSource {
  root?: string;
  content?: string | null;
  warning?: string | null;
}

export interface LazySkill extends SkillSource {
  loadInstruction: string;
}

export interface ProfileGetResult {
  name: string;
  role: string;
  risk: Risk;
  subagent_types: string[];
  profileMarkdown: string;
  skills: LoadedSkill[];
  lazySkills: LazySkill[];
}