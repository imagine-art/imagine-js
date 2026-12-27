import { afterEach, describe, expect, it, vi } from "vitest";
import { Imagine, RateLimitError } from "../src/index.js";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Retry-After timer range", () => {
  it("does not retry early when the server asks for more than the timer can represent", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ message: "wait" }, { status: 429, headers: { "Retry-After": "2592000" } }))
      .mockResolvedValueOnce(Response.json({ status: "success", data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new Imagine({ apiKey: "offline" });
    const rejected = client.models.list().catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = await rejected;
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterMs).toBe(2592000000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
