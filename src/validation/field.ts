import type { ModelInput, ValidationCode, ValidationIssue } from "../types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Unknown kinds can be added by the service. Only apply type checks we understand. */
function matchesKind(kind: string, value: unknown): boolean {
  switch (kind.toLowerCase()) {
    case "string":
    case "url":
      return typeof value === "string";
    case "number":
    case "float":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
    case "int":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
    case "bool":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    default:
      return true;
  }
}

export function checkField(field: ModelInput, value: unknown, issues: ValidationIssue[]): void {
  const { name, kind, required, values, min, max, min_length, max_length } = field;
  const add = (code: ValidationCode, message: string) => issues.push({ field: name, code, message });
  if (value === undefined || (required && (value === null || (typeof value === "string" && !value.trim())))) {
    if (required) add("required", `"${name}" is required.`);
    return;
  }
  if (!matchesKind(kind, value)) {
    add("type", `"${name}" must be of type ${kind}.`);
    return;
  }

  const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  if (values?.length && (!scalar || !values.includes(String(value)))) {
    add("choice", `"${name}" must be one of ${values.join(", ")}.`);
  }
  if (typeof value === "number") {
    if (typeof min === "number" && value < min) add("min", `"${name}" must be at least ${min}.`);
    if (typeof max === "number" && value > max) add("max", `"${name}" must be at most ${max}.`);
  }
  if (typeof value === "string" || Array.isArray(value)) {
    const length = typeof value === "string" ? Array.from(value).length : value.length;
    const unit = typeof value === "string" ? "characters" : "items";
    if (typeof min_length === "number" && length < min_length) add("min_length", `"${name}" needs at least ${min_length} ${unit}.`);
    if (typeof max_length === "number" && length > max_length) add("max_length", `"${name}" allows at most ${max_length} ${unit}.`);
  }
}
