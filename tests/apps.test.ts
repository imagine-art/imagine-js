import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationFailedError } from "../src/index.js";
import { outputUrls } from "../src/resources/apps.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const app = {
  id: "app_1",
  name: "Product shot to ad",
  base_cost: 2916,
  inputs: [
    { id: "in_1", handle: "imageUrl", node_id: "n_3", node_type: "ImageUpload" },
    { id: "in_2", handle: "text", node_id: "n_4", node_type: "Prompt" },
    { id: "in_3", handle: "text", node_id: "n_5", node_type: "Prompt" },
  ],
};
const outputs = [{ content: { image: { content: "https://cdn.imagine.art/ad.png" } } }];

describe("apps", () => {
  it("lists public Apps, or yours with scope mine", async () => {
    const { calls } = mockFetch(ok([app]));
    await expect(client().apps.list({ scope: "mine" })).resolves.toMatchObject({ data: [app] });
    expect(calls[0]!.url.pathname).toBe("/v1/flow/app/");
    expect(calls[0]!.url.search).toBe("?scope=mine");
  });

  it("gets an App", async () => {
    const { calls } = mockFetch(ok(app));
    await expect(client().apps.get("app_1")).resolves.toEqual(app);
    expect(calls[0]!.url.pathname).toBe("/v1/flow/app/app_1");
  });

  it("builds the input list from a handle or id map", async () => {
    const { calls } = mockFetch(ok(app), ok({ task_id: "t1", status: "pending" }));
    const run = await client().apps.run(
      "app_1",
      { imageUrl: "https://example.com/bottle.png", in_3: "bold" },
      { wait: false, executionCount: 2 },
    );
    expect(run).toEqual({ task_id: "t1", status: "pending", urls: [] });
    expect(calls[1]!.url.pathname).toBe("/v1/flow/app/run");
    expect(calls[1]!.body).toEqual({
      app_id: "app_1",
      execution_count: 2,
      inputs: [
        { id: "in_1", handle: "imageUrl", node_id: "n_3", node_type: "ImageUpload", value: "https://example.com/bottle.png" },
        { id: "in_3", handle: "text", node_id: "n_5", node_type: "Prompt", value: "bold" },
      ],
    });
  });

  it("rejects unknown and ambiguous keys before running", async () => {
    mockFetch(ok(app));
    await expect(client().apps.run("app_1", { nope: 1 })).rejects.toThrow(/no input "nope"/);
    const { calls } = mockFetch(ok(app));
    await expect(client().apps.run("app_1", { text: "hi" })).rejects.toThrow(/several inputs use the handle "text"/);
    expect(calls).toHaveLength(1);
  });

  it("sends a ready-made input array without fetching the App", async () => {
    const inputs = [{ ...app.inputs[0]!, value: "https://x" }];
    const { calls } = mockFetch(ok({ task_id: "t1" }));
    await client().apps.run("app_1", inputs, { wait: false });
    expect(calls).toHaveLength(1);
    expect((calls[0]!.body as { inputs: unknown }).inputs).toEqual(inputs);
  });

  it("waits for the run and collects its output URLs", async () => {
    vi.useFakeTimers();
    const { calls } = mockFetch(
      ok({ task_id: "t1" }),
      ok({ status: "processing" }),
      ok({ status: "completed", outputs }),
    );
    const promise = client().apps.run("app_1", [{ ...app.inputs[0]!, value: "https://x" }]);
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toMatchObject({ task_id: "t1", status: "completed", urls: ["https://cdn.imagine.art/ad.png"] });
    expect(calls[1]!.url.pathname).toBe("/v1/flow/app/t1/status");
  });

  it("throws GenerationFailedError when the run fails", async () => {
    mockFetch(ok({ task_id: "t1" }), ok({ status: "FAILED" }));
    await expect(client().apps.run("app_1", [])).rejects.toBeInstanceOf(GenerationFailedError);
  });

  it("throws when the run response has no task id", async () => {
    mockFetch(ok({ status: "pending" }));
    await expect(client().apps.run("app_1", [])).rejects.toThrow(/no task id/);
  });

  it("lists an App's past runs", async () => {
    const { calls } = mockFetch(ok([{ task_id: "t1" }]));
    await client().apps.results("app_1", { limit: 5 });
    expect(calls[0]!.url.pathname).toBe("/v1/flow/app/app_1/results");
    expect(calls[0]!.url.search).toBe("?limit=5");
  });

  it("only collects http URLs from outputs", () => {
    expect(outputUrls([{ content: { text: { content: "hello" }, video: { content: "https://v.mp4" } } }, null, {}])).toEqual([
      "https://v.mp4",
    ]);
    expect(outputUrls(undefined)).toEqual([]);
  });
});
