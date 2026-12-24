<div align="center">

# ImagineArt JavaScript SDK

<img src="./assets/product-shots.webp" width="100%" alt="Three product shots of the same mug, made with ImagineArt from one photo">

</div>

<p align="center"><b>Generate images in your app:</b> install the SDK, set <code>IMAGINE_API_KEY</code> on your server, and <code>imagine.image.generate()</code> returns the image URL.</p>

```bash
npm i @imagineartofficial/sdk
```

<p align="center">
  <a href="https://www.npmjs.com/package/@imagineartofficial/sdk"><img src="https://img.shields.io/npm/v/@imagineartofficial/sdk?style=flat-square" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" alt="License: Apache-2.0"></a>
</p>

## What is this?

The official JavaScript and TypeScript SDK for the [ImagineArt API](https://platform.imagine.art/?ref=github-imagine-js): generate images and videos, upload files, and run workflow Apps from your server, with typed results, polling and retries built in. It has no runtime dependencies and needs Node.js 18 or newer, or any server runtime with `fetch` (Deno, Bun, Cloudflare Workers, Vercel).

## Contents

- [What is this?](#what-is-this)
- [Quickstart](#quickstart)
- [Client options](#client-options)
- [Images and videos](#images-and-videos)
- [Generations](#generations)
- [Files](#files)
- [Apps](#apps)
- [Models and prices](#models-and-prices)
- [Errors](#errors)
- [Retries, timeouts and cancelling](#retries-timeouts-and-cancelling)
- [Examples](#examples)
- [Not in v1 yet](#not-in-v1-yet)
- [Same prompt, 4 models](#same-prompt-4-models)
- [Related projects](#related-projects)

## Quickstart

Create an API key under **API keys** on the [ImagineArt platform](https://platform.imagine.art/?ref=github-imagine-js) and set it on your server:

```bash
export IMAGINE_API_KEY="your-api-key"
```

```ts
import { Imagine } from "@imagineartofficial/sdk";

const imagine = new Imagine();

const generation = await imagine.image.generate({
  model: "z-image-turbo",
  input: { prompt: "A red convertible above Cinque Terre at golden hour", aspect_ratio: "16:9" },
});

console.log(generation.images?.[0]?.url);
```

`generate` submits the job, polls until it finishes and returns the result. **Keep your key on the server.** Never ship it in browser or mobile code: call ImagineArt from your backend, as in the [Next.js example](./examples/nextjs-route-handler.ts).

## Client options

```ts
const imagine = new Imagine({
  apiKey: process.env.IMAGINE_API_KEY, // default: the IMAGINE_API_KEY environment variable
  appName: "my-app",                   // sent as the X-Imagine-App header on every request
  baseURL: "https://api.imagine.art/v1",
  timeoutMs: 60_000,                   // per HTTP request
  maxRetries: 2,                       // see "Retries, timeouts and cancelling"
});
```

| Environment variable | |
|---|---|
| `IMAGINE_API_KEY` | Your API key, used when `apiKey` isn't passed |
| `IMAGINE_BASE_URL` | Another API to call, such as the dev server `https://dev-api.imagine.art/v1`. Unset means production, `https://api.imagine.art/v1`. The `baseURL` option wins over it |

## Images and videos

```ts
const image = await imagine.image.generate({
  model: "imagineart-2.0",
  input: { prompt: "A lighthouse in a storm, oil painting", aspect_ratio: "3:2" },
});
image.images; // [{ url: "https://..." }]

const video = await imagine.video.generate({
  model: "imagineart-video-upscale",
  input: { video_url: "https://example.com/clip.mp4" },
});
video.videos; // [{ url: "https://..." }]
```

Each model takes its own `input` fields; `imagine.models.list({ limit: 100 })` returns them. Output URLs are signed and valid for 166 hours, so download what you want to keep.

Options, as the second argument:

| Option | Default | |
|---|---|---|
| `wait` | `true` | `false` returns the pending generation at once; check it later with `imagine.generations.get(id)` or `.wait(id)` |
| `pollIntervalMs` | 3000 for images, 5000 for video | Time between status checks |
| `timeoutMs` | 600 000 (10 min) | Give up polling with `PollTimeoutError` |
| `signal` | | An `AbortSignal` that stops the request and the polling |

```ts
const pending = await imagine.image.generate({ model: "z-image-turbo", input: { prompt: "a fox" } }, { wait: false });
pending.status; // "pending"
```

## Generations

```ts
// Current status, with outputs once completed: "pending" | "processing" | "completed" | "failed"
const generation = await imagine.generations.get(id);

// Poll until it ends. Throws GenerationFailedError if it fails (its credits are refunded).
const done = await imagine.generations.wait(id, { pollIntervalMs: 3000 });

// History, newest first. Filter by model or status.
for await (const g of imagine.generations.listAll({ model: "z-image-turbo", status: "completed" })) {
  console.log(g.id, g.model, g.credits, g.created_at);
}
```

### Listing everything

`generations`, `files`, `apps` and `models` each have a `list()`, which returns one page (only 20 models without a `limit`, for example), and a `listAll()`, which goes through every item. `listAll()` requests a page only when your loop reaches it, so you can `break` at any time. There, `limit` sets the page size, not the total.

To page by hand, pass the same filters again with the cursor:

```ts
const filters = { model: "z-image-turbo", status: "completed", limit: 50 } as const;
const page = await imagine.generations.list(filters);
const cursor = page.pagination?.next_cursor;
if (cursor) {
  const next = await imagine.generations.list({ ...filters, cursor });
}
```

## Files

Upload an image, video or audio file (up to 100 MB) to get a public URL you can pass to any URL input, such as `image_url`.

```ts
// A path (Node.js), bytes, or a Blob or File. The type is guessed from the extension or the Blob.
const file = await imagine.files.upload("./photo.png");
const fromBytes = await imagine.files.upload(buffer, { contentType: "image/jpeg" });

file.url; // https://asset.imagine.art/processed/<id>

const edited = await imagine.image.generate({
  model: "imagineart-2.0-edit",
  input: { prompt: "Make it winter", image_urls: [file.url] },
});
```

`upload` waits until the file is processed, usually 10 to 30 seconds. Pass `{ wait: false }` to return as soon as the bytes are sent, then check with `files.status(id)`.

```ts
await imagine.files.status(file.id);     // { id, status: "pending" | "finished" | "error", url, metadata }
await imagine.files.list({ limit: 20 }); // your uploads, newest first
await imagine.files.delete(file.id);     // the URL stops working
```

## Apps

Apps are multi-step workflows built by creators on ImagineArt. Pass each input by its `handle`; the SDK looks up the App and builds the request for you.

```ts
const { data: apps } = await imagine.apps.list();               // public Apps
const { data: mine } = await imagine.apps.list({ scope: "mine" });

const app = await imagine.apps.get("6bca8de7-db05-43a5-891f-2e2f674c49f3");
app.inputs;    // [{ id: "5892...", handle: "prompt", node_type: "image", ... }]
app.base_cost; // 5 credits, plus the creator fee for its monetization tier

const [run] = await imagine.apps.run(app.id, { prompt: "A small red paper boat on a calm blue lake" });
run.status;  // "completed"
run.urls;    // ["https://asset.imagine.art/processed/..."]
run.outputs; // [{ type: "image", status: "completed", content: { image: { content, urls: { generation, variation, thumbnail }, metadata } } }]
```

`apps.list()` returns each App without its inputs; call `apps.get(id)` to see them. `run` fetches the App itself, so you don't need to.

If two inputs share a handle, key them by input `id` instead: `{ in_2: "bold", in_3: "minimal" }`. An unknown or ambiguous key throws before anything runs. You can also pass the full input array yourself.

`run` returns one run per execution: pass `executionCount` (default 1) to run the App several times in one request. It takes the same `wait`, `pollIntervalMs` (default 5000), `timeoutMs` and `signal` options as `generate`. A run's `status` is `"pending"`, `"processing"`, `"completed"` or `"failed"`; a failed run throws `GenerationFailedError`.

```ts
const [started] = await imagine.apps.run(app.id, { prompt }, { wait: false });
const status = await imagine.apps.status(started.task_id);   // check once
const finished = await imagine.apps.wait(started.task_id);   // poll until it ends
const history = await imagine.apps.results(app.id, { limit: 10 });
```

## Models and prices

```ts
for await (const model of imagine.models.listAll()) console.log(model.id, model.inputs);
// "z-image-turbo", [{ name: "prompt", kind: "string", required: true }, ...]

const prices = await imagine.models.cost();
// { "image/generate": { "z-image-turbo": { base: 5 }, ... }, "video/generate": { ... } }
```

Prices are in credits; one credit is $0.003.

## Errors

Every error is an `ImagineError` with `status` (HTTP), `code` (ImagineArt's error code), `message` and the response `body`.

| Class | When |
|---|---|
| `AuthenticationError` | 401: the key is missing, invalid, revoked or expired |
| `InsufficientCreditsError` | 402: out of credits, or the key reached its credit limit (code 1210) |
| `RateLimitError` | 429: over 1,000 POST or 200 GET requests a minute; `retryAfterMs` says when to try again |
| `InternalServerError` | 5xx: a server or upstream failure |
| `ConnectionError` | No response: a network failure, or `timeoutMs` passed |
| `GenerationFailedError` | A generation or App run ended as failed; the final status is in `result` |
| `PollTimeoutError` | Polling gave up; the job may still finish |
| `ImagineError` | Anything else, such as 400 (invalid input), 404, 410 (model disabled), 422 or 451 (prompt rejected) |

```ts
import { GenerationFailedError, ImagineError, InsufficientCreditsError } from "@imagineartofficial/sdk";

try {
  await imagine.image.generate({ model: "z-image-turbo", input: { prompt } });
} catch (error) {
  if (error instanceof InsufficientCreditsError) {
    // top up, or raise the key's credit limit
  } else if (error instanceof GenerationFailedError) {
    // the generation failed and was refunded; try another prompt
  } else if (error instanceof ImagineError) {
    console.error(error.status, error.code, error.message);
  }
  throw error;
}
```

## Retries, timeouts and cancelling

- A **429** is retried after its `Retry-After` time, up to `maxRetries` times (default 2).
- **5xx and network errors** are retried with backoff (0.5 s, 1 s, 2 s ...) on reads only. A generate, upload or App run request is not resent after a 5xx, because the server may already have started, and charged for, the job.
- Each HTTP request times out after `timeoutMs` (default 60 s). Polling has its own `timeoutMs` (default 10 minutes).
- Pass an `AbortSignal` as `signal` to any method to cancel it, including while it polls.

## Examples

- [`examples/basic-generate.ts`](./examples/basic-generate.ts): generate an image and print its URL.
- [`examples/run-app.ts`](./examples/run-app.ts): upload a photo, run an App on it and print the outputs.
- [`examples/nextjs-route-handler.ts`](./examples/nextjs-route-handler.ts): a Next.js route that generates on the server and returns the URL.

## Not in v1 yet

- **Balance and usage.** The API's `/usage/*` endpoints don't accept API keys yet. They'll be added once they do; until then, see your balance and usage on the [ImagineArt platform](https://platform.imagine.art/?ref=github-imagine-js).
- Creating and deleting Apps, and managing API keys.

Full API reference: [platform.imagine.art/docs](https://platform.imagine.art/docs?ref=github-imagine-js).

## Same prompt, 4 models

<p align="center"><img src="https://raw.githubusercontent.com/imagine-art/magi-2-api/main/assets/compare.gif" width="800" alt="One paper boat prompt and start frame run on Magi 2, Kling 4, Seedance 2.5 and MiniMax H3"></p>

One start frame and one prompt, 5 seconds on each of four video models, all with sound. Pass `magi-2.0-frames`, `kling-4.0-frames`, `seedance-2.5-frames` or `minimax-h3-frames` as `model` to `imagine.video.generate`, with the start frame's URL as `input.image_url`.

| Model | Repo: example clips, exact prompts, price table, code |
|---|---|
| Magi 2 | [imagine-art/magi-2-api](https://github.com/imagine-art/magi-2-api) |
| Kling 4 | [imagine-art/kling-4-api](https://github.com/imagine-art/kling-4-api) |
| Seedance 2.5 | [imagine-art/seedance-2.5-api](https://github.com/imagine-art/seedance-2.5-api) |
| MiniMax H3 | [imagine-art/minimax-h3-api](https://github.com/imagine-art/minimax-h3-api) |

## Related projects

- [ImagineArt CLI](https://github.com/imagine-art/cli): `npx imagineart` makes images, video and music from your terminal and connects the ImagineArt MCP to your AI apps.
- [ImagineArt Skills](https://github.com/imagine-art/skills): skills that teach Claude Code, Cursor and Codex to plan and make images, video, ads and sound with ImagineArt.
- [ImagineArt MCP](https://www.imagine.art/mcp?ref=github-imagine-js): connect ImagineArt to any AI app.

If this is useful, a star helps us a lot ⭐

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). `npm test` runs the unit tests; `npm run test:live` makes one real generation (5 credits) when `IMAGINE_API_KEY` is set.

## License

[Apache-2.0](./LICENSE)
