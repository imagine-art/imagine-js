import type { Imagine } from "../client.js";
import type { GenerateParams, Model, ValidationOptions, ValidationResult } from "../types.js";
import { validateModelInput } from "../validation.js";

type Media = "image" | "video";

async function findModel(client: Imagine, id: string, signal?: AbortSignal): Promise<Model | undefined> {
  for await (const model of client.models.listAll({}, { signal })) {
    if (model.id === id) return model;
  }
  return undefined;
}

/** Resolve only the requested model. Stop paginating as soon as it is found. */
export async function validateGeneration(
  client: Imagine, media: Media, params: GenerateParams, options: ValidationOptions,
): Promise<ValidationResult> {
  options.signal?.throwIfAborted();
  if (typeof params?.model !== "string" || !params.model.trim()) {
    return { valid: false, issues: [{ field: null, code: "unknown_model", message: "Pass a model ID." }] };
  }
  const model = options.model ?? await findModel(client, params.model, options.signal);
  options.signal?.throwIfAborted();
  if (!model) {
    return { valid: false, issues: [{ field: null, code: "unknown_model", message: `Model "${params.model}" is not available to this key.` }] };
  }
  if (model.id !== params.model) {
    return { valid: false, issues: [{ field: null, code: "model_mismatch", message: `Expected model "${params.model}", received "${model.id}".` }] };
  }
  if (model.type !== media) {
    return { valid: false, issues: [{ field: null, code: "wrong_model_type", message: `Model "${model.id}" is for ${model.type}, not ${media}.` }] };
  }
  return validateModelInput(model, params.input);
}
