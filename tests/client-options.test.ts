import { describe, expect, it } from "vitest";
import { Imagine, ImagineError } from "../src/index.js";

describe("client options", () => {
  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid maxRetries %s", (maxRetries) => {
    expect(() => new Imagine({ apiKey: "offline", maxRetries })).toThrow(ImagineError);
  });

  it.each([0, -1, NaN, -Infinity])("rejects invalid timeoutMs %s", (timeoutMs) => {
    expect(() => new Imagine({ apiKey: "offline", timeoutMs })).toThrow(ImagineError);
  });

  it("keeps no retries and unlimited request timeout supported", () => {
    const client = new Imagine({ apiKey: "offline", maxRetries: 0, timeoutMs: Infinity });
    expect(client.maxRetries).toBe(0);
    expect(client.timeoutMs).toBe(Infinity);
  });
});
