import type { Imagine } from "../client.js";
import { ConnectionError, ImagineError, InternalServerError } from "../errors.js";
import { paginate } from "../paginate.js";
import { backoff, linkSignal, poll, Retry, sleep } from "../poll.js";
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
    const body = typeof file === "string" ? await readWithinLimit(file) : file;
    const size = body instanceof Uint8Array ? body.byteLength : body.size;
    checkSize(size);

    const created = await this.client.request<{ id: string; type?: string; upload_url: string }>(
      "POST",
      "/assets/files/uploads",
      { body: { content_type: contentType, content_length: size }, signal: options.signal },
    );
    // A signed storage URL: it must not get the API key. Validate it before
    // sending any bytes, so a plaintext or malformed URL returned by the API
    // cannot receive the file or point the upload at an unintended address.
    const uploadURL = parseSecureURL(created.upload_url, "The upload URL returned by the API");
    await this.put(uploadURL, body, { size, contentType, signal: options.signal });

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

  /**
   * Sends the bytes to the signed storage URL. Sending the same file again replaces it, so unlike the request
   * that created the upload this one is safe to repeat after a network error, a 429 or a 5xx.
   */
  private async put(
    url: URL,
    body: Uint8Array | Blob,
    { size, contentType, signal }: { size: number; contentType: string; signal: AbortSignal | undefined },
  ): Promise<void> {
    const timeoutMs = this.client.timeoutMs + Math.ceil((size / (1024 * 1024)) * MS_PER_MB);
    for (let attempt = 0; ; attempt += 1) {
      let response: Response | undefined;
      let failure: ConnectionError | undefined;
      const timeout = linkSignal(timeoutMs, signal);
      try {
        response = await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": contentType },
          body: body as NonNullable<RequestInit["body"]>,
          signal: timeout.signal,
        });
        await response.arrayBuffer(); // drain the reply inside the timeout
      } catch (cause) {
        if (signal?.aborted) throw signal.reason;
        failure = new ConnectionError(
          timeout.timedOut ? `Upload timed out after ${Math.round(timeoutMs / 1000)} s` : `Upload failed: ${String(cause)}`,
          { cause },
        );
      } finally {
        timeout.done();
      }
      if (!failure && response?.ok) return;
      // Another slow try after a timeout could keep the caller waiting for many more minutes.
      const temporary = failure ? !timeout.timedOut : response?.status === 429 || (response?.status ?? 0) >= 500;
      if (!temporary || attempt >= this.client.maxRetries) {
        throw failure ?? new ImagineError(`Uploading the file failed: HTTP ${response?.status}`, { status: response?.status });
      }
      await sleep(backoff(attempt), signal);
    }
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

/**
 * Reads a file from disk, but checks its size before reading it.
 *
 * Why this is needed. The old code read the whole file into memory and only then
 * checked the 100 MB limit. A big video was loaded into memory just to be refused,
 * and a file over 2 GB crashed with a raw Node error instead of a clear SDK error.
 *
 * What it does. It opens the file once, asks that open file for its size, and stops
 * with a clear error if the file is too big. Only a file within the limit is read.
 * Using the same open file for both steps means the size we check is the file we read.
 */
async function readWithinLimit(path: string): Promise<Uint8Array> {
  const { open } = await import("node:fs/promises");
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    // Only refuse early when the file is too big. Some paths, such as /dev/stdin or a
    // named pipe, say their size is 0 before they are read, so an empty looking file is
    // still read and checked afterwards by the caller, exactly as before this change.
    if (size > MAX_BYTES) checkSize(size);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function checkSize(size: number): void {
  if (size < 1 || size > MAX_BYTES) throw new ImagineError(`Files must be 1 byte to 100 MB; this one is ${size} bytes.`);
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
