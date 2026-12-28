import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagineError } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const invalidIds: { label: string; value: unknown }[] = [
  { label: "missing", value: undefined },
  { label: "null", value: null },
  { label: "empty", value: "" },
  { label: "whitespace", value: " \t " },
  { label: "one dot", value: "." },
  { label: "two dots", value: ".." },
  { label: "number", value: 42 },
  { label: "boolean", value: true },
  { label: "array", value: [] },
  { label: "object", value: {} },
  { label: "unencodable Unicode", value: String.fromCharCode(0xd800) },
];

describe("generation submission identifiers", () => {
  for (const kind of ["image", "video"] as const) {
    it(`rejects malformed ${kind} IDs before polling or returning them`, async () => {
      for (const wait of [false, true]) {
        for (const { label, value } of invalidIds) {
          const { calls, fn } = mockFetch({ status: 202, ...ok({ id: value, status: "pending" }) });
          const error = await client({ maxRetries: 2 })[kind].generate({ model: "m", input: {} }, { wait }).catch((e: unknown) => e);
          expect(error, `${kind}, wait=${wait}, ${label}`).toBeInstanceOf(ImagineError);
          expect((error as ImagineError).message).toContain(`${kind} generation`);
          expect((error as ImagineError).message).toContain("`id`");
          expect((error as ImagineError).body).toBeUndefined();
          expect(fn).toHaveBeenCalledTimes(1);
          expect(calls.map((call) => call.method)).toEqual(["POST"]);
        }
      }
    });

    it(`preserves a valid non-UUID ${kind} ID in both modes`, async () => {
      const id = "job/part:42";
      const pending = { id, status: "pending" };
      const done = { id, status: "completed" };
      const quick = mockFetch({ status: 202, ...ok(pending) });
      await expect(client()[kind].generate({ model: "m", input: {} }, { wait: false })).resolves.toEqual(pending);
      expect(quick.calls.map((call) => call.method)).toEqual(["POST"]);

      const waited = mockFetch({ status: 202, ...ok(pending) }, ok(done));
      await expect(client()[kind].generate({ model: "m", input: {} })).resolves.toEqual(done);
      expect(waited.calls.map((call) => call.method)).toEqual(["POST", "GET"]);
      expect(waited.calls[1]!.url.pathname).toBe("/v1/generations/job%2Fpart%3A42/status");
    });
  }
});

const run = (task_id: unknown) => ({ task_id, status: "pending", outputs: [] });

describe("App submission identifiers", () => {
  it("rejects malformed response structures without polling", async () => {
    for (const data of [null, {}, [], "runs", [null], [42]]) {
      const { calls, fn } = mockFetch({ status: 202, ...ok(data) });
      const error = await client({ maxRetries: 2 }).apps.run("app", [], { executionCount: 1 }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImagineError);
      expect((error as ImagineError).message).toContain("App run submission response");
      expect(fn).toHaveBeenCalledTimes(1);
      expect(calls.map((call) => call.method)).toEqual(["POST"]);
    }
  });

  it("retains the previous empty result for an explicit zero execution count", async () => {
    const { calls } = mockFetch({ status: 202, ...ok([]) });
    await expect(client().apps.run("app", [], { executionCount: 0 })).resolves.toEqual([]);
    expect(calls.map((call) => call.method)).toEqual(["POST"]);
  });

  it("validates every task ID before polling any accepted run", async () => {
    for (const wait of [false, true]) {
      for (const position of [0, 1, 2]) {
        for (const { label, value } of invalidIds) {
          const started = [run("task-1"), run("task-2"), run("task-3")];
          started[position] = run(value);
          const { calls, fn } = mockFetch({ status: 202, ...ok(started) });
          const error = await client({ maxRetries: 2 }).apps.run("app", [], { wait, executionCount: 3 }).catch((e: unknown) => e);
          expect(error, `wait=${wait}, position=${position}, ${label}`).toBeInstanceOf(ImagineError);
          expect((error as ImagineError).message).toContain("`task_id`");
          expect(fn).toHaveBeenCalledTimes(1);
          expect(calls.map((call) => call.method)).toEqual(["POST"]);
        }
      }
    }
  });

  it("keeps valid multi-run IDs and result order in both modes", async () => {
    const ids = ["task_1", "run/2", "task-3"];
    const started = ids.map(run);
    const quick = mockFetch({ status: 202, ...ok(started) });
    const immediate = await client().apps.run("app", [], { wait: false, executionCount: 3 });
    expect(immediate.map((item) => item.task_id)).toEqual(ids);
    expect(quick.calls.map((call) => call.method)).toEqual(["POST"]);

    const waited = mockFetch({ status: 202, ...ok(started) }, ...ids.map((id) => ok({ ...run(id), status: "completed" })));
    const completed = await client().apps.run("app", [], { executionCount: 3 });
    expect(completed.map((item) => item.task_id)).toEqual(ids);
    expect(waited.calls.map((call) => call.method)).toEqual(["POST", "GET", "GET", "GET"]);
    expect(waited.calls.slice(1).map((call) => call.url.pathname)).toEqual([
      "/v1/flow/app/task_1/status",
      "/v1/flow/app/run%2F2/status",
      "/v1/flow/app/task-3/status",
    ]);
  });
});

