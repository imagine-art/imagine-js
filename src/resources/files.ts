import type { FileHandle } from "node:fs/promises";
import type { Imagine } from "../client.js";
import { ConnectionError, ImagineError, InternalServerError } from "../errors.js";
import { paginate } from "../paginate.js";
import { linkSignal, poll, Retry } from "../poll.js";
import { parseSecureURL } from "../secure-url.js";
import type { FileSummary, ListParams, Page, RequestOptions, UploadedFile, UploadOptions } from "../types.js";

const MAX_BYTES = 100 * 1024 * 1024;
// The API doesn't return an asset URL, so it is built from the id. This host serves uploads made through
// both the production and the dev API (checked 2026-12-09), so it doesn't follow `baseURL`.
const ASSET_URL = "https://asset.imagine.art/processed/";
// The upload's timeout: the client's timeoutMs plus 4 s per MB, i.e. at least 256 KB/s (about 7.7 min for 100 MB).
const MS_PER_MB = 4000;

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  avif: "image/avif", heic: "image/heic", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  m4v: "video/x-m4v", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
  ogg: "audio/ogg", flac: "audio/flac",
};

export class Files {
  constructor(private readonly client: Imagine) {}

  /**
   * Uploads an image, video or audio file (up to 100 MB) and returns its public URL for any URL input.
   * Accepts bytes (Buffer or Uint8Array), a Blob or File, or a file path (Node.js only).
   * By default waits until the file is processed, which usually takes 10 to 30 seconds.
   */
  async upload(file: Uint8Array | Blob | string, options: UploadOptions = {}): Promise<UploadedFile> {
    // Work out the file type first, before touching the disk.
    // If we cannot tell the type, we fail fast and never read the file at all.
    const contentType = options.contentType ?? guessContentType(file);
    if (!contentType) throw new ImagineError("Pass `contentType`, such as image/png: it could not be guessed from the file.");
    const body = typeof file === "string" ? await readWithinLimit(file, options.signal) : file;
    const size = body instanceof Uint8Array ? body.byteLength : body.size;
    checkSize(size);
    options.signal?.throwIfAborted();

    const created = await this.client.request<{ id: string; type?: string; upload_url: string }>(
      "POST",
      "/assets/files/uploads",
      { body: { content_type: contentType, content_length: size }, signal: options.signal },
    );
    // A signed storage URL: it must not get the API key. Validate it before
    // sending any bytes, so a plaintext or malformed URL returned by the API
    // cannot receive the file or point the upload at an unintended address.
    const uploadURL = parseSecureURL(created.upload_url, "The upload URL returned by the API");
    const timeoutMs = this.client.timeoutMs + Math.ceil((size / (1024 * 1024)) * MS_PER_MB);
    const timeout = linkSignal(timeoutMs, options.signal);
    let put: Response;
    try {
      put = await fetch(uploadURL, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: body as NonNullable<RequestInit["body"]>,
        signal: timeout.signal,
      });
      await put.arrayBuffer(); // drain the reply inside the timeout
    } catch (cause) {
      if (options.signal?.aborted) throw options.signal.reason;
      throw new ConnectionError(
        timeout.timedOut ? `Upload timed out after ${Math.round(timeoutMs / 1000)} s` : `Upload failed: ${String(cause)}`,
        { cause },
      );
    } finally {
      timeout.done();
    }
    if (!put.ok) throw new ImagineError(`Uploading the file failed: HTTP ${put.status}`, { status: put.status });

