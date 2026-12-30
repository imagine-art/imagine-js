import { afterEach, expect, it, vi } from "vitest";
import { AuthenticationError, ConnectionError, GenerationFailedError, ImagineError, PollTimeoutError } from "../src/index.js";
import { client, fail, mockFetch, ok } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const run = (taskId: string, status = "pending") => ({ task_id: taskId, status, outputs: [] });
const accepted = ok([run("t1"), run("t2")]);

it("keeps every accepted ID and the original 401 error when polling fails", async () => {
  vi.useFakeTimers();
  const { calls } = mockFetch(accepted, fail(401, 1000, "expired key"), ok(run("t2")));
  const error: unknown = await client().apps.run("app_1", [], { executionCount: 2 }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AuthenticationError);
  if (!(error instanceof AuthenticationError)) throw new Error("Expected AuthenticationError");
  expect(error).toMatchObject({ message: "expired key", status: 401, code: 1000 });
  expect(error.body).toMatchObject({ message: "expired key" });
  expect(error.acceptedTaskIds).toEqual(["t1", "t2"]);
  const ids = error.acceptedTaskIds;
  if (!ids) throw new Error("Expected accepted App task IDs");
  expect(Object.isFrozen(ids)).toBe(true);
  expect(Reflect.set(ids, 0, "changed")).toBe(false);
  expect(Object.getOwnPropertyDescriptor(error, "acceptedTaskIds")?.writable).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
    ["POST", "/v1/flow/app/run"],
    ["GET", "/v1/flow/app/t1/status"],
    ["GET", "/v1/flow/app/t2/status"],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it("retains completed sibling IDs and the failed run result", async () => {
  const failed = run("t2", "failed");
  const { calls } = mockFetch(accepted, ok(run("t1", "completed")), ok(failed));
  const error: unknown = await client().apps.run("app_1", [], { executionCount: 2 }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GenerationFailedError);
  if (!(error instanceof GenerationFailedError)) throw new Error("Expected GenerationFailedError");
  expect(error.message).toBe("App run t2 failed");
  expect(error.result).toEqual({ ...failed, urls: [] });
  expect(error.body).toBe(error.result);
  expect(error.acceptedTaskIds).toEqual(["t1", "t2"]);
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});

it("keeps accepted IDs on a polling timeout and cleans up timers", async () => {
  vi.useFakeTimers();
  const slow = (id: string) => ({ delayMs: 20_000, ...ok(run(id)) });
  const { calls } = mockFetch(accepted, slow("t1"), slow("t2"));
  const settled = client().apps.run("app_1", [], { executionCount: 2, timeoutMs: 6000 }).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(6000);
  const error: unknown = await settled;
  expect(error).toBeInstanceOf(PollTimeoutError);
  if (!(error instanceof PollTimeoutError)) throw new Error("Expected PollTimeoutError");
  expect(error.acceptedTaskIds).toEqual(["t1", "t2"]);
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("exposes the sole accepted task after a polling failure", async () => {
  const { calls } = mockFetch(ok([run("only")]), fail(401, 1000, "expired"));
  const error: unknown = await client().apps.run("app_1", []).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AuthenticationError);
  if (!(error instanceof AuthenticationError)) throw new Error("Expected AuthenticationError");
  expect(error.acceptedTaskIds).toEqual(["only"]);
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
});

it("can resume an accepted task without another submission", async () => {
  const { calls } = mockFetch(ok([run("t1")]), fail(401, 1000, "expired"), ok(run("t1", "completed")));
  const sdk = client();
  const error: unknown = await sdk.apps.run("app_1", []).catch((e: unknown) => e);
  if (!(error instanceof AuthenticationError) || !error.acceptedTaskIds) throw new Error("Expected accepted task IDs");
  const [taskId] = error.acceptedTaskIds;
  if (!taskId) throw new Error("Expected one accepted task ID");
  await expect(sdk.apps.wait(taskId)).resolves.toMatchObject({ task_id: "t1", status: "completed" });
  expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
    ["POST", "/v1/flow/app/run"],
    ["GET", "/v1/flow/app/t1/status"],
    ["GET", "/v1/flow/app/t1/status"],
  ]);
});

it("does not invent accepted IDs when the submission itself fails", async () => {
  const { calls } = mockFetch(fail(401, 1000, "expired"));
  const error: unknown = await client().apps.run("app_1", []).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AuthenticationError);
  expect(error).not.toHaveProperty("acceptedTaskIds");
  expect(calls.map((call) => call.method)).toEqual(["POST"]);
});

it("retains the network cause after an accepted submission", async () => {
  const failure = new TypeError("connection lost");
  const { calls } = mockFetch(ok([run("t1")]), failure);
  const error: unknown = await client().apps.run("app_1", []).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConnectionError);
  if (!(error instanceof ConnectionError)) throw new Error("Expected ConnectionError");
  expect(error.cause).toBe(failure);
  expect(error.acceptedTaskIds).toEqual(["t1"]);
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
});

it("preserves an SDK error that already has nonconfigurable recovery metadata", async () => {
  const sdk = client();
  const failure = new AuthenticationError("expired", { status: 401 });
  const stack = failure.stack;
  Object.defineProperty(failure, "acceptedTaskIds", { value: Object.freeze(["previous"]), enumerable: true });
  vi.spyOn(sdk.apps, "wait").mockRejectedValue(failure);
  const { calls } = mockFetch(ok([run("current")]));
  const error: unknown = await sdk.apps.run("app_1", []).catch((e: unknown) => e);
  expect(error).toBe(failure);
  expect(failure.stack).toBe(stack);
  expect(Object.getPrototypeOf(failure)).toBe(AuthenticationError.prototype);
  expect(failure.status).toBe(401);
  expect(calls.map((call) => call.method)).toEqual(["POST"]);
});

