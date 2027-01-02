import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { parse } from "yaml";
import { validateProfile } from "./validate.ts";
import { mergeProfile, validateOverride } from "./merge.ts";
import type { ConfigFile, LoadContext, Profile, SkillEntry, ValidationResult } from "./schema.ts";

const BUNDLED_PROFILES_DIR = "profiles";
const CONFIG_FILENAME = "agent-profiles.yaml";
const CONFIG_DIR = ".pi/agent";

export interface LoadedProfile {
  profile: Profile;
  filePath: string; // last file that changed the profile
  sources: string[]; // every file that contributed (bundled + overrides)
}

export interface SkippedProfile {
  filePath: string;
  reason: string;
}

export interface LoadResult {
  profiles: LoadedProfile[];
  skipped: SkippedProfile[];
}

function expandPath(path: string, home: string): string {
  if (path.startsWith("~/")) {
    return join(home, path.slice(2));
  }
  return path;
}

function getConfigDir(home: string): string {
  return join(home, CONFIG_DIR);
}

function loadConfig(home: string): ConfigFile | null {
  const configPath = join(getConfigDir(home), CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    return null;
  }
  try {
    const content = readFileSync(configPath, "utf-8");
    const parsed = parse(content);
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.profile_dirs)) {
      return null;
    }
    return { profile_dirs: obj.profile_dirs as string[] };
  } catch {
    return null;
  }
}

function getProfileDirs(home: string): string[] {
  // Resolved relative to this module so bundled profiles load from the extension tree in production.
  const bundledDir = join(import.meta.dirname, BUNDLED_PROFILES_DIR);
  const dirs = [bundledDir];

  const config = loadConfig(home);
  if (config) {
    for (const dir of config.profile_dirs) {
      dirs.push(expandPath(dir, home));
    }
  }

  return dirs.filter((dir) => existsSync(dir));
}

function isYamlFile(fileName: string): boolean {
  return fileName.endsWith(".yaml") || fileName.endsWith(".yml");
}

function joinReasons(problems: ValidationResult["problems"]): string {
  return problems.map((p) => p.message).join("; ");
}

// Parse a YAML file, returning either the parsed value or a parse error.
function parseProfileFile(filePath: string): { parsed: unknown } | { error: string } {
  try {
    return { parsed: parse(readFileSync(filePath, "utf-8")) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

// Override detection: a file is an override when its name is a string and
// matches a profile loaded from an earlier directory (case-insensitive).
function overrideName(parsed: unknown): string | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const name = (parsed as Record<string, unknown>).name;
  return typeof name === "string" ? name : null;
}

// Load only the bundled profiles directory, validating each file. Used by
// agent_profile_validate's path branch to check overrides against bundled
// profiles.
export function loadBundledProfiles(): LoadedProfile[] {
  const bundledDir = join(import.meta.dirname, BUNDLED_PROFILES_DIR);
  if (!existsSync(bundledDir)) return [];

  const loaded: LoadedProfile[] = [];
  const entries = readdirSync(bundledDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !isYamlFile(entry.name)) continue;
    const filePath = join(bundledDir, entry.name);
    const parsed = parseProfileFile(filePath);
    if ("error" in parsed) continue;
    const validation = validateProfile(filePath, parsed.parsed);
    if (validation.valid) {
      loaded.push({ profile: parsed.parsed as Profile, filePath, sources: [filePath] });
    }
  }
  return loaded;
}

export function loadProfiles(context: LoadContext): LoadResult {
  const dirs = getProfileDirs(context.home);
  const profilesBy: Map<string, LoadedProfile> = new Map();
  const skipped: SkippedProfile[] = [];

  for (const dir of dirs) {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !isYamlFile(entry.name)) {
        continue;
      }
      const filePath = join(dir, entry.name);
      const parsed = parseProfileFile(filePath);
      if ("error" in parsed) {
        skipped.push({ filePath, reason: `parse error: ${parsed.error}` });
        continue;
      }

      const name = overrideName(parsed.parsed);
      const nameLower = name ? name.toLowerCase() : null;
      const existing = nameLower ? profilesBy.get(nameLower) : undefined;

      if (existing) {
        // Override: partial check, merge into the result so far, then full
        // validateProfile on the merged result. On any failure, skip the
        // override and keep the profile as it was before this file.
        const partial = validateOverride(filePath, parsed.parsed);
        if (!partial.valid) {
          skipped.push({ filePath, reason: `invalid: ${joinReasons(partial.problems)}` });
          continue;
        }
        const merged = mergeProfile(existing.profile, parsed.parsed as Record<string, unknown>);
        const check = validateProfile(filePath, merged);
        if (!check.valid) {
          skipped.push({ filePath, reason: `invalid merged result: ${joinReasons(check.problems)}` });
          continue;
        }
        profilesBy.set(nameLower!, {
          profile: merged,
          filePath,
          sources: [...existing.sources, filePath],
        });
        continue;
      }

      // New profile: full validation as before.
      const validation = validateProfile(filePath, parsed.parsed);
      if (!validation.valid) {
        skipped.push({ filePath, reason: `invalid: ${joinReasons(validation.problems)}` });
        continue;
      }
      profilesBy.set(nameLower!, {
        profile: parsed.parsed as Profile,
        filePath,
        sources: [filePath],
      });
    }
  }

  return {
    profiles: Array.from(profilesBy.values()),
    skipped,
  };
}

function sanitize(str: string): string {
  return str.toLowerCase().replaceAll(/\s/g, '')
}

export function findProfileByName(context: LoadContext, name: string): LoadedProfile | null {
  const { profiles } = loadProfiles(context);
  const match = profiles.find((p) => sanitize(p.profile.name) === sanitize(name));
  return match || null;
}

export function findProfileByRole(context: LoadContext, role: string): LoadedProfile | LoadedProfile[] | null {
  const { profiles } = loadProfiles(context);
  const matches = profiles.filter((p) => sanitize(p.profile.role) === sanitize(role));
  
  if (matches.length === 0) {
    return null;
  }
  if (matches.length === 1) {
    return matches[0];
  }
  return matches;
}

export function listProfileNames(context: LoadContext): string[] {
  const { profiles } = loadProfiles(context);
  return profiles.map((p) => p.profile.name).sort();
}

export function readCustomSkill(skillEntry: SkillEntry, context: LoadContext): { content: string | null; warning: string | null; root?: string } {
  if (!("path" in skillEntry)) {
    return { content: null, warning: null };
  }

  const expandedPath = expandPath(skillEntry.path, context.home);
  
  try {
    if (!existsSync(expandedPath)) {
      return { content: null, warning: `⚠️ Could not read ${skillEntry.path}: file not found` };
    }
    const content = readFileSync(expandedPath, "utf-8");
    const root = dirname(expandedPath);
    return { content, warning: null, root };
  } catch (error) {
    return { content: null, warning: `⚠️ Could not read ${skillEntry.path}: ${(error as Error).message}` };
  }
}