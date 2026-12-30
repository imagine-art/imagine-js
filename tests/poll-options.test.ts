import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImagineError } from "../src/index.js";
import type { WaitOptions } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const generation = { id: "g1", status: "completed", images: [] };
const run = { task_id: "t1", status: "completed", outputs: [] };
const upload = { id: "f1", upload_url: "https://storage.test/f1" };

interface Operation {
  name: string;
  start: (options: WaitOptions) => Promise<unknown>;
  setup: () => ReturnType<typeof mockFetch>;
  interval: boolean;
  submit: boolean;
}

const operations: Operation[] = [
  { name: "image.generate", start: (o) => client().image.generate({ model: "m", input: {} }, o),
    setup: () => mockFetch(ok(generation), ok(generation)), interval: true, submit: true },
  { name: "video.generate", start: (o) => client().video.generate({ model: "m", input: {} }, o),
    setup: () => mockFetch(ok(generation), ok(generation)), interval: true, submit: true },
  { name: "apps.run with handles", start: (o) => client().apps.run("a1", {}, o),
    setup: () => mockFetch(ok({ id: "a1", inputs: [] }), ok([run]), ok(run)), interval: true, submit: true },
  { name: "apps.run with an input array", start: (o) => client().apps.run("a1", [], o),
    setup: () => mockFetch(ok([run]), ok(run)), interval: true, submit: true },
  { name: "generations.wait", start: (o) => client().generations.wait("g1", o),
    setup: () => mockFetch(ok(generation)), interval: true, submit: false },
  { name: "apps.wait", start: (o) => client().apps.wait("t1", o),
    setup: () => mockFetch(ok(run)), interval: true, submit: false },
  { name: "files.upload", start: (o) => client().files.upload(new Uint8Array([1]), { contentType: "image/png", ...o }),
    setup: () => mockFetch(ok(upload), { status: 200 }, ok({ id: "f1", status: "finished" })), interval: false, submit: true },
];

describe.each(operations)("$name polling options", ({ start, setup, interval, submit }) => {
  it.each([-1, NaN, -Infinity])("refuses timeoutMs %s before any request", async (timeoutMs) => {
    const { fn } = setup();
    await expect(start({ timeoutMs })).rejects.toThrow(/timeoutMs/);
    expect(fn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  if (interval) {
    it.each([-1, NaN, Infinity, -Infinity, 2 ** 31])("refuses pollIntervalMs %s before any request", async (pollIntervalMs) => {
      const { fn } = setup();
      await expect(start({ pollIntervalMs })).rejects.toThrow(/pollIntervalMs/);
      expect(fn).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
  }

  it.each([undefined, 0, Infinity, 2 ** 31])("keeps supported timeoutMs %s working", async (timeoutMs) => {
    setup();
    await expect(start({ timeoutMs })).resolves.toBeDefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  if (submit) {
    it("ignores unused polling settings with wait: false", async () => {
      setup();
      await expect(start({ wait: false, timeoutMs: NaN, pollIntervalMs: Infinity })).resolves.toBeDefined();
      expect(vi.getTimerCount()).toBe(0);
    });
  }
});

it("refuses an invalid processing timeout before reading a local upload path", async () => {
  const { fn } = mockFetch();
  await expect(client().files.upload("missing-file.png", { timeoutMs: NaN })).rejects.toThrow(/timeoutMs/);
  expect(fn).not.toHaveBeenCalled();
});

it("prevents NaN intervals from turning a pending job into a rapid status loop", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ status: "success", data: { id: "g1", status: "pending" } })));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const result = client().image.generate({ model: "m", input: {} }, { pollIntervalMs: NaN, signal: controller.signal })
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(25);
  controller.abort(new Error("stop the baseline loop"));
  const error = await result;
  expect(fetch).not.toHaveBeenCalled();
  expect(error).toBeInstanceOf(ImagineError);
  expect((error as ImagineError).message).toContain("pollIntervalMs");
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a valid custom polling interval and releases its timers", async () => {
  const { calls } = mockFetch(ok({ id: "g1", status: "pending" }), ok({ id: "g1", status: "pending" }), ok(generation));
  const result = client().image.generate({ model: "m", input: {} }, { pollIntervalMs: 25, timeoutMs: 1000 });
  await vi.advanceTimersByTimeAsync(24);
  expect(calls).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject(generation);
  expect(calls).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});
