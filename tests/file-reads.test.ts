import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { ImagineError } from "../src/index.js";
import { readUnknownSize } from "../src/resources/files.js";
import { client, mockFetch, ok } from "./helpers.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

afterEach(() => {
  vi.mocked(open).mockReset();
  vi.unstubAllGlobals();
});

const created = { status: 201, ...ok({ id: "f1", upload_url: "https://storage.test/put" }) };

function source(bytes: Uint8Array, size = 0) {
  let offset = 0;
  const handle = {
    stat: vi.fn(async () => ({ size, isFile: () => size > 0 })),
    read: vi.fn(async (buffer: Buffer) => {
      const length = Math.min(buffer.length, bytes.length - offset);
      buffer.set(bytes.subarray(offset, offset + length));
      offset += length;
      return { bytesRead: length, buffer };
    }),
    readFile: vi.fn(async () => Buffer.from(bytes)),
    close: vi.fn(async () => {}),
  };
  vi.mocked(open).mockResolvedValue(handle as unknown as FileHandle);
  return handle;
}

it("uploads bytes from a zero-size-reported source and closes its handle", async () => {
  const bytes = Uint8Array.from([0, 255, 1, 128]);
  const handle = source(bytes);
  const { calls } = mockFetch(created, { status: 200 });
  await expect(client().files.upload("virtual.png", { wait: false })).resolves.toMatchObject({ id: "f1" });
  expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
  expect(calls[0]!.body).toMatchObject({ content_length: bytes.length });
  const uploaded = calls[1]?.body;
  if (!(uploaded instanceof Uint8Array)) throw new Error("Expected uploaded bytes");
  expect(Buffer.from(uploaded)).toEqual(Buffer.from(bytes));
  expect(handle.readFile).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it("rejects an empty zero-size-reported source before HTTP and closes it", async () => {
  const handle = source(new Uint8Array());
  const { fn } = mockFetch();
  await expect(client().files.upload("empty.png")).rejects.toThrow(/0 bytes/);
  expect(fn).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it("closes a size-rejected path before reading or requesting an upload", async () => {
  const handle = source(Uint8Array.from([1]), 100 * 1024 * 1024 + 1);
  const { fn } = mockFetch();
  await expect(client().files.upload("huge.png")).rejects.toBeInstanceOf(ImagineError);
  expect(handle.read).not.toHaveBeenCalled();
  expect(handle.readFile).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledTimes(1);
  expect(fn).not.toHaveBeenCalled();
});

it("reads partial binary chunks in order without reading past the limit", async () => {
  const bytes = Uint8Array.from([0, 255, 2, 3, 4]);
  let offset = 0;
  const read = vi.fn(async (buffer: Buffer) => {
    const length = Math.min(2, buffer.length, bytes.length - offset);
    buffer.set(bytes.subarray(offset, offset + length));
    offset += length;
    return length;
  });
  await expect(readUnknownSize(read, bytes.length)).resolves.toEqual(Buffer.from(bytes));
  expect(offset).toBe(bytes.length);
  expect(read).toHaveBeenCalledTimes(4); // includes the EOF probe
});

it("reuses each chunk buffer across one-byte partial reads", async () => {
  const alloc = vi.spyOn(Buffer, "allocUnsafe");
  try {
    let produced = 0;
    const allocationsDuringReads: number[] = [];
    const read = async (buffer: Buffer) => {
      allocationsDuringReads.push(alloc.mock.calls.length);
      if (produced === 10) return 0;
      buffer[0] = produced;
      produced += 1;
      return 1;
    };
    const result = await readUnknownSize(read, 20);
    expect(result).toEqual(Buffer.from(Uint8Array.from({ length: 10 }, (_, index) => index)));
    expect(allocationsDuringReads).toEqual(Array(11).fill(1));
  } finally {
    alloc.mockRestore();
  }
});

it("rejects one byte beyond the limit and stops consuming a continuing source", async () => {
  let consumed = 0;
  const read = vi.fn(async (buffer: Buffer) => {
    const length = Math.min(2, buffer.length);
    buffer.fill(7, 0, length);
    consumed += length;
    return length;
  });
  const error: unknown = await readUnknownSize(read, 5).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ImagineError);
  expect((error as Error).message).toMatch(/this one is 6 bytes/);
  expect(consumed).toBe(6);
  expect(read).toHaveBeenCalledTimes(3);
});

it("handles exact and one-byte-over limits at a chunk boundary", async () => {
  const limit = 64 * 1024;
  const source = async (length: number) => {
    let remaining = length;
    const read = vi.fn(async (buffer: Buffer) => {
      const count = Math.min(buffer.length, remaining);
      buffer.fill(9, 0, count);
      remaining -= count;
      return count;
    });
    return { read, result: await readUnknownSize(read, limit).catch((error: unknown) => error), remaining };
  };
  const exact = await source(limit);
  expect(exact.result).toEqual(Buffer.alloc(limit, 9));
  expect(exact.read).toHaveBeenCalledTimes(2); // full chunk, then EOF probe
  const oversized = await source(limit + 2);
  expect(oversized.result).toBeInstanceOf(ImagineError);
  expect(oversized.remaining).toBe(1);
  expect(oversized.read).toHaveBeenCalledTimes(2); // stops after the first excess byte
});

it("stops between reads when the caller aborts", async () => {
  const controller = new AbortController();
  const reason = new Error("stop");
  const read = vi.fn(async (buffer: Buffer) => {
    buffer[0] = 4;
    controller.abort(reason);
    return 1;
  });
  await expect(readUnknownSize(read, 5, controller.signal)).rejects.toBe(reason);
  expect(read).toHaveBeenCalledTimes(1);
});

it("does not open or request anything for an already-aborted upload", async () => {
  const controller = new AbortController();
  controller.abort("stop");
  const { fn } = mockFetch();
  await expect(client().files.upload("virtual.png", { signal: controller.signal })).rejects.toBe("stop");
  expect(open).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
});

it("does not request an upload when opening the local source fails", async () => {
  vi.mocked(open).mockRejectedValue(new Error("open failed"));
  const { fn } = mockFetch();
  await expect(client().files.upload("missing.png")).rejects.toBeInstanceOf(Error);
  expect(fn).not.toHaveBeenCalled();
});

it("settles promptly on abort during opening, then closes the eventual handle", async () => {
  const handle = source(Uint8Array.from([1]));
  let finishOpen: (handle: FileHandle) => void = () => {};
  vi.mocked(open).mockReturnValue(new Promise((resolve) => { finishOpen = resolve; }));
  const controller = new AbortController();
  const reason = new Error("stop");
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  controller.abort(reason);
  await expect(settled).resolves.toBe(reason);
  expect(handle.close).not.toHaveBeenCalled();
  finishOpen(handle as unknown as FileHandle);
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  expect(fn).not.toHaveBeenCalled();
});

it("settles promptly on abort during a read, then closes after that read settles", async () => {
  const handle = source(Uint8Array.from([1]));
  let finishRead: (result: { bytesRead: number; buffer: Buffer }) => void = () => {};
  handle.read.mockImplementation((buffer) => new Promise((resolve) => { finishRead = resolve; }));
  const controller = new AbortController();
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(handle.read).toHaveBeenCalledTimes(1));
  controller.abort("stop");
  await expect(settled).resolves.toBe("stop");
  expect(handle.close).not.toHaveBeenCalled();
  finishRead({ bytesRead: 1, buffer: Buffer.from([1]) });
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  expect(fn).not.toHaveBeenCalled();
});

it("observes a late read rejection and closes after cancellation", async () => {
  const handle = source(Uint8Array.from([1]));
  let failRead: (error: Error) => void = () => {};
  handle.read.mockImplementation(() => new Promise((_resolve, reject) => { failRead = reject; }));
  const controller = new AbortController();
  const reason = new Error("stop");
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(handle.read).toHaveBeenCalledTimes(1));
  controller.abort(reason);
  expect(await settled).toBe(reason);
  failRead(new Error("late read failure"));
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  expect(fn).not.toHaveBeenCalled();
});

it("settles promptly on abort during stat, then closes after stat settles", async () => {
  const handle = source(Uint8Array.from([1]));
  let finishStat: (info: { size: number; isFile: () => boolean }) => void = () => {};
  handle.stat.mockImplementation(() => new Promise((resolve) => { finishStat = resolve; }));
  const controller = new AbortController();
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(handle.stat).toHaveBeenCalledTimes(1));
  controller.abort("stop");
  await expect(settled).resolves.toBe("stop");
  expect(handle.close).not.toHaveBeenCalled();
  finishStat({ size: 0, isFile: () => false });
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  expect(handle.read).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
});

