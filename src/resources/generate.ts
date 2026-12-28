import { progressReporter } from "./generations.js";
import type { Imagine } from "../client.js";
import type { GenerateParams, Generation, GenerateOptions } from "../types.js";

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
  async generate(params: GenerateParams, options: GenerateOptions = {}): Promise<Generation> {
    const submitted = await this.client.request<Generation>("POST", this.path, { body: params, signal: options.signal });
    const onProgress = progressReporter(options.onProgress);
    onProgress(submitted.status, submitted.id);
    if (options.wait === false) return submitted;
    return this.client.generations.wait(submitted.id, { ...options, onProgress, pollIntervalMs: options.pollIntervalMs ?? this.pollIntervalMs });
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