    const url = ASSET_URL + created.id;
    if (options.wait === false) {
      return { id: created.id, url, status: "pending", ...(created.type ? { type: created.type } : {}) };
    }
    const done = await poll(
      async (signal) => {
        try {
          return await this.status(created.id, { signal });
        } catch (error) {
          // The status endpoint can answer 500 for a moment while the file is processed.
          if (error instanceof InternalServerError) throw Retry;
          throw error;
        }
      },
      (f) => f.status !== "pending",
      { intervalMs: 2000, timeoutMs: options.timeoutMs ?? 120_000, what: `File ${created.id}`, signal: options.signal },
    );
    if (done.status === "error") throw new ImagineError(`File ${created.id} could not be processed`, { body: done });
    return done;
  }

  /** The processing status of an upload. */
  async status(id: string, options: RequestOptions = {}): Promise<UploadedFile> {
    const file = await this.client.request<Omit<UploadedFile, "url"> & Pick<UploadedFile, "id" | "status">>(
      "GET",
      `/assets/files/${encodeURIComponent(id)}/status`,
      options,
    );
    return { ...file, url: ASSET_URL + file.id };
  }

  /** Your uploads, newest first. `limit` is 1 to 100 (default 20). */
  list(params: ListParams = {}, options: RequestOptions = {}): Promise<Page<FileSummary>> {
    return this.client.requestPage<FileSummary>("/assets/files", { ...params }, options);
  }

  /** Every upload, newest first: loop with `for await`, and pages are fetched as you reach them. */
  listAll(params: ListParams = {}, options: RequestOptions = {}): AsyncGenerator<FileSummary, void, undefined> {
    return paginate((p: ListParams, o) => this.list(p, o), params, options);
  }

  /** Deletes an upload; its URL stops working. */
  delete(id: string, options: RequestOptions = {}): Promise<{ id: string; deleted: boolean }> {
    return this.client.request("DELETE", `/assets/files/${encodeURIComponent(id)}`, options);
  }
}

/** Checks a path's reported size, then bounds reads from sources whose size is unknown. */
async function readWithinLimit(path: string, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const { open } = await import("node:fs/promises");
  signal?.throwIfAborted();
  const opening = open(path, "r");
  let handle: FileHandle;
  try {
    handle = await abortable(opening, signal);
  } catch (error) {
    // An open already in progress may return a handle after cancellation.
    if (signal?.aborted) void opening.then((opened) => opened.close()).catch(() => {});
    throw error;
  }
  let pending: Promise<unknown> | undefined;
  let failed = false;
  const complete = async <T>(operation: Promise<T>): Promise<T> => {
    pending = operation;
    const value = await abortable(operation, signal);
    pending = undefined;
    return value;
  };
  try {
    signal?.throwIfAborted();
    const info = await complete(handle.stat());
    signal?.throwIfAborted();
    // A zero-size-reported path may still produce bytes, such as /dev/stdin or /proc files.
    if (info.size > MAX_BYTES) checkSize(info.size);
    if (info.isFile() && info.size > 0) {
      const bytes = await complete(handle.readFile({ signal }));
      signal?.throwIfAborted();
      return bytes;
    }
    return await readUnknownSize(
      async (buffer) => (await complete(handle.read(buffer, 0, buffer.length, null))).bytesRead,
      MAX_BYTES,
      signal,
    );
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (pending && signal?.aborted) {
      // The OS read may not be interruptible. Keep the handle owned until it settles.
      void pending.finally(() => handle.close()).catch(() => {});
    } else {
      try {
        await handle.close();
      } catch (error) {
        if (!failed) {
          signal?.throwIfAborted();
          throw error;
        }
      }
    }
  }
}

/** @internal Reads one chunk at a time, probing one byte past the limit before accepting EOF. */
export async function readUnknownSize(
  read: (buffer: Buffer) => Promise<number>,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    signal?.throwIfAborted();
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1 - size));
    let filled = 0;
    while (filled < buffer.length) {
      signal?.throwIfAborted();
      const bytesRead = await read(buffer.subarray(filled));
      signal?.throwIfAborted();
      if (bytesRead === 0) {
        size += filled;
        checkSize(size, maxBytes);
        if (filled > 0) chunks.push(buffer.subarray(0, filled));
        return Buffer.concat(chunks, size);
      }
      filled += bytesRead;
    }
    size += filled;
    if (size > maxBytes) checkSize(size, maxBytes);
    chunks.push(buffer);
  }
}

/** Rejects promptly on cancellation while the operation remains observed by its owner. */
function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function checkSize(size: number, maxBytes = MAX_BYTES): void {
  if (size < 1 || size > maxBytes) {
    const limit = maxBytes === MAX_BYTES ? "100 MB" : `${maxBytes} bytes`;
    throw new ImagineError(`Files must be 1 byte to ${limit}; this one is ${size} bytes.`);
  }
}

/** Guesses the file type from a path's extension, or uses the type a Blob already carries. */
function guessContentType(file: Uint8Array | Blob | string): string | undefined {
  if (typeof file === "string") {
    const extension = file.split(".").pop()?.toLowerCase() ?? "";
    // Only look at the types we listed ourselves. Without this check a path such as
    // take.constructor would pick up a built in JavaScript function as its file type.
    return Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined;
  }
  if (typeof Blob !== "undefined" && file instanceof Blob && file.type) return file.type;
  return undefined;
}