it("preserves a local read failure when closing also fails", async () => {
  const handle = source(Uint8Array.from([1]));
  const failure = new Error("read failed");
  handle.read.mockRejectedValue(failure);
  handle.close.mockRejectedValue(new Error("close failed"));
  const { fn } = mockFetch();
  const error: unknown = await client().files.upload("virtual.png").catch((e: unknown) => e);
  expect(error === failure || (error instanceof Error && error.cause === failure)).toBe(true);
  expect(handle.close).toHaveBeenCalledTimes(1);
  expect(fn).not.toHaveBeenCalled();
});

it("closes after a stat failure without sending HTTP requests", async () => {
  const handle = source(Uint8Array.from([1]));
  const failure = new Error("stat failed");
  handle.stat.mockRejectedValue(failure);
  const { fn } = mockFetch();
  const error: unknown = await client().files.upload("virtual.png").catch((e: unknown) => e);
  expect(error === failure || (error instanceof Error && error.cause === failure)).toBe(true);
  expect(handle.close).toHaveBeenCalledTimes(1);
  expect(handle.read).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
});

it("checks cancellation after local cleanup and before upload initialization", async () => {
  const handle = source(Uint8Array.from([1]));
  const controller = new AbortController();
  let finishClose: () => void = () => {};
  handle.close.mockImplementation(() => new Promise((resolve) => { finishClose = resolve; }));
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  controller.abort("stop");
  finishClose();
  await expect(settled).resolves.toBe("stop");
  expect(fn).not.toHaveBeenCalled();
});

it("keeps the caller's abort reason if cleanup fails during cancellation", async () => {
  const handle = source(Uint8Array.from([1]));
  const controller = new AbortController();
  const reason = new Error("stop");
  let failClose: (error: Error) => void = () => {};
  handle.close.mockImplementation(() => new Promise((_resolve, reject) => { failClose = reject; }));
  const { fn } = mockFetch();
  const settled = client().files.upload("virtual.png", { signal: controller.signal }).catch((e: unknown) => e);
  await vi.waitFor(() => expect(handle.close).toHaveBeenCalledTimes(1));
  controller.abort(reason);
  failClose(new Error("close failed"));
  expect(await settled).toBe(reason);
  expect(handle.close).toHaveBeenCalledTimes(1);
  expect(fn).not.toHaveBeenCalled();
});
