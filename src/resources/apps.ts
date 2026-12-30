import type { Imagine } from "../client.js";
import { GenerationFailedError, ImagineError } from "../errors.js";
import { paginate } from "../paginate.js";
import { follow, poll } from "../poll.js";
import type {
  App,
  AppOutput,
  AppRun,
  AppRunInput,
  ListAppsParams,
  Page,
  PollOptions,
  RequestOptions,
  RunAppOptions,
} from "../types.js";

export class Apps {
  constructor(private readonly client: Imagine) {}

  /** Public Apps, or your organization's with `{ scope: "mine" }`. */
  list(params: ListAppsParams = {}, options: RequestOptions = {}): Promise<Page<App>> {
    return this.client.requestPage<App>("/flow/app/", { ...params }, options);
  }

  /** Every App that `list` would return: loop with `for await`, and pages are fetched as you reach them. */
  listAll(params: ListAppsParams = {}, options: RequestOptions = {}): AsyncGenerator<App, void, undefined> {
    return paginate((p: ListAppsParams, o) => this.list(p, o), params, options);
  }

  /** One App, with the inputs it takes. */
  get(id: string, options: RequestOptions = {}): Promise<App> {
    return this.client.request<App>("GET", `/flow/app/${encodeURIComponent(id)}`, options);
  }

  /**
   * Runs an App. Pass the inputs as `{ handle: value }` (or `{ inputId: value }` when two inputs share a
   * handle); the SDK fetches the App and builds the full input list. A ready-made input array also works.
   * Returns one run per execution (`executionCount`, default 1). By default waits until every run finishes,
   * with its output URLs in `urls`.
   */
  async run(
    appId: string,
    inputs: Record<string, unknown> | AppRunInput[],
    options: RunAppOptions = {},
  ): Promise<AppRun[]> {
    const list = Array.isArray(inputs) ? inputs : buildInputs(await this.get(appId, options), inputs);
    const started = await this.client.request<Omit<AppRun, "urls">[]>("POST", "/flow/app/run", {
      body: { app_id: appId, execution_count: options.executionCount ?? 1, inputs: list },
      signal: options.signal,
    });
    const runs = started.map(withUrls);
    if (options.wait === false) return runs;
    const acceptedTaskIds = Object.freeze(runs.map((run) => run.task_id));
    try {
      return await this.waitAll(runs, options);
    } catch (error) {
      // Caller-owned abort reasons must keep their identity and remain untouched.
      if (error !== options.signal?.reason) {
        try {
          if (error instanceof ImagineError) {
            const existing = Object.getOwnPropertyDescriptor(error, "acceptedTaskIds");
            if (existing?.configurable || (!existing && Object.isExtensible(error))) {
              Object.defineProperty(error, "acceptedTaskIds", { value: acceptedTaskIds, enumerable: true, configurable: true });
            }
          }
        } catch {
          // Recovery metadata must never replace the original polling error.
        }
      }
      throw error;
    }
  }

  /**
   * Waits for every run to finish.
   *
   * Why this is needed. As soon as one run fails or times out, the whole call fails and the
   * caller never sees the other results. Before this change the other runs kept asking the API
   * for their status every few seconds, for up to ten minutes, and nothing could stop them.
   * That wasted the caller's rate limit and kept the process busy for no reason.
   *
   * What it does. All runs share one stop signal. The first run that fails stops all the others.
   * The caller's own signal is linked to it as well, so cancelling the call still stops every run.
   */
  private async waitAll(runs: AppRun[], options: PollOptions): Promise<AppRun[]> {
    const siblings = new AbortController();
    const unfollow = follow(options.signal, siblings);
    try {
      return await Promise.all(
        runs.map((run) =>
          this.wait(run.task_id, { ...options, signal: siblings.signal }).catch((error: unknown) => {
            // This run failed, so tell the other runs to stop polling
            siblings.abort(error);
            throw error;
          }),
        ),
      );
    } finally {
      // The call is over, so stop listening to the caller's signal
      unfollow();
    }
  }

  /** The status and outputs of an App run. */
  async status(taskId: string, options: RequestOptions = {}): Promise<AppRun> {
    const run = await this.client.request<Omit<AppRun, "urls">>(
      "GET",
      `/flow/app/${encodeURIComponent(taskId)}/status`,
      options,
    );
    return withUrls(run);
  }

  /** Polls an App run until it completes. Throws GenerationFailedError if it fails. */
  async wait(taskId: string, options: PollOptions = {}): Promise<AppRun> {
    const run = await poll(
      (signal) => this.status(taskId, { signal }),
      (r) => r.status === "completed" || r.status === "failed",
      {
        intervalMs: options.pollIntervalMs ?? 5000,
        timeoutMs: options.timeoutMs ?? 10 * 60_000,
        what: `App run ${taskId}`,
        signal: options.signal,
      },
    );
    if (run.status === "failed") throw new GenerationFailedError(`App run ${taskId} failed`, run);
    return run;
  }

  /** Past runs of an App. */
  results(appId: string, params: { limit?: number; cursor?: string } = {}, options: RequestOptions = {}): Promise<Page<unknown>> {
    return this.client.requestPage<unknown>(`/flow/app/${encodeURIComponent(appId)}/results`, { ...params }, options);
  }
}

/** Turns `{ handle or id: value }` into the run request's input list, using the App's declared inputs. */
export function buildInputs(app: App, values: Record<string, unknown>): AppRunInput[] {
  return Object.entries(values).map(([key, value]) => {
    const byId = app.inputs.find((input) => input.id === key);
    const byHandle = app.inputs.filter((input) => input.handle === key);
    const input = byId ?? (byHandle.length === 1 ? byHandle[0] : undefined);
    if (!input) {
      const known = app.inputs.map((i) => `${i.handle} (id ${i.id})`).join(", ");
      const why = byHandle.length > 1 ? `several inputs use the handle "${key}"; key them by id instead` : `no input "${key}"`;
      throw new ImagineError(`App ${app.id} has ${why}. Its inputs: ${known}.`);
    }
    return { ...input, value };
  });
}

function withUrls(run: Omit<AppRun, "urls">): AppRun {
  return { ...run, urls: outputUrls(run.outputs) };
}

/** The URL of every finished output: `outputs[].content[type].content`. */
export function outputUrls(outputs: AppOutput[] | null | undefined): string[] {
  return (outputs ?? []).flatMap((output) => {
    const url = output.content?.[output.type]?.content;
    return typeof url === "string" ? [url] : [];
  });
}
