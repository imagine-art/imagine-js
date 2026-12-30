import type { Imagine } from "../client.js";
import { downloadAll } from "../download.js";
import { GenerationFailedError, ImagineError } from "../errors.js";
import { paginate } from "../paginate.js";
import { poll } from "../poll.js";
import type { DownloadedFile, Generation, ListGenerationsParams, Page, PollOptions, RequestOptions } from "../types.js";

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
    const generation = await poll(
      (signal) => this.get(id, { signal }),
      (g) => g.status === "completed" || g.status === "failed",
      {
        intervalMs: options.pollIntervalMs ?? 3000,
        timeoutMs: options.timeoutMs ?? TEN_MINUTES,
        what: `Generation ${id}`,
        signal: options.signal,
      },
    );
    if (generation.status === "failed") throw new GenerationFailedError(`Generation ${id} failed`, generation);
    return generation;
  }

  /**
   * Saves every image and video of a completed generation in `dir`, which is created if needed (Node.js only).
   * Files are named after the generation's id. A file only appears under its name once it is complete.
   */
  async download(generation: Generation, dir: string, options: RequestOptions = {}): Promise<DownloadedFile[]> {
    const urls = [...(generation.images ?? []), ...(generation.videos ?? [])].map((output) => output.url);
    if (urls.length === 0) {
      throw new ImagineError(`Generation ${generation.id} is ${generation.status} and has no outputs to download.`);
    }
    return downloadAll(this.client, generation.id, urls, dir, options);
  }
}
