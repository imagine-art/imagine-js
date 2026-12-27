import type { Imagine } from "../client.js";
import { GenerationFailedError, ImagineError } from "../errors.js";
import { paginate } from "../paginate.js";
import { poll } from "../poll.js";
import type { Generation, ListGenerationsParams, Page, PollOptions, RequestOptions } from "../types.js";

const TEN_MINUTES = 10 * 60_000;

export class Generations {
  constructor(private readonly client: Imagine) {}

  /** The current status of a generation, with its outputs once it has completed. */
  get(id: string, options: RequestOptions = {}): Promise<Generation> {
    return this.client.request<Generation>("GET", `/generations/${encodeURIComponent(id)}/status`, options);
  }

  /** Past generations, newest first. Output URLs are signed and expire after 166 hours. */
  list(params: ListGenerationsParams = {}, options: RequestOptions = {}): Promise<Page<Generation>> {
    return this.client.requestPage<Generation>("/generations", { ...params }, options);
  }

  /** Every past generation, newest first: loop with `for await`, and pages are fetched as you reach them. */
  listAll(params: ListGenerationsParams = {}, options: RequestOptions = {}): AsyncGenerator<Generation, void, undefined> {
    return paginate((p: ListGenerationsParams, o) => this.list(p, o), params, options);
  }

  /**
   * Polls a generation until it completes, and returns it.
   * Throws GenerationFailedError if it fails (its credits are refunded) and PollTimeoutError after `timeoutMs`.
   */
  async wait(id: string, options: PollOptions = {}): Promise<Generation> {
    let generation: Generation;
    try {
      generation = await poll(
        (signal) => this.get(id, { signal }),
        (g) => g.status === "completed" || g.status === "failed",
        {
          intervalMs: options.pollIntervalMs ?? 3000,
          timeoutMs: options.timeoutMs ?? TEN_MINUTES,
          what: `Generation ${id}`,
          signal: options.signal,
        },
      );
    } catch (error) {
      // Both generate() and a later wait() can lose contact with the same job.
      // Keep the original error class, cause and HTTP details. A caller owns its abort reason.
      if (error instanceof ImagineError && error !== options.signal?.reason) {
        Object.assign(error, { generationId: id });
      }
      throw error;
    }
    if (generation.status === "failed") throw new GenerationFailedError(`Generation ${id} failed`, generation);
    return generation;
  }
}
