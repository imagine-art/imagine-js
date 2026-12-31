import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fail, mockFetch, ok } from "./helpers.js";

let POST: (request: Request) => Promise<Response>;

beforeAll(async () => {
  vi.stubEnv("IMAGINE_API_KEY", "offline-example-test");
  vi.stubEnv("IMAGINE_BASE_URL", "");
  ({ POST } = await import("../examples/nextjs-route-handler.js"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => vi.unstubAllEnvs());

describe("Next.js route example", () => {
  it.each(["", "{", '{"prompt":', "not json"])("returns 400 for malformed JSON: %j", async (body) => {
    const { fn } = mockFetch();
    const response = await POST(new Request("http://localhost/api/generate", { method: "POST", body }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Request body must be valid JSON." });
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([null, false, 42, "hello", [], {}, { prompt: null }, { prompt: 7 }, { prompt: "" }, { prompt: "   " }])(
    "returns 400 for a body without a nonempty string prompt: %j",
    async (body) => {
      const { fn } = mockFetch();
      const response = await POST(new Request("http://localhost/api/generate", {
        method: "POST", body: JSON.stringify(body),
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "prompt is required" });
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it("still submits a valid prompt once and returns the completed image URL", async () => {
    const { calls } = mockFetch(
      ok({ id: "local-job", status: "pending" }),
      ok({ id: "local-job", status: "completed", images: [{ url: "https://example.test/image.png" }] }),
    );
    const response = await POST(new Request("http://localhost/api/generate", {
      method: "POST", body: JSON.stringify({ prompt: "a paper boat" }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://example.test/image.png" });
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    expect(calls[0]!.body).toEqual({
      model: "imagineart-2.0", input: { prompt: "a paper boat", aspect_ratio: "1:1" },
    });
  });

  it("keeps generation failure responses at 422", async () => {
    mockFetch(ok({ id: "local-job", status: "pending" }), ok({ id: "local-job", status: "failed" }));
    const response = await POST(new Request("http://localhost/api/generate", {
      method: "POST", body: JSON.stringify({ prompt: "a paper boat" }),
    }));
    expect(response.status).toBe(422);
  });

  it("preserves API authentication error responses", async () => {
    mockFetch(fail(401, 1000, "Key expired"));
    const response = await POST(new Request("http://localhost/api/generate", {
      method: "POST", body: JSON.stringify({ prompt: "a paper boat" }),
    }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Key expired" });
  });

  it("does not turn a non-JSON body read failure into a validation response", async () => {
    const { fn } = mockFetch();
    const request = new Request("http://localhost/api/generate", { method: "POST", body: "{}" });
    const reason = new Error("request body disconnected");
    vi.spyOn(request, "json").mockRejectedValue(reason);
    await expect(POST(request)).rejects.toBe(reason);
    expect(fn).not.toHaveBeenCalled();
  });
});
