import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthenticationError,
  ConnectionError,
  Imagine,
  ImagineError,
  InsufficientCreditsError,
  InternalServerError,
  RateLimitError,
  VERSION,
} from "../src/index.js";
import { client, fail, mockFetch, ok, stalledResponse } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Imagine client", () => {
  it("throws without an API key", () => {
    vi.stubEnv("IMAGINE_API_KEY", "");
    expect(() => new Imagine()).toThrow(/Missing API key/);
  });

  it("reads the key from IMAGINE_API_KEY", async () => {
    vi.stubEnv("IMAGINE_API_KEY", "env-key");
    const { calls } = mockFetch(ok({ credits: 1 }));
    await new Imagine().models.cost();
    expect(calls[0]!.headers["authorization"]).toBe("Bearer env-key");
  });

  it("uses production by default, IMAGINE_BASE_URL when set, and the baseURL option over both", async () => {
    vi.stubEnv("IMAGINE_BASE_URL", "");
    expect(client().baseURL).toBe("https://api.imagine.art/v1");
    vi.stubEnv("IMAGINE_BASE_URL", "https://dev-api.imagine.art/v1/");
    expect(client().baseURL).toBe("https://dev-api.imagine.art/v1");
    const { calls } = mockFetch(ok({}));
    await client().models.cost();
    expect(calls[0]!.url.href).toBe("https://dev-api.imagine.art/v1/cost");
    expect(client({ baseURL: "https://example.test/v1" }).baseURL).toBe("https://example.test/v1");
  });

  it("strips every trailing slash from the base URL and leaves other URLs as they are", () => {
    expect(client({ baseURL: "https://api.imagine.art///" }).baseURL).toBe("https://api.imagine.art");
    expect(client({ baseURL: "https://api.imagine.art" }).baseURL).toBe("https://api.imagine.art");
  });

  it.each([
    "http://api.example.test/v1",
    "ftp://api.example.test/v1",
    "api.example.test/v1",
    "https://user:password@api.example.test/v1",
  ])("refuses an unsafe baseURL before any API key can be sent: %s", (baseURL) => {
    const { fn } = mockFetch();
    expect(() => client({ baseURL })).toThrow(ImagineError);
    expect(() => client({ baseURL })).toThrow(/baseURL/);
    expect(fn).not.toHaveBeenCalled();
  });

  it("refuses an unsafe IMAGINE_BASE_URL", () => {
    vi.stubEnv("IMAGINE_BASE_URL", "http://api.example.test/v1");
    expect(() => client()).toThrow(/baseURL.*https/);
  });

  it.each([
    "http://localhost:3000/v1",
    "http://dev.localhost:3000/v1",
    "http://127.0.0.1:3000/v1",
    "http://[::1]:3000/v1",
  ])("allows plain HTTP only for a loopback baseURL: %s", async (baseURL) => {
    const { calls } = mockFetch(ok({ credits: 1 }));
    await client({ baseURL }).models.cost();
    expect(calls[0]!.url.href).toBe(`${baseURL}/cost`);
  });

  it("sends auth, app name and user agent headers to the base URL", async () => {
    const { calls } = mockFetch(ok({ credits: 1 }));
    await client({ appName: "my-app", baseURL: "https://example.test/v1/" }).models.cost();
    expect(calls[0]!.url.href).toBe("https://example.test/v1/cost");
    expect(calls[0]!.headers).toMatchObject({
      authorization: "Bearer test-key",
      "x-imagine-app": "my-app",
      "user-agent": `imagine-js/${VERSION}`,
    });
  });

  it("leaves X-Imagine-App out when no app name is set", async () => {
    const { calls } = mockFetch(ok({}));
    await client().models.cost();
    expect(calls[0]!.headers["x-imagine-app"]).toBeUndefined();
  });

  it.each([
    [400, ImagineError, 1001],
    [401, AuthenticationError, 1000],
    [402, InsufficientCreditsError, 1210],
    [404, ImagineError, 1107],
    [500, InternalServerError, 1500],
  ])("maps HTTP %i to %o with status, code and message", async (status, type, code) => {
    mockFetch(fail(status, code, "Something went wrong"));
    const error = await client().models.cost().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(type);
    expect(error).toMatchObject({ status, code, message: "Something went wrong" });
  });

  it("falls back to the error field, then the HTTP status, for the message", async () => {
    mockFetch({ status: 400, body: { status: "error", code: 1000, error: "The sent request is invalid." } });
    await expect(client().models.cost()).rejects.toThrow("The sent request is invalid.");
    mockFetch({ status: 502, body: "<html>bad gateway</html>" });
    await expect(client().models.cost()).rejects.toThrow(/HTTP 502/);
  });

  it("reads Retry-After on a 429", async () => {
    mockFetch(fail(429, 1300, "Rate limit reached", { "Retry-After": "7" }));
    const error = await client().models.cost().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterMs).toBe(7000);
  });

  it("retries a GET after a 5xx with backoff", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(fail(500, 1, "boom"), fail(503, 1, "boom"), ok({ credits: 5 }));
    const promise = client({ maxRetries: 2 }).models.cost();
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ credits: 5 });
    expect(calls).toHaveLength(3);
  });

  it("gives up after maxRetries", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(fail(500, 1, "a"), fail(500, 1, "b"), fail(500, 1, "c"));
    const promise = client({ maxRetries: 2 }).models.cost().catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await promise).toBeInstanceOf(InternalServerError);
    expect(calls).toHaveLength(3);
  });

  it("rejects a BigInt in a generation input with an SDK error before fetch", async () => {
    const { fn } = mockFetch();
    const error = await client().image.generate({ model: "m", input: { seed: 42n } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImagineError);
    expect(error).toMatchObject({ message: "Request body could not be serialized as JSON.", status: undefined });
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects circular generation input with an SDK error before fetch", async () => {
    const { fn } = mockFetch();
    const input: Record<string, unknown> = {};
    input.self = input;
    await expect(client().video.generate({ model: "m", input })).rejects.toBeInstanceOf(ImagineError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects a throwing toJSON without putting its message in the SDK error", async () => {
    const { fn } = mockFetch();
    const input = { toJSON() { throw new Error("private input detail"); } };
    const error = await client().image.generate({ model: "m", input }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImagineError);
    expect(error).toMatchObject({ message: "Request body could not be serialized as JSON." });
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects a supplied body that serializes to undefined before fetch", async () => {
    const { fn } = mockFetch();
    const params = { model: "m", input: {}, toJSON() { return undefined; } };
    await expect(client().image.generate(params, { wait: false })).rejects.toBeInstanceOf(ImagineError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("serializes valid JSON once and preserves false, zero and null", async () => {
    const { calls } = mockFetch(ok({ id: "g1", status: "pending" }));
    const toJSON = vi.fn(() => ({ enabled: false, seed: 0, optional: null }));
    await client().image.generate({ model: "m", input: { toJSON } }, { wait: false });
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(calls[0]!.body).toEqual({ model: "m", input: { enabled: false, seed: 0, optional: null } });
  });

  it("does not retry a POST after a 5xx, since it may already have started a generation", async () => {
    const { calls } = mockFetch(fail(500, 1, "boom"));
    await expect(client({ maxRetries: 2 }).image.generate({ model: "m", input: {} })).rejects.toBeInstanceOf(
      InternalServerError,
    );
    expect(calls).toHaveLength(1);
  });

  it("retries a POST after a 429, waiting Retry-After", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(fail(429, 1, "slow down", { "Retry-After": "2" }), ok({ id: "g1", status: "pending" }));
    const promise = client({ maxRetries: 2 }).image.generate({ model: "m", input: {} }, { wait: false });
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toEqual({ id: "g1", status: "pending" });
    expect(calls).toHaveLength(2);
  });

  it("retries a GET after a network error, not a POST", async () => {
    vi.useFakeTimers();
    const get = mockFetch(new TypeError("fetch failed"), ok({ credits: 1 }));
    const promise = client({ maxRetries: 1 }).models.cost();
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ credits: 1 });
    expect(get.calls).toHaveLength(2);

    mockFetch(new TypeError("fetch failed"));
    await expect(client({ maxRetries: 1 }).image.generate({ model: "m", input: {} })).rejects.toBeInstanceOf(
      ConnectionError,
    );
  });

  it("times out a slow request with ConnectionError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init: RequestInit) =>
          new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
      ),
    );
    await expect(client({ timeoutMs: 20 }).models.cost()).rejects.toThrow(/timed out after 20 ms/);
  });

  it.each([Infinity, 2 ** 31, 2 ** 40])(
    "does not time out at once when timeoutMs is %s (setTimeout overflows past 2^31 - 1 ms)",
    async (timeoutMs) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url: unknown, init: RequestInit) =>
            new Promise<Response>((resolve, reject) => {
              const timer = setTimeout(() => resolve(new Response(JSON.stringify(ok({ credits: 7 }).body), { status: 200 })), 50);
              init.signal!.addEventListener("abort", () => {
                clearTimeout(timer);
                reject(new Error("aborted"));
              });
            }),
        ),
      );
      await expect(client({ timeoutMs }).models.cost()).resolves.toEqual({ credits: 7 });
    },
  );

  it("treats a body that stalls past the timeout as a timeout: retried for a GET", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init: RequestInit) => {
        calls += 1;
        return calls === 1 ? stalledResponse(init.signal) : new Response(JSON.stringify({ status: "success", data: { ok: true } }));
      }),
    );
    await expect(client({ timeoutMs: 20, maxRetries: 1 }).models.cost()).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("treats a body that stalls past the timeout as a timeout: ConnectionError for a POST, not retried", async () => {
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => stalledResponse(init.signal));
    vi.stubGlobal("fetch", fetch);
    const error = await client({ timeoutMs: 20, maxRetries: 2 })
      .image.generate({ model: "m", input: {} }, { wait: false })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toMatch(/timed out after 20 ms/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("treats a connection lost mid-body as a network error: retried for a GET, not for a POST", async () => {
    const cutOff = () =>
      new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("terminated")) }));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(cutOff())
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "success", data: { ok: true } })))
      .mockResolvedValueOnce(cutOff());
    vi.stubGlobal("fetch", fetch);
    await expect(client({ maxRetries: 1 }).models.cost()).resolves.toEqual({ ok: true });
    const error = await client({ maxRetries: 1 })
      .image.generate({ model: "m", input: {} }, { wait: false })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rethrows the caller's reason when they abort while the body is read", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => stalledResponse(init.signal)));
    const controller = new AbortController();
    const promise = client({ timeoutMs: 5000 }).models.cost({ signal: controller.signal });
    setTimeout(() => controller.abort(new Error("cancelled mid-body")), 10);
    await expect(promise).rejects.toThrow("cancelled mid-body");
  });

  it("stops when the caller aborts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init: RequestInit) =>
          new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
      ),
    );
    const controller = new AbortController();
    const promise = client().models.cost({ signal: controller.signal });
    controller.abort(new Error("cancelled by caller"));
    await expect(promise).rejects.toThrow("cancelled by caller");
  });
});
