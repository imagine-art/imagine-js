import type { Imagine } from "../client.js";
import { GenerationFailedError, ImagineError } from "../errors.js";
import { poll } from "../poll.js";
import type {
  App,
  AppRun,
  AppRunInput,
  ListAppsParams,
  Page,
  PollOptions,
  RequestOptions,
  RunAppOptions,
} from "../types.js";

// The status values of an App run are not documented yet; these cover the usual spellings.
const DONE = new Set(["completed", "complete", "succeeded", "success", "finished", "done"]);
const FAILED = new Set(["failed", "failure", "error", "cancelled", "canceled"]);

export class Apps {
  constructor(private readonly client: Imagine) {}

  /** Public Apps, or your organization's with `{ scope: "mine" }`. */
  list(params: ListAppsParams = {}, options: RequestOptions = {}): Promise<Page<App>> {
    return this.client.requestPage<App>("/flow/app/", { ...params }, options);
  }

  /** One App, with the inputs it takes. */
  get(id: string, options: RequestOptions = {}): Promise<App> {
    return this.client.request<App>("GET", `/flow/app/${encodeURIComponent(id)}`, options);
  }

  /**
   * Runs an App. Pass the inputs as `{ handle: value }` (or `{ inputId: value }` when two inputs share a
   * handle); the SDK fetches the App and builds the full input list. A ready-made input array also works.
   * By default waits until the run finishes and returns it with its output URLs in `urls`.
   */
  async run(
    appId: string,
    inputs: Record<string, unknown> | AppRunInput[],
    options: RunAppOptions = {},
  ): Promise<AppRun> {
    const list = Array.isArray(inputs) ? inputs : buildInputs(await this.get(appId, options), inputs);
    const started = await this.client.request<Record<string, unknown>>("POST", "/flow/app/run", {
      body: { app_id: appId, execution_count: options.executionCount ?? 1, inputs: list },
      signal: options.signal,
    });
    const run = toRun(started);
    if (options.wait === false) return run;
    return this.wait(run.task_id, options);
  }

  /** The status and outputs of an App run. */
  async status(taskId: string, options: RequestOptions = {}): Promise<AppRun> {
    const data = await this.client.request<Record<string, unknown>>(
      "GET",
      `/flow/app/${encodeURIComponent(taskId)}/status`,
      options,
    );
    return toRun({ task_id: taskId, ...data });
  }

  /** Polls an App run until it finishes. Throws GenerationFailedError if it fails. */
  async wait(taskId: string, options: PollOptions = {}): Promise<AppRun> {
    const run = await poll(
      () => this.status(taskId, options),
      (r) => isIn(DONE, r.status) || isIn(FAILED, r.status),
      {
        intervalMs: options.pollIntervalMs ?? 5000,
        timeoutMs: options.timeoutMs ?? 10 * 60_000,
        what: `App run ${taskId}`,
        signal: options.signal,
      },
    );
    if (isIn(FAILED, run.status)) throw new GenerationFailedError(`App run ${taskId} failed`, run);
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

function toRun(data: Record<string, unknown>): AppRun {
  const taskId = data["task_id"] ?? data["taskId"] ?? data["id"];
  if (typeof taskId !== "string") throw new ImagineError("The App run response has no task id", { body: data });
  return { ...data, task_id: taskId, urls: outputUrls(data["outputs"]) };
}

/** Every URL at `outputs[].content.<type>.content`. */
export function outputUrls(outputs: unknown): string[] {
  if (!Array.isArray(outputs)) return [];
  const urls: string[] = [];
  for (const output of outputs) {
    const content = (output as { content?: unknown })?.content;
    if (!content || typeof content !== "object") continue;
    for (const entry of Object.values(content)) {
      const url = (entry as { content?: unknown })?.content;
      if (typeof url === "string" && /^https?:\/\//.test(url)) urls.push(url);
    }
  }
  return urls;
}

function isIn(set: Set<string>, status: unknown): boolean {
  return typeof status === "string" && set.has(status.toLowerCase());
}
