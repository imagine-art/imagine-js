import { afterEach, describe, expect, it, vi } from "vitest";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

describe("models", () => {
  it("lists models", async () => {
    const model = { id: "z-image-turbo", type: "image", inputs: [{ name: "prompt", kind: "string", required: true }], outputs: [] };
    const { calls } = mockFetch(ok([model], { pagination: { limit: 20, has_more: false, next_cursor: null } }));
    await expect(client().models.list()).resolves.toMatchObject({ data: [model] });
    expect(calls[0]!.url.pathname).toBe("/v1/models");
  });

  it("gets prices", async () => {
    const cost = { "image/generate": { "z-image-turbo": { base: 5 } } };
    const { calls } = mockFetch(ok(cost));
    await expect(client().models.cost()).resolves.toEqual(cost);
    expect(calls[0]!.url.pathname).toBe("/v1/cost");
  });
});
