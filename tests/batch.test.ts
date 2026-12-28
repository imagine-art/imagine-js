import { afterEach, expect, it, vi } from "vitest";
import { GenerationFailedError } from "../src/index.js";
import { client, fail, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const job = { model: "example", input: { prompt: "a lake" } };
const pending = (id: string) => ok({ id, status: "pending" });
const done = (id: string) => ok({ id, status: "completed" });

it("bounds active jobs through polling and returns results in input order", async () => {
  const { calls } = mockFetch({ ...pending("a"), delayMs: 30 }, pending("b"), done("b"), pending("c"), done("c"), done("a"));
  const results = await client().image.generateBatch([job, job, job], { concurrency: 2 });
  expect(calls.map(c => c.url.pathname)).toEqual([
    "/v1/image/generate", "/v1/image/generate", "/v1/generations/b/status",
    "/v1/image/generate", "/v1/generations/c/status", "/v1/generations/a/status",
  ]);
  expect(results.map(r => r.status === "fulfilled" && r.value.id)).toEqual(["a", "b", "c"]);
});

it("keeps successful videos after submission and generation failures without resubmitting", async () => {
  const { calls } = mockFetch(fail(400, 1, "bad input"), pending("b"), ok({ id: "b", status: "failed" }), pending("c"), done("c"));
  const results = await client().video.generateBatch([job, job, job], { concurrency: 1 });
  expect(results.map(r => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  expect(results[1]).toMatchObject({ reason: expect.any(GenerationFailedError) });
  expect(calls.filter(c => c.method === "POST").map(c => c.url.pathname)).toEqual(Array(3).fill("/v1/video/generate"));
});

it("stops submitting queued work on abort and preserves completed results", async () => {
  const controller = new AbortController();
  const { calls } = mockFetch(pending("a"), done("a"), { ...pending("b"), delayMs: 1000 });
  const results = client().image.generateBatch([job, job, job], { concurrency: 1, signal: controller.signal });
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  controller.abort();
  expect((await results).map(r => r.status)).toEqual(["fulfilled", "rejected", "rejected"]);
  expect(calls).toHaveLength(3);
});

it("checks concurrency before spending credits", async () => {
  const { calls } = mockFetch();
  for (const concurrency of [0, -1, 1.5, Infinity, NaN]) {
    await expect(client().image.generateBatch([job], { concurrency })).rejects.toThrow(/concurrency/);
  }
  await expect(client().image.generateBatch([])).resolves.toEqual([]);
  expect(calls).toHaveLength(0);
});
