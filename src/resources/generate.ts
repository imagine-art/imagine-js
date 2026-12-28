import { estimate } from "../estimate.js";
import type { Imagine } from "../client.js";
import type { GenerateParams, Generation, RequestOptions, WaitOptions } from "../types.js";

class Generator {
  constructor(
    private readonly client: Imagine,
    private readonly path: string,
    private readonly pollIntervalMs: number,
  ) {}

  /** Estimate credits at current prices without submitting a generation. */
  async estimateCost(params: GenerateParams, options: RequestOptions = {}): Promise<number> {
    const prices = await this.client.models.cost(options);
    return estimate(prices?.[this.path.slice(1)]?.[params.model], params);
  }

  /**
   * Starts a generation. By default waits until it completes and returns it with its outputs;
   * pass `{ wait: false }` to get the pending generation back at once.
   */
  async generate(params: GenerateParams, options: WaitOptions = {}): Promise<Generation> {
    const submitted = await this.client.request<Generation>("POST", this.path, { body: params, signal: options.signal });
    if (options.wait === false) return submitted;
    return this.client.generations.wait(submitted.id, { ...options, pollIntervalMs: options.pollIntervalMs ?? this.pollIntervalMs });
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
