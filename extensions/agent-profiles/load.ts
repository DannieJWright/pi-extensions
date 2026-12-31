import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { parse } from "yaml";
import { validateProfile } from "./validate.ts";
import type { ConfigFile, LoadContext, Profile, SkillEntry } from "./schema.ts";

const BUNDLED_PROFILES_DIR = "profiles";
const CONFIG_FILENAME = "agent-profiles.yaml";
const CONFIG_DIR = ".pi/agent";

export interface LoadedProfile {
  profile: Profile;
  filePath: string;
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

function loadProfileFile(filePath: string): LoadedProfile | SkippedProfile {
  try {
    const content = readFileSync(filePath, "utf-8");
    const parsed = parse(content);
    const validation = validateProfile(filePath, parsed);
    
    if (!validation.valid) {
      const reasons = validation.problems.map((p) => p.message).join("; ");
      return { filePath, reason: `invalid: ${reasons}` };
    }

    return { profile: parsed as Profile, filePath };
  } catch (error) {
    return { filePath, reason: `parse error: ${(error as Error).message}` };
  }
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
      const result = loadProfileFile(filePath);
      
      if ("reason" in result) {
        skipped.push(result as SkippedProfile);
        continue;
      }

      const loaded = result as LoadedProfile;
      const nameLower = loaded.profile.name.toLowerCase();
      profilesBy.set(nameLower, loaded);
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