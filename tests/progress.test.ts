import { afterEach, expect, it, vi } from "vitest";
import { GenerationFailedError } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const job = { model: "example", input: { prompt: "forest" } };
const reply = (status: string) => ok({ id: "abc", status });

it("reports submission and each change once without extra requests", async () => {
  const onProgress = vi.fn();
  const { calls } = mockFetch(...["pending", "pending", "processing", "processing", "completed"].map(reply));
  const result = await client().image.generate(job, { onProgress, pollIntervalMs: 1 });
  expect(result.status).toBe("completed");
  expect(onProgress.mock.calls).toEqual([["pending", "abc"], ["processing", "abc"], ["completed", "abc"]]);
  expect(calls).toHaveLength(5);
});

it("reports only submission when video polling is disabled", async () => {
  const onProgress = vi.fn();
  const { calls } = mockFetch(reply("pending"));
  await client().video.generate(job, { wait: false, onProgress });
  expect(onProgress.mock.calls).toEqual([["pending", "abc"]]);
  expect(calls).toHaveLength(1);
});

it("reports failure before a resumed wait rejects", async () => {
  const onProgress = vi.fn();
  mockFetch(reply("processing"), reply("failed"));
  await expect(client().generations.wait("abc", { onProgress, pollIntervalMs: 1 })).rejects.toThrow(GenerationFailedError);
  expect(onProgress.mock.calls).toEqual([["processing", "abc"], ["failed", "abc"]]);
});

it("lets a callback cancel polling after submission", async () => {
  const controller = new AbortController();
  const { calls } = mockFetch(reply("pending"));
  const result = client().video.generate(job, {
    signal: controller.signal, onProgress: () => controller.abort(),
  });
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toHaveLength(1);
});
