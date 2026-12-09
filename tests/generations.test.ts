import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationFailedError, PollTimeoutError } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const image = { url: "https://cdn.imagine.art/out.png" };

describe("image.generate and video.generate", () => {
  it("submits and returns the pending generation with wait: false", async () => {
    const { calls } = mockFetch({ status: 202, ...ok({ id: "g1", status: "pending" }) });
    const result = await client().image.generate(
      { model: "z-image-turbo", input: { prompt: "a fox" } },
      { wait: false },
    );
    expect(result).toEqual({ id: "g1", status: "pending" });
    expect(calls[0]).toMatchObject({
      method: "POST",
      body: { model: "z-image-turbo", input: { prompt: "a fox" } },
    });
    expect(calls[0]!.url.pathname).toBe("/v1/image/generate");
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
  });

  it("polls every 3 s until the image is completed", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(
      { status: 202, ...ok({ id: "g1", status: "pending" }) },
      ok({ id: "g1", status: "pending" }),
      ok({ id: "g1", status: "processing" }),
      ok({ id: "g1", status: "completed", images: [image] }),
    );
    const promise = client().image.generate({ model: "m", input: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(promise).resolves.toEqual({ id: "g1", status: "completed", images: [image] });
    expect(calls[1]!.url.pathname).toBe("/v1/generations/g1/status");
  });

  it("uses /video/generate and polls every 5 s", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(
      { status: 202, ...ok({ id: "v1", status: "pending" }) },
      ok({ id: "v1", status: "processing" }),
      ok({ id: "v1", status: "completed", videos: [image] }),
    );
    const promise = client().video.generate({ model: "imagineart-video-upscale", input: { video_url: "https://x" } });
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toMatchObject({ status: "completed", videos: [image] });
    expect(calls[0]!.url.pathname).toBe("/v1/video/generate");
  });

  it("throws GenerationFailedError when the generation fails", async () => {
    mockFetch({ status: 202, ...ok({ id: "g1", status: "pending" }) }, ok({ id: "g1", status: "failed" }));
    const error = await client().image.generate({ model: "m", input: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GenerationFailedError);
    expect((error as GenerationFailedError).result).toEqual({ id: "g1", status: "failed" });
  });

  it("throws PollTimeoutError after timeoutMs", async () => {
    vi.useFakeTimers();
    mockFetch(
      { status: 202, ...ok({ id: "g1", status: "pending" }) },
      ...Array.from({ length: 5 }, () => ok({ id: "g1", status: "processing" })),
    );
    const promise = client().image.generate({ model: "m", input: {} }, { timeoutMs: 7000 }).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await promise).toBeInstanceOf(PollTimeoutError);
  });

  it("stops polling when the signal aborts", async () => {
    vi.useFakeTimers();
    mockFetch({ status: 202, ...ok({ id: "g1", status: "pending" }) }, ok({ id: "g1", status: "pending" }));
    const controller = new AbortController();
    const promise = client().image.generate({ model: "m", input: {} }, { signal: controller.signal }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error("stop"));
    expect(await promise).toEqual(new Error("stop"));
  });
});

describe("generations", () => {
  it("gets a generation's status", async () => {
    const { calls } = mockFetch(ok({ id: "a b", status: "completed", images: [image] }));
    await expect(client().generations.get("a b")).resolves.toMatchObject({ status: "completed" });
    expect(calls[0]!.url.pathname).toBe("/v1/generations/a%20b/status");
  });

  it("lists with filters and returns the pagination", async () => {
    const pagination = { limit: 2, has_more: true, next_cursor: "c2" };
    const { calls } = mockFetch(ok([{ id: "g1", status: "completed" }], { pagination }));
    const page = await client().generations.list({ model: "m", status: "completed", limit: 2, cursor: "c1" });
    expect(page).toEqual({ data: [{ id: "g1", status: "completed" }], pagination });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ model: "m", status: "completed", limit: "2", cursor: "c1" });
  });

  it("leaves unset filters out of the query", async () => {
    const { calls } = mockFetch(ok([]));
    await client().generations.list({ limit: 5 });
    expect(calls[0]!.url.search).toBe("?limit=5");
  });

  it("waits for an existing generation, checking straight away", async () => {
    const { calls } = mockFetch(ok({ id: "g1", status: "completed", images: [image] }));
    await expect(client().generations.wait("g1")).resolves.toMatchObject({ images: [image] });
    expect(calls).toHaveLength(1);
  });
});