it("refreshes recovery IDs when a polling error instance is reused", async () => {
  const sdk = client();
  const failure = new AuthenticationError("expired", { status: 401 });
  vi.spyOn(sdk.apps, "wait").mockRejectedValue(failure);
  const { calls } = mockFetch(ok([run("first")]), ok([run("second")]));
  const first: unknown = await sdk.apps.run("app_1", []).catch((e: unknown) => e);
  expect(first).toBe(failure);
  expect(failure.acceptedTaskIds).toEqual(["first"]);
  const second: unknown = await sdk.apps.run("app_1", []).catch((e: unknown) => e);
  expect(second).toBe(failure);
  expect(failure.acceptedTaskIds).toEqual(["second"]);
  expect(calls.map((call) => call.method)).toEqual(["POST", "POST"]);
});

it.each([
  ["non-extensible", Object.preventExtensions],
  ["sealed", Object.seal],
  ["frozen", Object.freeze],
])("preserves a %s SDK polling error without adding metadata", async (_name, restrict) => {
  const sdk = client();
  const failure = restrict(new AuthenticationError("expired", { status: 401 }));
  vi.spyOn(sdk.apps, "wait").mockRejectedValue(failure);
  const { calls } = mockFetch(ok([run("t1")]));
  const error: unknown = await sdk.apps.run("app_1", []).catch((e: unknown) => e);
  expect(error).toBe(failure);
  expect(error).not.toHaveProperty("acceptedTaskIds");
  expect(calls.map((call) => call.method)).toEqual(["POST"]);
});

it("keeps recovery IDs separate for concurrent App submissions", async () => {
  const { calls } = mockFetch(
    ok([run("first")]), ok([run("second")]),
    fail(401, 1000, "expired"), fail(401, 1000, "expired"),
  );
  const sdk = client();
  const [first, second] = await Promise.allSettled([
    sdk.apps.run("app_1", []),
    sdk.apps.run("app_2", []),
  ]);
  if (first.status !== "rejected" || second.status !== "rejected") throw new Error("Expected polling failures");
  expect(first.reason).toBeInstanceOf(AuthenticationError);
  expect(second.reason).toBeInstanceOf(AuthenticationError);
  expect(first.reason).not.toBe(second.reason);
  expect(first.reason.acceptedTaskIds).toEqual(["first"]);
  expect(second.reason.acceptedTaskIds).toEqual(["second"]);
  expect(calls.map((call) => [call.method, call.url.pathname])).toEqual([
    ["POST", "/v1/flow/app/run"],
    ["POST", "/v1/flow/app/run"],
    ["GET", "/v1/flow/app/first/status"],
    ["GET", "/v1/flow/app/second/status"],
  ]);
});

it("keeps the first polling failure when the caller aborts during sibling cleanup", async () => {
  const sdk = client();
  const controller = new AbortController();
  const failure = new AuthenticationError("expired", { status: 401 });
  const callerReason = new Error("stop");
  let rejectFirst: (reason: unknown) => void = () => {};
  let siblingSignal: AbortSignal | undefined;
  vi.spyOn(sdk.apps, "wait").mockImplementation((taskId, options) => {
    if (taskId === "t1") return new Promise((_resolve, reject) => { rejectFirst = reject; });
    const signal = options?.signal;
    if (!signal) throw new Error("Expected sibling signal");
    siblingSignal = signal;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const { calls } = mockFetch(accepted);
  const settled = sdk.apps.run("app_1", [], { signal: controller.signal, executionCount: 2 }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(siblingSignal).toBeDefined());
  rejectFirst(failure);
  await vi.waitFor(() => expect(siblingSignal?.aborted).toBe(true));
  controller.abort(callerReason);
  const error: unknown = await settled;
  expect(error).toBe(failure);
  expect(failure.acceptedTaskIds).toEqual(["t1", "t2"]);
  expect(callerReason).not.toHaveProperty("acceptedTaskIds");
  expect(calls.map((call) => call.method)).toEqual(["POST"]);
});

it.each([
  ["ordinary Error", () => new Error("stop")],
  ["SDK error", () => new ImagineError("stop")],
  ["frozen SDK error", () => Object.freeze(new ImagineError("stop"))],
  ["non-Error reason", () => "stop"],
])("preserves a caller's %s abort reason after submission", async (_name, makeReason) => {
  const controller = new AbortController();
  const reason = makeReason();
  const { calls } = mockFetch(ok([run("t1")]), { delayMs: 20_000, ...ok(run("t1")) });
  const settled = client().apps.run("app_1", [], { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  controller.abort(reason);
  expect(await settled).toBe(reason);
  if (reason instanceof ImagineError) expect(reason).not.toHaveProperty("acceptedTaskIds");
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
});

it("does not inspect a caller's opaque abort reason", async () => {
  const controller = new AbortController();
  const reason = new Proxy(new ImagineError("stop"), {
    getPrototypeOf() { throw new Error("abort reason was inspected"); },
  });
  const { calls } = mockFetch(ok([run("t1")]), { delayMs: 20_000, ...ok(run("t1")) });
  const settled = client().apps.run("app_1", [], { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  controller.abort(reason);
  expect(await settled).toBe(reason);
  expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
});

it("preserves default cancellation and makes no request when already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const { calls } = mockFetch();
  const error: unknown = await client().apps.run("app_1", [], { signal: controller.signal }).catch((e: unknown) => e);
  expect(error).toBe(controller.signal.reason);
  expect(error).not.toHaveProperty("acceptedTaskIds");
  expect(calls).toHaveLength(0);
});
