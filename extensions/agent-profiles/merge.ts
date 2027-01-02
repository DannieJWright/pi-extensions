import type { Profile, ValidationResult, ValidationProblem } from "./schema.ts";

export type FieldKind = "string" | "string-list" | "skill-list" | "risk";

export interface FieldSpec {
  kind: FieldKind;
  required: boolean;
  append: boolean; // key+ allowed
  remove: boolean; // key- allowed
}

// Single source of truth for profile fields: kind, required status, and which
// key suffixes each field accepts. validate.ts and load.ts read this table
// instead of repeating field lists.
export const FIELD_TABLE: Record<string, FieldSpec> = {
  name: { kind: "string", required: true, append: false, remove: false },
  role: { kind: "string", required: true, append: false, remove: false },
  persona: { kind: "string", required: true, append: true, remove: false },
  core_mission: { kind: "string", required: true, append: true, remove: false },
  when_to_use: { kind: "string", required: false, append: true, remove: false },
  content: { kind: "string", required: false, append: true, remove: false },
  risk: { kind: "risk", required: true, append: false, remove: false },
  subagent_types: { kind: "string-list", required: true, append: true, remove: true },
  skills: { kind: "skill-list", required: true, append: true, remove: true },
  boundary_rules: { kind: "string-list", required: true, append: true, remove: true },
  expectations: { kind: "string-list", required: true, append: true, remove: true },
  output_standards: { kind: "string-list", required: false, append: true, remove: true },
  expertise_keywords: { kind: "string-list", required: false, append: true, remove: true },
  self_verification_checklist: { kind: "string-list", required: false, append: true, remove: true },
};

// Inside the risk mapping, value and reason follow the string rules (replace or
// clear with null, append with "+"). No special case for value+: appending to
// value yields a string outside the allowed set and the merged-result check
// refuses it.
export const RISK_INNER_FIELDS: Record<string, FieldSpec> = {
  value: { kind: "string", required: true, append: true, remove: false },
  reason: { kind: "string", required: true, append: true, remove: false },
};

type Suffix = "" | "+" | "-";

function parseKey(key: string): { field: string; suffix: Suffix } {
  if (key.endsWith("+")) return { field: key.slice(0, -1), suffix: "+" };
  if (key.endsWith("-")) return { field: key.slice(0, -1), suffix: "-" };
  return { field: key, suffix: "" };
}

function allowedSuffix(spec: FieldSpec, suffix: "+" | "-"): boolean {
  return suffix === "+" ? spec.append : spec.remove;
}

interface FieldOps {
  plain?: { value: unknown };
  plus?: { value: unknown };
  minus?: { value: unknown };
}

// Pure merge of an override into a base profile. Assumes the override passed
// validateOverride; unknown fields and disallowed suffixes are skipped.
export function mergeProfile(base: Profile, override: Record<string, unknown>): Profile {
  const merged = structuredClone(base) as unknown as Record<string, unknown>;

  // Group override keys per field. Within a field, apply plain first, then
  // "+", then "-". YAML keys are unique per file, so at most one of each.
  const opsByField = new Map<string, FieldOps>();
  for (const key of Object.keys(override)) {
    const { field, suffix } = parseKey(key);
    if (!(field in FIELD_TABLE)) continue;
    let ops = opsByField.get(field);
    if (!ops) {
      ops = {};
      opsByField.set(field, ops);
    }
    if (suffix === "") ops.plain = { value: override[key] };
    else if (suffix === "+") ops.plus = { value: override[key] };
    else ops.minus = { value: override[key] };
  }

  for (const [field, ops] of opsByField) {
    // name is the override's identity: the base name stays unchanged.
    if (field === "name") continue;
    const spec = FIELD_TABLE[field];
    if (spec.kind === "risk") {
      if (ops.plain) {
        if (ops.plain.value === null) delete merged[field];
        else merged[field] = mergeRisk(merged[field], ops.plain.value as Record<string, unknown>);
      }
      continue;
    }
    if (spec.kind === "string") applyStringOps(merged, field, ops);
    else if (spec.kind === "string-list") applyListOps(merged, field, ops, false);
    else if (spec.kind === "skill-list") applyListOps(merged, field, ops, true);
  }

  return merged as unknown as Profile;
}

function applyStringOps(merged: Record<string, unknown>, field: string, ops: FieldOps): void {
  if (ops.plain) {
    if (ops.plain.value === null) delete merged[field];
    else merged[field] = ops.plain.value;
  }
  if (ops.plus) {
    const current = merged[field];
    merged[field] = typeof current === "string" ? `${current}\n\n${ops.plus.value}` : ops.plus.value;
  }
  // "-" is refused for strings by validateOverride; nothing to apply here.
}

