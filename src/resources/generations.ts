import type { Imagine } from "../client.js";
import { GenerationFailedError } from "../errors.js";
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
   * Once a status check has found the generation, later ones may fail with a 429, a 5xx or a network error
   * without ending the wait.
   */
  wait(id: string, options: PollOptions = {}): Promise<Generation> {
    return waitForGeneration(this.client, id, options, { submitted: false });
  }
}

/** Behind `generations.wait`, and `generate`, which passes `submitted: true` for the generation it just started. */
export async function waitForGeneration(
  client: Imagine,
  id: string,
  options: PollOptions,
  { submitted }: { submitted: boolean },
): Promise<Generation> {
  const generation = await poll(
    (signal) => client.generations.get(id, { signal }),
    (g) => g.status === "completed" || g.status === "failed",
    {
      intervalMs: options.pollIntervalMs ?? 3000,
      timeoutMs: options.timeoutMs ?? TEN_MINUTES,
      what: `Generation ${id}`,
      submitted,
      signal: options.signal,
    },
  );
  if (generation.status === "failed") throw new GenerationFailedError(`Generation ${id} failed`, generation);
  return generation;
}
