import { ImagineError } from "../errors.js";
import type { Imagine } from "../client.js";
import type { BatchOptions, GenerateParams, Generation, WaitOptions } from "../types.js";

class Generator {
  constructor(
    private readonly client: Imagine,
    private readonly path: string,
    private readonly pollIntervalMs: number,
  ) {}

  /** Run independent jobs with bounded concurrency. Each result corresponds to the input at the same index. */
  async generateBatch(
    jobs: readonly GenerateParams[],
    { concurrency = 2, ...options }: BatchOptions = {},
  ): Promise<PromiseSettledResult<Generation>[]> {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
      throw new ImagineError("concurrency must be a positive integer");
    }
    const results: PromiseSettledResult<Generation>[] = new Array(jobs.length);
    let next = 0;
    const worker = async () => {
      while (next < results.length) {
        const index = next++;
        try {
          options.signal?.throwIfAborted();
          const value = await this.generate(jobs[index]!, { ...options, wait: true });
          results[index] = { status: "fulfilled", value };
        } catch (reason) {
          results[index] = { status: "rejected", reason };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    return results;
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
