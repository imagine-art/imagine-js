import { afterEach, expect, it, vi } from "vitest";
import { AuthenticationError, ConnectionError, GenerationFailedError, ImagineError, PollTimeoutError } from "../src/index.js";
import { client, fail, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const params = { model: "test-model", input: { prompt: "a lighthouse" } };
const accepted = { status: 202, ...ok({ id: "job-7", status: "pending" }) };

it.each(["image", "video"] as const)("resumes an accepted %s after a polling deadline with one POST", async (kind) => {
  const { calls } = mockFetch(accepted, ok({ id: "job-7", status: "processing" }), ok({ id: "job-7", status: "completed" }));
  const sdk = client();
  const error: unknown = await sdk[kind].generate(params, { timeoutMs: 500 }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PollTimeoutError);
  if (!(error instanceof ImagineError) || !error.generationId) throw new Error("Missing recovery ID");
  const result = await sdk.generations.wait(error.generationId);
  expect(result.status).toBe("completed");
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET"]);
  expect(calls[2]!.url.pathname).toBe("/v1/generations/job-7/status");
});

it("preserves the error type and response details if credentials expire during polling", async () => {
  mockFetch(accepted, fail(401, 1000, "expired key"));
  const error = await client().video.generate(params).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AuthenticationError);
  expect(error).toMatchObject({ generationId: "job-7", status: 401, code: 1000 });
});

it("does not invent an ID or retry when the submission response was lost", async () => {
  const { calls } = mockFetch(new Error("offline"));
  const error = await client({ maxRetries: 2 }).video.generate(params).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error).not.toHaveProperty("generationId");
  expect(calls).toHaveLength(1);
});

it("keeps terminal failures distinct from interrupted polling", async () => {
  mockFetch(accepted, ok({ id: "job-7", status: "failed" }));
  const error = await client().image.generate(params).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GenerationFailedError);
  expect(error).not.toHaveProperty("generationId");
});

it("does not mutate a caller's abort reason while waiting for an accepted job", async () => {
  const controller = new AbortController();
  const reason = Object.freeze(new ImagineError("stopped by caller"));
  const { calls } = mockFetch(accepted, { delayMs: 2000, ...ok({ id: "job-7", status: "pending" }) });
  const result = client().video.generate(params, { signal: controller.signal });
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  controller.abort(reason);
  await expect(result).rejects.toBe(reason);
  expect(reason).not.toHaveProperty("generationId");
});

it("keeps each accepted job separate when two status checks fail", async () => {
  mockFetch(accepted, ok({ id: "other", status: "pending" }), fail(401, 1000, "expired"), fail(401, 1000, "expired"));
  const sdk = client();
  const jobs = await Promise.allSettled([sdk.image.generate(params), sdk.video.generate(params)]);
  expect(jobs).toMatchObject([
    { status: "rejected", reason: { generationId: "job-7" } },
    { status: "rejected", reason: { generationId: "other" } },
  ]);
});
it("retains the same ID across a second interruption without submitting again", async () => {
  const { calls } = mockFetch(accepted, fail(401, 1000, "expired key"),
    ok({ id: "job-7", status: "processing" }), ok({ id: "job-7", status: "completed" }));
  const sdk = client();
  const first: unknown = await sdk.video.generate(params).catch((e: unknown) => e);
  if (!(first instanceof AuthenticationError) || !first.generationId) throw new Error("Missing first handle");
  const second: unknown = await sdk.generations.wait(first.generationId, { timeoutMs: 500 }).catch((e: unknown) => e);
  if (!(second instanceof PollTimeoutError) || !second.generationId) throw new Error("Missing resumed handle");
  expect(second.generationId).toBe(first.generationId);
  expect((await sdk.generations.wait(second.generationId)).status).toBe("completed");
  expect(calls.map(c => c.method)).toEqual(["POST", "GET", "GET", "GET"]);
});
