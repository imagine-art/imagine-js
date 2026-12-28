import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConnectionError, ImagineError, type AppRun, type Generation } from "../src/index.js";
import { client } from "./helpers.js";

// These use a real local server: dropped connections and half-sent files are what matters here.
let dir: string;
const cleanups: Array<() => unknown> = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "imagine-"));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await rm(dir, { recursive: true, force: true });
});

/** Answers request number n with handler n, and repeats the last one. */
async function serve(...handlers: RequestListener[]) {
  const requests: Array<{ url: string; headers: Record<string, unknown> }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url!, headers: req.headers });
    handlers[Math.min(requests.length, handlers.length) - 1]!(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const send = (body: string | Buffer, type = "video/mp4"): RequestListener => (_, res) => {
  res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(body) });
  res.end(body);
};
const status = (code: number, headers = {}): RequestListener => (_, res) => {
  res.writeHead(code, headers);
  res.end("no");
};
/** Sends 4 of 10 bytes, then drops the connection. */
const drop: RequestListener = (_, res) => {
  res.writeHead(200, { "content-type": "video/mp4", "content-length": 10 });
  res.write("half", () => setTimeout(() => res.destroy(), 20));
};
/** Sends 4 of 10 bytes, then nothing. */
const stall: RequestListener = (_, res) => {
  res.writeHead(200, { "content-type": "video/mp4", "content-length": 10 });
  res.write("half");
};
const video = (...urls: string[]): Generation => ({ id: "g1", status: "completed", videos: urls.map((url) => ({ url })) });

describe("generations.download", () => {
  it("saves the file in a new folder, without sending the API key", async () => {
    const { requests, url } = await serve(send("a whole video"));
    const folder = join(dir, "new", "videos");
    const files = await client().generations.download(video(`${url}/out?sig=1`), folder);
    const path = join(folder, "g1.mp4");
    expect(files).toEqual([{ path, url: `${url}/out?sig=1`, contentType: "video/mp4", size: 13 }]);
    expect(await readFile(path, "utf8")).toBe("a whole video");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("/out?sig=1");
    expect(requests[0]!.headers).not.toHaveProperty("authorization");
    expect(JSON.stringify(requests)).not.toContain("test-key");
  });

  it("numbers several outputs, and finds each extension from the type or the URL", async () => {
    const { url } = await serve(send("1", "image/jpeg; charset=binary"), send("2", "application/octet-stream"), send("3", "application/octet-stream"));
    const generation: Generation = { id: "g1", status: "completed", images: [{ url: `${url}/a` }, { url: `${url}/b.PNG?x=.exe` }], videos: [{ url: `${url}/c` }] };
    const files = await client().generations.download(generation, dir);
    expect(files.map((f) => f.path)).toEqual(["g1-1.jpg", "g1-2.png", "g1-3.bin"].map((n) => join(dir, n)));
  });

  it("keeps every byte of a file that arrives in many pieces", async () => {
    const big = Buffer.alloc(3_000_000, "0123456789abcdef!");
    const { url } = await serve(send(big));
    const [file] = await client().generations.download(video(url), dir);
    expect(file!.size).toBe(big.length);
    expect((await readFile(file!.path)).equals(big)).toBe(true);
  });

  it("starts again after a dropped connection or a 503", async () => {
    const { requests, url } = await serve(drop, status(503, { "retry-after": "0" }), send("complete!!"));
    const [file] = await client({ maxRetries: 2 }).generations.download(video(url), dir);
    expect(await readFile(file!.path, "utf8")).toBe("complete!!");
    expect(requests).toHaveLength(3);
    expect(await readdir(dir)).toEqual(["g1.mp4"]);
  });

  it("leaves nothing behind, and an older file as it was, when the retries run out", async () => {
    await writeFile(join(dir, "g1.mp4"), "older");
    const { url } = await serve(drop);
    await expect(client().generations.download(video(url), dir)).rejects.toBeInstanceOf(ConnectionError);
    expect(await readdir(dir)).toEqual(["g1.mp4"]);
    expect(await readFile(join(dir, "g1.mp4"), "utf8")).toBe("older");
  });

  it("gives up on a stalled download, but not on a slow one", async () => {
    const stalled = await serve(stall);
    await expect(client({ timeoutMs: 200 }).generations.download(video(stalled.url), dir)).rejects.toThrow("nothing arrived for 200 ms");
    expect(await readdir(dir)).toEqual([]);
    const slow = await serve((_, res) => {
      res.writeHead(200, { "content-type": "video/mp4" });
      let left = 6;
      const timer = setInterval(() => (left-- ? res.write("x") : (clearInterval(timer), res.end())), 100);
    });
    const [file] = await client({ timeoutMs: 400 }).generations.download(video(slow.url), dir);
    expect(file!.size).toBe(6);
  });

  it("stops with the caller's reason, and removes the partial file", async () => {
    const { url } = await serve(stall);
    const controller = new AbortController();
    const reason = new Error("changed my mind");
    const promise = client({ maxRetries: 2 }).generations.download(video(url), dir, { signal: controller.signal });
    setTimeout(() => controller.abort(reason), 100);
    await expect(promise).rejects.toBe(reason);
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not retry an expired URL, and says why", async () => {
    const { requests, url } = await serve(status(403));
    const promise = client({ maxRetries: 2 }).generations.download(video(url), dir);
    await expect(promise).rejects.toMatchObject({ name: "ImagineError", status: 403, message: expect.stringContaining("166 hours") });
    expect(requests).toHaveLength(1);
  });

  it("refuses an empty file and a generation without outputs", async () => {
    const { requests, url } = await serve(send(""));
    await expect(client().generations.download(video(url), dir)).rejects.toThrow("empty");
    const folder = join(dir, "unused");
    await expect(client().generations.download({ id: "g2", status: "pending" }, folder)).rejects.toThrow("g2 is pending");
    expect(requests).toHaveLength(1);
    expect(existsSync(folder)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it("never writes outside the folder, whatever the id is", async () => {
    const { url } = await serve(send("x"));
    const [file] = await client().generations.download({ ...video(url), id: "../../evil" }, dir);
    expect(file!.path).toBe(join(dir, "______evil.mp4"));
  });

  it("reports a folder it cannot use as an ImagineError, before downloading", async () => {
    const { requests, url } = await serve(send("x"));
    await writeFile(join(dir, "taken"), "");
    await expect(client().generations.download(video(url), join(dir, "taken"))).rejects.toBeInstanceOf(ImagineError);
    expect(requests).toHaveLength(0);
  });
});

describe("apps.download", () => {
  const run = (urls: string[]): AppRun => ({ task_id: "t1", status: "completed", outputs: [], metadata: null, created_at: "", updated_at: "", urls });

  it("saves a run's outputs, named after the run", async () => {
    const { url } = await serve(send("x", "image/webp"));
    const files = await client().apps.download(run([`${url}/1`, `${url}/2`]), dir);
    expect(files.map((f) => f.path)).toEqual([join(dir, "t1-1.webp"), join(dir, "t1-2.webp")]);
    await expect(client().apps.download(run([]), dir)).rejects.toThrow("no outputs");
  });
});
