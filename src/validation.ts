import { ImagineError } from "./errors.js";
import type { Model, ModelInput, ValidationIssue, ValidationResult } from "./types.js";
import { checkField, isRecord } from "./validation/field.js";

function checkDefinition(field: ModelInput, names: Set<string>): void {
  if (!field || typeof field.name !== "string" || !field.name || typeof field.kind !== "string" || !field.kind || names.has(field.name)) {
    throw new ImagineError("The model returned an invalid or repeated input definition.");
  }
  if (field.values != null && (!Array.isArray(field.values) || field.values.some((v) => typeof v !== "string"))) {
    throw new ImagineError(`The model returned invalid choices for "${field.name}".`);
  }
  names.add(field.name);
}

/** Check inputs against a model already in memory. No network access or changes to the input. */
export function validateModelInput(model: Model, input: Record<string, unknown>): ValidationResult {
  if (!Array.isArray(model?.inputs)) throw new ImagineError("The model has no input definitions to validate against.");
  if (!isRecord(input)) {
    return { valid: false, issues: [{ field: null, code: "invalid_input", message: "Pass an object for input." }] };
  }
  const issues: ValidationIssue[] = [];
  const names = new Set<string>();
  for (const field of model.inputs) {
    checkDefinition(field, names);
    checkField(field, Object.hasOwn(input, field.name) ? input[field.name] : undefined, issues);
  }
  for (const field of Object.keys(input)) {
    if (!names.has(field)) issues.push({ field, code: "unknown_field", message: `Model "${model.id}" has no input named "${field}".` });
  }
  return issues.length ? { valid: false, issues } : { valid: true, issues: [] };
}
