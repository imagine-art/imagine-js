import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthenticationError, ImagineError, InputValidationError, validateModelInput, type Model } from "../src/index.js";
import { client, fail, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const image: Model = {
  id: "paint",
  type: "image",
  inputs: [
    { name: "prompt", kind: "string", required: true, min_length: 2, max_length: 8 },
    { name: "size", kind: "string", values: ["small", "large"] },
    { name: "seed", kind: "integer", min: 0, max: 10 },
    { name: "transparent", kind: "boolean", required: true },
  ],
  outputs: [],
};
const video: Model = {
  id: "move",
  type: "video",
  inputs: [
    { name: "duration", kind: "number", min: 1, max: 5, required: true },
    { name: "frames", kind: "array", min_length: 1, max_length: 2 },
  ],
  outputs: [],
};
const job = { model: image.id, input: { prompt: "Sun", transparent: false, seed: 0 } };

describe("validateModelInput", () => {
  it("reports all errors in model order, then unknown fields, without returning input values", () => {
    const result = validateModelInput(image, {
      prompt: " ", size: "private value", seed: -1, transparent: "false", extra: true,
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map(({ field, code }) => [field, code])).toEqual([
      ["prompt", "required"], ["size", "choice"], ["seed", "min"], ["transparent", "type"], ["extra", "unknown_field"],
    ]);
    expect(JSON.stringify(result)).not.toContain("private value");
  });

  it("accepts zero, false, omitted optional fields and inclusive limits", () => {
    expect(validateModelInput(image, job.input)).toEqual({ valid: true, issues: [] });
    expect(validateModelInput(image, { ...job.input, prompt: "🌅a", seed: 10, size: "large" }).valid).toBe(true);
    expect(validateModelInput(video, { duration: 5, frames: ["a", "b"] }).valid).toBe(true);
  });

  it("checks character and array lengths, finite numbers and integer types", () => {
    const errors = (model: Model, input: Record<string, unknown>) => validateModelInput(model, input).issues.map((i) => i.code);
    expect(errors(image, { ...job.input, prompt: "🌅", seed: 1.5 })).toEqual(["min_length", "type"]);
    expect(errors(image, { ...job.input, prompt: "123456789", seed: 11 })).toEqual(["max_length", "max"]);
    expect(errors(video, { duration: Infinity, frames: [] })).toEqual(["type", "min_length"]);
    expect(errors(video, { duration: 0, frames: [1, 2, 3] })).toEqual(["min", "max_length"]);
    expect(errors(video, { duration: "2", frames: "abc" })).toEqual(["type", "type"]);
  });

  it("ignores inherited properties and checks constraints on kinds added by the service", () => {
    const model = { ...image, inputs: [{ name: "style", kind: "future", values: ["a", "b"], required: true }] };
    expect(validateModelInput(model, Object.create({ style: "a" })).issues[0]?.code).toBe("required");
    expect(validateModelInput(model, { style: "c" }).issues[0]?.code).toBe("choice");
    expect(validateModelInput(model, { style: "b" }).valid).toBe(true);
  });

  it("distinguishes malformed definitions from bad user input", () => {
    expect(() => validateModelInput({ ...image, inputs: [...image.inputs, image.inputs[0]!] }, job.input)).toThrow(ImagineError);
    expect(validateModelInput(image, [] as unknown as Record<string, unknown>).issues[0]?.code).toBe("invalid_input");
  });
});

describe("generation preflight", () => {
  it("rejects a blank model ID and non-serializable jobs locally", async () => {
    const { calls } = mockFetch();
    const sdk = client();
    expect((await sdk.image.validate({ ...job, model: " " })).issues[0]?.code).toBe("unknown_model");
    await expect(sdk.image.generate({ ...job, input: { seed: 1n } }, { validate: true })).rejects.toBeInstanceOf(ImagineError);
    expect(calls).toHaveLength(0);
  });

  it("uses supplied definitions locally and rejects a mismatched model or endpoint", async () => {
    const { calls } = mockFetch();
    const sdk = client();
    expect(await sdk.image.validate(job, { model: image })).toEqual({ valid: true, issues: [] });
    expect((await sdk.image.validate(job, { model: video })).issues[0]?.code).toBe("model_mismatch");
    expect((await sdk.video.validate(job, { model: image })).issues[0]?.code).toBe("wrong_model_type");
    expect(calls).toHaveLength(0);
  });

  it("finds a video model on a later page and stops fetching when it finds it", async () => {
    const pagination = { limit: 1, has_more: true, next_cursor: "next" };
    const { calls } = mockFetch(ok([image], { pagination }), ok([video], { pagination }));
    const result = await client().video.validate({ model: "move", input: { duration: 3 } });
    expect(result.valid).toBe(true);
    expect(calls.map((c) => [c.method, c.url.pathname, c.url.searchParams.get("cursor")])).toEqual([
      ["GET", "/v1/models", null], ["GET", "/v1/models", "next"],
    ]);
  });

  it("reports an unavailable model and never submits invalid jobs", async () => {
    const { calls } = mockFetch(ok([image]), ok([video]));
    const sdk = client();
    expect((await sdk.image.validate({ ...job, model: "missing" })).issues[0]?.code).toBe("unknown_model");
    const rejected = sdk.video.generate({ model: "move", input: { duration: 10, frames: [] } }, { validate: true });
    await expect(rejected).rejects.toBeInstanceOf(InputValidationError);
    await expect(rejected).rejects.toMatchObject({ issues: [{ field: "duration", code: "max" }, { field: "frames", code: "min_length" }] });
    await expect(sdk.image.generate({ ...job, input: {} }, { validate: image })).rejects.toBeInstanceOf(InputValidationError);
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  it("submits exactly the checked snapshot once even when the caller edits the form", async () => {
    const { calls } = mockFetch(ok([image]), ok({ id: "g1", status: "pending" }));
    const input = { ...job.input };
    const pending = client().image.generate({ model: image.id, input }, { validate: true, wait: false });
    input.prompt = "";
    await expect(pending).resolves.toMatchObject({ id: "g1" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls[1]?.body).toEqual(job);
  });

  it("does not request model definitions by default or when a local model is supplied", async () => {
    const { calls } = mockFetch(ok({ id: "g1", status: "pending" }), ok({ id: "g2", status: "pending" }));
    const sdk = client();
    await sdk.image.generate(job, { wait: false });
    await sdk.video.generate({ model: video.id, input: { duration: 3 } }, { validate: video, wait: false });
    expect(calls.map((c) => [c.method, c.url.pathname])).toEqual([["POST", "/v1/image/generate"], ["POST", "/v1/video/generate"]]);
  });

  it("propagates catalog errors and cancellation without falling through to a POST", async () => {
    const { calls } = mockFetch(fail(401, 1001, "Unauthorized"), { ...ok([image]), delayMs: 500 });
    const sdk = client();
    await expect(sdk.image.generate(job, { validate: true })).rejects.toBeInstanceOf(AuthenticationError);
    const controller = new AbortController();
    const pending = sdk.image.generate(job, { validate: true, signal: controller.signal });
    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    await expect(sdk.image.validate(job, { model: image, signal: controller.signal })).rejects.toThrow("cancelled");
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });
});