function applyListOps(merged: Record<string, unknown>, field: string, ops: FieldOps, skills: boolean): void {
  if (ops.plain) {
    if (ops.plain.value === null) delete merged[field];
    else merged[field] = [...(ops.plain.value as unknown[])];
  }
  if (ops.plus) {
    const current = Array.isArray(merged[field]) ? (merged[field] as unknown[]) : [];
    merged[field] = [...current, ...(ops.plus.value as unknown[])];
  }
  if (ops.minus) {
    const current = merged[field];
    if (Array.isArray(current)) {
      merged[field] = skills
        ? removeSkillEntries(current as unknown[], ops.minus.value as unknown[])
        : removeExactStrings(current as unknown[], ops.minus.value as unknown[]);
    }
  }
}

function removeExactStrings(list: unknown[], removals: unknown[]): unknown[] {
  const removalSet = new Set(removals);
  return list.filter((item) => !removalSet.has(item));
}

// Skill removal by identity: an entry with aas matches base entries with the
// same aas; an entry with path matches base entries with the same path. The
// description is ignored. Items that match nothing are ignored.
function removeSkillEntries(list: unknown[], removals: unknown[]): unknown[] {
  const removeAas = new Set<string>();
  const removePaths = new Set<string>();
  for (const entry of removals) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.aas === "string") removeAas.add(e.aas);
    if (typeof e.path === "string") removePaths.add(e.path);
  }
  return list.filter((entry) => {
    if (typeof entry !== "object" || entry === null) return true;
    const e = entry as Record<string, unknown>;
    if (typeof e.aas === "string" && removeAas.has(e.aas)) return false;
    if (typeof e.path === "string" && removePaths.has(e.path)) return false;
    return true;
  });
}

// Deep merge an override risk mapping into the base risk field, field by
// field. Omitted inner fields keep their base value.
function mergeRisk(baseRisk: unknown, overrideRisk: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> =
    typeof baseRisk === "object" && baseRisk !== null && !Array.isArray(baseRisk)
      ? (structuredClone(baseRisk) as Record<string, unknown>)
      : {};

  for (const key of Object.keys(overrideRisk)) {
    const { field, suffix } = parseKey(key);
    const spec = RISK_INNER_FIELDS[field];
    if (!spec) continue;
    const value = overrideRisk[key];

    if (value === null) {
      if (suffix === "") delete merged[field];
      continue;
    }
    if (suffix === "+") {
      const current = merged[field];
      merged[field] = typeof current === "string" ? `${current}\n\n${value}` : value;
    } else {
      merged[field] = value;
    }
  }
  return merged;
}

// Partial check for override files, run before mergeProfile. Required fields
// may be absent. Plain keys may be null (except name) to clear the field;
// suffixed keys may not be null. Value-type checks for list items run on the
// merged result via validateProfile.
export function validateOverride(filePath: string, override: unknown): ValidationResult {
  const problems: ValidationProblem[] = [];

  if (typeof override !== "object" || override === null || Array.isArray(override)) {
    problems.push({ file: filePath, field: "root", message: "top level must be a mapping" });
    return { valid: false, problems };
  }

  const obj = override as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    const { field, suffix } = parseKey(key);
    const spec = FIELD_TABLE[field];

    if (!spec) {
      problems.push({ file: filePath, field: key, message: `unknown field ${key}` });
      continue;
    }
    if (suffix && !allowedSuffix(spec, suffix)) {
      problems.push({ file: filePath, field: key, message: `${field} does not allow suffix ${suffix}` });
      continue;
    }

    const value = obj[key];
    if (value === null) {
      if (suffix) problems.push({ file: filePath, field: key, message: `${key} may not be null` });
      else if (field === "name") problems.push({ file: filePath, field: "name", message: "name may not be null" });
      continue;
    }

    if (spec.kind === "string") {
      if (typeof value !== "string") {
        problems.push({ file: filePath, field: key, message: `${field} must be a string` });
      }
    } else if (spec.kind === "string-list" || spec.kind === "skill-list") {
      if (!Array.isArray(value)) {
        problems.push({ file: filePath, field: key, message: `${field} must be a list` });
      }
    } else if (spec.kind === "risk") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        problems.push({ file: filePath, field: key, message: "risk must be a mapping" });
        continue;
      }
      const riskObj = value as Record<string, unknown>;
      for (const innerKey of Object.keys(riskObj)) {
        const { field: innerField, suffix: innerSuffix } = parseKey(innerKey);
        const innerSpec = RISK_INNER_FIELDS[innerField];
        if (!innerSpec) {
          problems.push({ file: filePath, field: `risk.${innerKey}`, message: `unknown field risk.${innerKey}` });
          continue;
        }
        if (innerSuffix && !allowedSuffix(innerSpec, innerSuffix)) {
          problems.push({ file: filePath, field: `risk.${innerKey}`, message: `risk.${innerField} does not allow suffix ${innerSuffix}` });
          continue;
        }
        const innerValue = riskObj[innerKey];
        if (innerValue === null) {
          if (innerSuffix) {
            problems.push({ file: filePath, field: `risk.${innerKey}`, message: `risk.${innerKey} may not be null` });
          }
          continue; // plain null inside risk clears that inner field
        }
        if (typeof innerValue !== "string") {
          problems.push({ file: filePath, field: `risk.${innerKey}`, message: `risk.${innerField} must be a string` });
        }
      }
    }
  }

  return { valid: problems.length === 0, problems };
}
