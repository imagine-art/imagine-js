import type { FileHandle } from "node:fs/promises";
import { backoff, parseRetryAfter, type Imagine } from "./client.js";
import { ConnectionError, ImagineError } from "./errors.js";
import { follow, MAX_TIMER_MS, sleep } from "./poll.js";
import type { DownloadedFile, RequestOptions } from "./types.js";

const EXTENSIONS: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
  "image/svg+xml": "svg", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/ogg": "ogg",
  "audio/flac": "flac", "model/gltf-binary": "glb",
};

/** Saves every URL in `dir` as `<id>.<ext>`, or `<id>-1.<ext>`, `<id>-2.<ext>` ... when there are several. */
export async function downloadAll(
  client: Imagine,
  id: string,
  urls: string[],
  dir: string,
  options: RequestOptions,
): Promise<DownloadedFile[]> {
  options.signal?.throwIfAborted();
  const { mkdir } = await import("node:fs/promises");
  await onDisk(dir, () => mkdir(dir, { recursive: true }));
  // The id becomes part of a path, so it must not be able to leave `dir`.
  const name = id.replace(/[^\w-]/g, "_");
  const files: DownloadedFile[] = [];
  for (const [i, url] of urls.entries()) {
    files.push(await downloadOne(client, url, dir, urls.length > 1 ? `${name}-${i + 1}` : name, options.signal));
  }
  return files;
}

/** Downloads one URL, starting again after a dropped connection, a 429 or a 5xx. */
async function downloadOne(
  client: Imagine,
  url: string,
  dir: string,
  name: string,
  signal: AbortSignal | undefined,
): Promise<DownloadedFile> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await tryDownload(url, dir, name, client.timeoutMs, signal);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!(error instanceof Temporary)) throw error;
      if (attempt >= client.maxRetries) throw error.reason;
      await sleep(error.retryAfterMs ?? backoff(attempt), signal);
    }
  }
}

/** A failure worth another try. `reason` is what the caller sees once the retries run out. */
class Temporary extends Error {
  constructor(
    readonly reason: ImagineError,
    readonly retryAfterMs?: number,
  ) {
    super(reason.message);
  }
}

async function tryDownload(
  url: string,
  dir: string,
  name: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<DownloadedFile> {
  const { open, rename, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { randomUUID } = await import("node:crypto");

  // A large video can take longer than timeoutMs, so the time limit is on silence, not on the whole
  // download: it starts again whenever bytes arrive.
  const controller = new AbortController();
  const unfollow = follow(signal, controller);
  let stalled = false;
  const timer =
    timeoutMs === Infinity
      ? undefined
      : setTimeout(() => {
          stalled = true;
          controller.abort();
        }, Math.min(timeoutMs, MAX_TIMER_MS));
  const network = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      const why = stalled ? `Download stalled: nothing arrived for ${timeoutMs} ms` : `Download failed: ${String(cause)}`;
      throw new Temporary(new ConnectionError(why, { cause }));
    }
  };

  const part = join(dir, `.${name}.${randomUUID()}.part`);
  let handle: FileHandle | undefined;
  let saved = false;
  try {
    // A signed storage URL: it must not get the API key.
    const response = await network(() => fetch(url, { signal: controller.signal }));
    if (!response.ok) throw refused(response);
    if (!response.body) throw new ImagineError("The output file is empty.", { status: response.status });

    const file = (handle = await onDisk(part, () => open(part, "wx")));
    const reader = response.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await network(() => reader.read());
      if (done) break;
      await onDisk(part, () => file.appendFile(value));
      size += value.byteLength;
      timer?.refresh();
    }
    // Content-Length counts compressed bytes, so it can only be compared when there is no encoding.
    const expected = response.headers.has("content-encoding") ? null : response.headers.get("content-length");
    if (expected !== null && Number(expected) !== size) {
      throw new Temporary(new ConnectionError(`Download failed: got ${size} of ${expected} bytes`));
    }
    if (size === 0) throw new ImagineError("The output file is empty.", { status: response.status });
    await onDisk(part, () => file.close());
    handle = undefined;

    signal?.throwIfAborted();
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || undefined;
    const path = join(dir, `${name}.${extension(contentType, url)}`);
    await onDisk(path, () => rename(part, path));
    saved = true;
    return { path, url, contentType, size };
  } finally {
    clearTimeout(timer);
    unfollow();
    if (!saved) {
      controller.abort(); // stop a transfer that is still running
      await handle?.close().catch(() => {});
      await rm(part, { force: true }).catch(() => {});
    }
  }
}

function refused(response: Response): Error {
  const { status } = response;
  const expired = status === 403 || status === 404 || status === 410;
  const error = new ImagineError(
    `Downloading the output failed: HTTP ${status}${expired ? ". Output URLs expire after 166 hours." : ""}`,
    { status },
  );
  if (status !== 429 && status < 500) return error;
  return new Temporary(error, parseRetryAfter(response.headers.get("retry-after")));
}

/** Runs a file operation, and turns its failure into an ImagineError that names the path. */
async function onDisk<T>(path: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    throw new ImagineError(`Could not save to ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** From the Content-Type, then the URL's own extension. Storage often serves files as application/octet-stream. */
function extension(contentType: string | undefined, url: string): string {
  if (contentType !== undefined && Object.hasOwn(EXTENSIONS, contentType)) return EXTENSIONS[contentType]!;
  return /\.([a-z0-9]{1,5})$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? "bin";
}
