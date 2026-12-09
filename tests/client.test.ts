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
import { client, fail, mockFetch, ok } from "./helpers.js";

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
