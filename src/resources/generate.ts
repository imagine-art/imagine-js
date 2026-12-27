import type { Imagine } from "../client.js";
import { GenerationFailedError, ImagineError } from "../errors.js";
import type { GenerateParams, Generation, WaitOptions } from "../types.js";

class Generator {
  constructor(
    private readonly client: Imagine,
    private readonly path: string,
    private readonly pollIntervalMs: number,
  ) {}

  /**
   * Starts a generation. By default waits until it completes and returns it with its outputs;
   * pass `{ wait: false }` to get the pending generation back at once.
   */
  async generate(params: GenerateParams, options: WaitOptions = {}): Promise<Generation> {
    const submitted = await this.client.request<Generation>("POST", this.path, { body: params, signal: options.signal });
    if (options.wait === false) return submitted;
    try {
      return await this.client.generations.wait(submitted.id, {
        ...options,
        pollIntervalMs: options.pollIntervalMs ?? this.pollIntervalMs,
      });
    } catch (error) {
      // Keep the original error class, cause and HTTP details. A caller owns its abort reason.
      if (error instanceof ImagineError && !(error instanceof GenerationFailedError) && error !== options.signal?.reason) {
        Object.assign(error, { generationId: submitted.id });
      }
      throw error;
    }
  }
}

export class Images extends Generator {
  constructor(client: Imagine) {
    super(client, "/image/generate", 3000);
  }
}

export class Videos extends Generator {
  constructor(client: Imagine) {
    super(client, "/video/generate", 5000);
  }
}
