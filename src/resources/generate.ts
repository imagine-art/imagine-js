import type { Imagine } from "../client.js";
import type { GenerateParams, Generation, WaitOptions } from "../types.js";
import { requireSubmissionId } from "./submission.js";

class Generator {
  constructor(
    private readonly client: Imagine,
    private readonly path: string,
    private readonly pollIntervalMs: number,
    private readonly resource: string,
  ) {}

  /**
   * Starts a generation. By default waits until it completes and returns it with its outputs;
   * pass `{ wait: false }` to get the pending generation back at once.
   */
  async generate(params: GenerateParams, options: WaitOptions = {}): Promise<Generation> {
    const submitted = await this.client.request<Generation>("POST", this.path, { body: params, signal: options.signal });
    const id = requireSubmissionId(submitted, "id", this.resource);
    if (options.wait === false) return submitted;
    return this.client.generations.wait(id, { ...options, pollIntervalMs: options.pollIntervalMs ?? this.pollIntervalMs });
  }
}

export class Images extends Generator {
  constructor(client: Imagine) {
    super(client, "/image/generate", 3000, "image generation");
  }
}

export class Videos extends Generator {
  constructor(client: Imagine) {
    super(client, "/video/generate", 5000, "video generation");
  }
}
