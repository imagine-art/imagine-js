import {
  AuthenticationError,
  ConnectionError,
  ImagineError,
  InsufficientCreditsError,
  InternalServerError,
  RateLimitError,
} from "./errors.js";
import { linkSignal, sleep } from "./poll.js";
import { Apps } from "./resources/apps.js";
import { Files } from "./resources/files.js";
import { Generations } from "./resources/generations.js";
import { Images, Videos } from "./resources/generate.js";
import { Models } from "./resources/models.js";
import { parseSecureURL } from "./secure-url.js";
import type { ImagineOptions, Page, Pagination, RequestOptions } from "./types.js";
import { VERSION } from "./version.js";

const DEFAULT_BASE_URL = "https://api.imagine.art/v1";

type Query = Record<string, string | number | boolean | undefined>;

interface Envelope<T> {
  status: "success";
  data: T;
  pagination?: Pagination;
}

/** Client for the ImagineArt API. Use it on a server only: never ship your API key to a browser. */
export class Imagine {
  readonly image: Images;
  readonly video: Videos;
  readonly generations: Generations;
  readonly files: Files;
  readonly apps: Apps;
  readonly models: Models;

  readonly baseURL: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly #apiKey: string;
  readonly #appName: string | undefined;

  constructor(options: ImagineOptions = {}) {
    const apiKey = options.apiKey ?? env("IMAGINE_API_KEY");
    if (!apiKey) {
      throw new ImagineError("Missing API key: pass `apiKey` or set the IMAGINE_API_KEY environment variable.");
    }
    this.#apiKey = apiKey;
    this.#appName = options.appName;
    const baseURL = stripTrailingSlashes(options.baseURL ?? env("IMAGINE_BASE_URL") ?? DEFAULT_BASE_URL);
    // Every request sends the API key to this origin, so refuse a plaintext
    // or otherwise unsafe URL before the client can be used at all.
    parseSecureURL(baseURL, "`baseURL`");
    this.baseURL = baseURL;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = options.maxRetries ?? 2;

    this.generations = new Generations(this);
    this.image = new Images(this);
    this.video = new Videos(this);
    this.files = new Files(this);
    this.apps = new Apps(this);
    this.models = new Models(this);
  }

  /** @internal Sends one API request, with retries, and returns `data`. */
  async request<T>(method: string, path: string, init: { query?: Query; body?: unknown } & RequestOptions = {}): Promise<T> {
    return (await this.requestEnvelope<T>(method, path, init)).data;
  }

  /** @internal Like `request`, for list endpoints. */
  async requestPage<T>(path: string, query: Query, options: RequestOptions = {}): Promise<Page<T>> {
    const envelope = await this.requestEnvelope<T[]>("GET", path, { query, ...options });
    // listAll() loops over `data`: anything but an array would throw "data is not iterable" there.
    if (!Array.isArray(envelope.data)) {
      throw new ImagineError(`Unexpected response to GET ${path}: \`data\` is not a list`, { body: envelope });
    }
    return { data: envelope.data, pagination: envelope.pagination };
  }

  private async requestEnvelope<T>(
    method: string,
    path: string,
    init: { query?: Query; body?: unknown } & RequestOptions,
  ): Promise<Envelope<T>> {
    const url = new URL(this.baseURL + path);
    for (const [key, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": `imagine-js/${VERSION}`,
    };
    if (this.#appName) headers["X-Imagine-App"] = this.#appName;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const body = init.body === undefined ? null : JSON.stringify(init.body);
    // A POST that reached the server may have started (and charged for) a generation, so only a 429,
    // which the server rejected before doing anything, is safe to resend.
    const idempotent = method === "GET" || method === "DELETE";

    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < this.maxRetries;
      let response: Response;
      const timeout = linkSignal(this.timeoutMs, init.signal);
      try {
        response = await fetch(url, { method, headers, body, signal: timeout.signal });
      } catch (cause) {
        timeout.done();
        if (init.signal?.aborted) throw init.signal.reason;
        const error = new ConnectionError(
          timeout.timedOut ? `Request timed out after ${this.timeoutMs} ms` : `Request failed: ${String(cause)}`,
          { cause },
        );
        if (idempotent && canRetry) {
          await sleep(backoff(attempt), init.signal);
          continue;
        }
        throw error;
      }

      let parsed: unknown;
      let text: string | undefined;
      try {
        text = await response.text();
        parsed = text ? JSON.parse(text) : undefined;
      } catch (cause) {
        timeout.done();
        if (init.signal?.aborted) throw init.signal.reason;
        // The timeout or the network can cut the body off while it is still arriving: that is not bad JSON.
        if (timeout.timedOut || (response.ok && text === undefined)) {
          if (idempotent && canRetry) {
            await sleep(backoff(attempt), init.signal);
            continue;
          }
          throw new ConnectionError(
            timeout.timedOut ? `Request timed out after ${this.timeoutMs} ms` : `Request failed: ${String(cause)}`,
            { cause },
          );
        }
        if (!response.ok) parsed = undefined;
        else throw new ImagineError(`Invalid JSON in the response to ${method} ${path}`, { status: response.status, cause });
      }
      timeout.done();

      if (response.ok) {
        // A 2xx with an empty body (such as a 204) or without `data` would otherwise reach the caller as
        // a TypeError ("Cannot read properties of undefined") instead of an ImagineError.
        if (!hasData(parsed)) {
          throw new ImagineError(`Unexpected response to ${method} ${path}: no \`data\` in the body`, {
            status: response.status,
            body: parsed,
          });
        }
        return parsed as Envelope<T>;
      }

      const error = toError(response, parsed);
      const retryable = response.status === 429 || (response.status >= 500 && idempotent);
      if (retryable && canRetry) {
        const wait = error instanceof RateLimitError && error.retryAfterMs !== undefined ? error.retryAfterMs : backoff(attempt);
        await sleep(wait, init.signal);
        continue;
      }
      throw error;
    }
  }
}

/** True when a response body is an object with a `data` field, as every successful API reply is. */
function hasData(body: unknown): body is { data: unknown } {
  return typeof body === "object" && body !== null && "data" in body;
}

function toError(response: Response, body: unknown): ImagineError {
  const fields = (body ?? {}) as { code?: unknown; message?: unknown; error?: unknown };
  const code = typeof fields.code === "number" ? fields.code : undefined;
  const text = [fields.message, fields.error].find((v): v is string => typeof v === "string" && v.length > 0);
  const message = text ?? `HTTP ${response.status} ${response.statusText}`.trim();
  const options = { status: response.status, code, body };
  switch (true) {
    case response.status === 401:
      return new AuthenticationError(message, options);
    case response.status === 402:
      return new InsufficientCreditsError(message, options);
    case response.status === 429:
      return new RateLimitError(message, { ...options, retryAfterMs: parseRetryAfter(response.headers.get("retry-after")) });
    case response.status >= 500:
      return new InternalServerError(message, options);
    default:
      return new ImagineError(message, options);
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/** 0.5 s, 1 s, 2 s ... up to 8 s, with ±25% jitter. */
function backoff(attempt: number): number {
  return Math.min(8000, 500 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
}

/** An environment variable, or undefined when it is unset or empty, or there is no `process` (browsers, some edge runtimes). */
function env(name: string): string | undefined {
  return (typeof process === "undefined" ? undefined : process.env[name]) || undefined;
}

/** The URL without trailing slashes. A loop, not a regex, so a long run of slashes stays linear time. */
function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}
