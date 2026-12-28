import type { Imagine } from "../client.js";
import { ImagineError, InputValidationError } from "../errors.js";
import type { GenerateOptions, GenerateParams, Generation, ValidationOptions, ValidationResult } from "../types.js";
import { validateGeneration } from "./preflight.js";

class Generator {
  constructor(
    private readonly client: Imagine,
    private readonly media: "image" | "video",
    private readonly pollIntervalMs: number,
  ) {}

  /** Check the job without starting a generation. Pass a model to skip the catalog request. */
  validate(params: GenerateParams, options: ValidationOptions = {}): Promise<ValidationResult> {
    return validateGeneration(this.client, this.media, params, options);
  }

  /**
   * Starts a generation. By default waits until it completes and returns it with its outputs;
   * pass `{ wait: false }` to get the pending generation back at once.
   */
  async generate(params: GenerateParams, options: GenerateOptions = {}): Promise<Generation> {
    let body = params;
    if (options.validate) {
      options.signal?.throwIfAborted();
      // Validate the same JSON we will submit, even if a form changes while the catalog loads.
      try {
        body = JSON.parse(JSON.stringify(params)) as GenerateParams;
      } catch (cause) {
        throw new ImagineError("The generation request must be JSON serializable.", { cause });
      }
      const model = options.validate === true ? undefined : options.validate;
      const result = await this.validate(body, { model, signal: options.signal });
      if (!result.valid) throw new InputValidationError(result.issues);
      options.signal?.throwIfAborted();
    }
    const submitted = await this.client.request<Generation>("POST", `/${this.media}/generate`, { body, signal: options.signal });
    if (options.wait === false) return submitted;
    return this.client.generations.wait(submitted.id, { ...options, pollIntervalMs: options.pollIntervalMs ?? this.pollIntervalMs });
  }
}

export class Images extends Generator {
  constructor(client: Imagine) {
    super(client, "image", 3000);
  }
}

export class Videos extends Generator {
  constructor(client: Imagine) {
    super(client, "video", 5000);
  }
}