describe("file upload initialization", () => {
  const signedUrl = "https://storage.test/unprocessed/f1?X-Amz-Signature=s%2B%2Fvalue&Expires=9";
  const created = { id: "f1", upload_url: signedUrl, type: "image" };
  const bytes = new Uint8Array([1, 2, 3]);
  const upload = () => client({ maxRetries: 2 }).files.upload(bytes, { contentType: "image/png", wait: false });

  it("rejects missing, malformed, and unsafe asset IDs before storage PUT", async () => {
    const cases = [...invalidIds, ...["/", "?", "#", "%", "\\"].map((value) => ({ label: `asset URL delimiter ${value}`, value }))];
    for (const { label, value } of cases) {
      const { calls, fn } = mockFetch({ status: 201, ...ok({ ...created, id: value }) });
      const error = await upload().catch((e: unknown) => e);
      expect(error, label).toBeInstanceOf(ImagineError);
      expect((error as ImagineError).message).toContain("`id`");
      expect(fn).toHaveBeenCalledTimes(1);
      expect(calls.map((call) => call.method)).toEqual(["POST"]);
    }
  });

  it("rejects missing, malformed, or unsupported upload URLs without leaking their values", async () => {
    const urls: unknown[] = [
      undefined, null, "", " ", 42, true, [], {}, "/put", "//storage.test/put",
      " https://storage.test/put", "https://storage.test/put\n",
      "https:storage.test/put", "https:/storage.test/put",
      "https://storage.test/put\\part?signature=private-token",
      "ftp://storage.test/put", "file:///tmp/put", "data:text/plain,bytes",
      "https://user:secret@storage.test/put?signature=private-token",
    ];
    for (const upload_url of urls) {
      const { calls, fn } = mockFetch({ status: 201, ...ok({ ...created, upload_url }) });
      const error = await upload().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImagineError);
      expect((error as ImagineError).message).toContain("`upload_url`");
      expect(String(error)).not.toContain("private-token");
      expect(String(error)).not.toContain("secret");
      expect(String(error)).not.toContain("test-key");
      expect((error as ImagineError).body).toBeUndefined();
      expect(fn).toHaveBeenCalledTimes(1);
      expect(calls.map((call) => call.method)).toEqual(["POST"]);
    }
  });

  it("does not start a storage PUT or status check for a malformed initialization when waiting", async () => {
    const { calls, fn } = mockFetch({ status: 201, ...ok({ id: "f1", upload_url: null }) });
    await expect(client({ maxRetries: 2 }).files.upload(bytes, { contentType: "image/png" })).rejects.toBeInstanceOf(ImagineError);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.method)).toEqual(["POST"]);
  });

  it("preserves valid HTTPS signatures and credential isolation, and accepts HTTP storage URLs", async () => {
    for (const upload_url of [
      signedUrl,
      "http://storage.test/put?sig=local-dev",
      "https://storage.test/put?sig=a\\b",
      "HTTPS://Storage.Test:443/unprocessed/f1?sig=Raw%2FPart",
    ]) {
      const { calls, fn } = mockFetch({ status: 201, ...ok({ ...created, upload_url }) }, { status: 200 });
      await expect(upload()).resolves.toMatchObject({ id: "f1", status: "pending" });
      expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
      expect(fn.mock.calls[1]?.[0]).toBe(upload_url);
      expect(calls[1]!.url.href).toBe(new URL(upload_url).href);
      expect(calls[1]!.headers).toEqual({ "content-type": "image/png" });
      expect(calls[1]!.body).toBe(bytes);
    }
  });
});
