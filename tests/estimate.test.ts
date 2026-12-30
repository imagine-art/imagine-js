import { afterEach, expect, it, vi } from "vitest";
import { ImagineError } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const prices = ok({
  "image/generate": {
    flat: { base: 5 },
    enhance: { base: 10, formula: "base * scale", factors: { scale: { default: "2", values: { "2": 1, "4": 2 } } } },
  },
  "video/generate": {
    flat: { base: 7 },
    clip: {
      base: 1, formula: "base * resolution * duration",
      factors: { duration: { default: 5 }, resolution: { default: "720P", values: { "720P": 21, "1080P": 42 } } },
    },
    upscale: { base: 4, formula: "base * video_url", factors: { video_url: {} } },
  },
});

it("looks up the right endpoint without submitting or sending generation inputs", async () => {
  const { calls } = mockFetch(prices, prices, prices);
  const { image, video } = client();
  const job = { model: "flat", input: { prompt: "private" } };
  expect(await image.estimateCost(job)).toBe(5);
  expect(await video.estimateCost(job)).toBe(7);
  expect(await image.estimateCost({ model: "enhance", input: { scale: 4 } })).toBe(20);
  for (const call of calls) {
    expect(call.method).toBe("GET");
    expect(call.url.pathname + call.url.search).toBe("/v1/cost");
    expect(call.body).toBeNull();
  }
});

it("uses defaults or explicit resolution and seconds", async () => {
  mockFetch(prices, prices);
  const { video } = client();
  expect(await video.estimateCost({ model: "clip", input: {} })).toBe(105);
  expect(await video.estimateCost({ model: "clip", input: { duration: 10, resolution: "1080P" } })).toBe(420);
});

it.each([
  { model: "unknown", input: {} },
  { model: "clip", input: { resolution: "4K" } },
  { model: "clip", input: { duration: -1 } },
  { model: "upscale", input: { video_url: "https://example.com/video.mp4" } },
])("rejects an unpriceable job rather than quoting its base price: %j", async job => {
  mockFetch(prices);
  await expect(client().video.estimateCost(job)).rejects.toThrow(ImagineError);
});

it.each([null, { base: -1 }, { base: 1, formula: "base + fee" }, { base: 10, factors: { scale: {} } }])(
  "rejects incomplete or unsupported prices: %j", async price => {
    mockFetch(ok({ "image/generate": { example: price } }));
    await expect(client().image.estimateCost({ model: "example", input: {} })).rejects.toThrow(ImagineError);
  },
);
