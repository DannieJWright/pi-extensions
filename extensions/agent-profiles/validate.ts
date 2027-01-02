import { parse } from "yaml";
import { FIELD_TABLE } from "./merge.ts";
import type { ValidationResult, ValidationProblem } from "./schema.ts";

// Required fields whose shape the generic loop below checks (non-empty string or
// list). risk and subagent_types are required too but have dedicated blocks that
// check their inner shape, so they are excluded here.
const GENERIC_REQUIRED_FIELDS = Object.keys(FIELD_TABLE).filter(
  (field) => FIELD_TABLE[field].required && field !== "risk" && field !== "subagent_types"
);
const KNOWN_FIELDS = new Set(Object.keys(FIELD_TABLE));
const RISK_VALUES = new Set(["none", "safe", "critical", "offensive"]);
const AAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateProfile(filePath: string, profile: unknown): ValidationResult {
  const problems: ValidationProblem[] = [];

  if (typeof profile !== "object" || profile === null || Array.isArray(profile)) {
    problems.push({ file: filePath, field: "root", message: "top level must be a mapping" });
    return { valid: false, problems };
  }

  const obj = profile as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    if (!KNOWN_FIELDS.has(key)) {
      problems.push({ file: filePath, field: key, message: `unknown field ${key}` });
    }
  }

  for (const field of GENERIC_REQUIRED_FIELDS) {
    if (!(field in obj)) {
      problems.push({ file: filePath, field, message: "required field missing" });
    } else {
      const value = obj[field];
      if (typeof value === "string" && value.trim() === "") {
        problems.push({ file: filePath, field, message: "required field must be a non-empty string" });
      } else if (Array.isArray(value) && value.length === 0) {
        problems.push({ file: filePath, field, message: "required field must be a non-empty list" });
      } else if (typeof value !== "string" && !Array.isArray(value)) {
        problems.push({ file: filePath, field, message: "required field must be a string or list" });
      }
    }
  }

  if (!("risk" in obj)) {
    problems.push({ file: filePath, field: "risk", message: "required field missing" });
  } else {
    const risk = obj.risk;
    if (typeof risk !== "object" || risk === null) {
      problems.push({ file: filePath, field: "risk", message: "risk must be an object" });
    } else {
      const riskObj = risk as Record<string, unknown>;
      if (!("value" in riskObj)) {
        problems.push({ file: filePath, field: "risk.value", message: "risk.value missing" });
      } else if (typeof riskObj.value !== "string" || !RISK_VALUES.has(riskObj.value)) {
        problems.push({ file: filePath, field: "risk.value", message: `risk.value must be one of: ${[...RISK_VALUES].join(", ")}` });
      }
      if (!("reason" in riskObj)) {
        problems.push({ file: filePath, field: "risk.reason", message: "risk.reason missing" });
      } else if (typeof riskObj.reason !== "string" || riskObj.reason.trim() === "") {
        problems.push({ file: filePath, field: "risk.reason", message: "risk.reason must be a non-empty string" });
      }
    }
  }

  if (!("subagent_types" in obj)) {
    problems.push({ file: filePath, field: "subagent_types", message: "required field missing" });
  } else {
    const subagentTypes = obj.subagent_types;
    if (!Array.isArray(subagentTypes)) {
      problems.push({ file: filePath, field: "subagent_types", message: "subagent_types must be a list" });
    } else if (subagentTypes.length === 0) {
      problems.push({ file: filePath, field: "subagent_types", message: "subagent_types must be a non-empty list" });
    } else if (!subagentTypes.every((t) => typeof t === "string" && t.trim() !== "")) {
      problems.push({ file: filePath, field: "subagent_types", message: "subagent_types must be a list of non-empty strings" });
    }
  }

  // Optional string and list fields: when present, check their shape.
  for (const field of Object.keys(FIELD_TABLE)) {
    if (FIELD_TABLE[field].required || !(field in obj)) continue;
    const value = obj[field];
    const kind = FIELD_TABLE[field].kind;
    if (kind === "string") {
      if (typeof value !== "string") {
        problems.push({ file: filePath, field, message: `${field} must be a string` });
      }
    } else if (kind === "string-list") {
      if (!Array.isArray(value)) {
        problems.push({ file: filePath, field, message: `${field} must be a list` });
      } else if (!value.every((item) => typeof item === "string" && item.trim() !== "")) {
        problems.push({ file: filePath, field, message: `${field} must be a list of non-empty strings` });
      }
    }
  }

  if ("skills" in obj && Array.isArray(obj.skills)) {
    for (let i = 0; i < obj.skills.length; i++) {
      const skill = obj.skills[i];
      const skillField = `skills[${i}]`;
      if (typeof skill !== "object" || skill === null) {
        problems.push({ file: filePath, field: skillField, message: "skill entry must be an object" });
        continue;
      }
      const skillObj = skill as Record<string, unknown>;
      const hasAAS = "aas" in skillObj;
      const hasPath = "path" in skillObj;
      if (hasAAS && hasPath) {
        problems.push({ file: filePath, field: skillField, message: "skill entry has both 'aas' and 'path'" });
        continue;
      }
      if (!hasAAS && !hasPath) {
        problems.push({ file: filePath, field: skillField, message: "skill entry must have either 'aas' or 'path'" });
        continue;
      }
      if (hasAAS) {
        const aasValue = skillObj.aas;
        if (typeof aasValue !== "string" || !aasValue.match(AAS_PATTERN)) {
          problems.push({ file: filePath, field: `${skillField}.aas`, message: "aas value must match ^[A-Za-z0-9][A-Za-z0-9._-]*$" });
        }
      }
      if (hasPath) {
        const pathValue = skillObj.path;
        if (typeof pathValue !== "string" || (!pathValue.startsWith("/") && !pathValue.startsWith("~/"))) {
          problems.push({ file: filePath, field: `${skillField}.path`, message: "path must be absolute or start with ~/" });
        }
      }
    }
  }

  return { valid: problems.length === 0, problems };
}

export function validateYAMLFile(filePath: string, content: string): ValidationResult {
  try {
    const parsed = parse(content);
    return validateProfile(filePath, parsed);
  } catch (error) {
    return {
      valid: false,
      problems: [{ file: filePath, field: "yaml", message: `parse error: ${(error as Error).message}` }],
    };
  }
}