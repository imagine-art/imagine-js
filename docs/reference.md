# ImagineArt JavaScript SDK reference

Every option and method of [`@imagineartofficial/sdk`](https://www.npmjs.com/package/@imagineartofficial/sdk), the JavaScript and TypeScript SDK for the ImagineArt API. New here? Start with the [quickstart](../README.md#quickstart).

[Client options](#client-options) · [Images and videos](#images-and-videos) · [Generations](#generations) · [Files](#files) · [Apps](#apps) · [Models and prices](#models-and-prices) · [Errors](#errors) · [Retries, timeouts and cancelling](#retries-timeouts-and-cancelling) · [Not in v1 yet](#not-in-v1-yet)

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
| `IMAGINE_BASE_URL` | Another API to call, such as the dev server `https://dev-api.imagine.art/v1`. Unset means production, `https://api.imagine.art/v1`. The `baseURL` option wins over it. Either way it must use `https://`, because every request sends your API key to that origin; `http://` is allowed only for `localhost` during development |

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
| `validate` | `false` | Check the job before submission with `true` or a saved model definition |
| `pollIntervalMs` | 3000 for images, 5000 for video | Time between status checks |
| `timeoutMs` | 600 000 (10 min) | Give up polling with `PollTimeoutError` |
| `signal` | | An `AbortSignal` that stops the request and the polling |

```ts
const pending = await imagine.image.generate({ model: "z-image-turbo", input: { prompt: "a fox" } }, { wait: false });
pending.status; // "pending"
```

### Validate inputs before generating

Use `image.validate(job)` or `video.validate(job)` to check a form without starting a generation.
The SDK reads the model catalog up to the first matching model. It checks the endpoint, required fields,
input names, known value types, allowed choices and numeric and length limits. It counts Unicode code
points in strings and items in arrays. The service still makes the final decision.

```ts
const job = { model: "z-image-turbo", input: { prompt: "A red paper boat" } };
const result = await imagine.image.validate(job);
if (!result.valid) {
  for (const issue of result.issues) console.log(issue.field, issue.code, issue.message);
}
```

Pass `{ model }` as the second argument to use a definition from `models.list()` or `models.listAll()` without a
catalog request. For a check without a client or API key, import `validateModelInput` and call
`validateModelInput(model, job.input)`. This checks the input fields only. A missing model or an
incorrect endpoint gives a result with `valid: false` and `field: null`. Network errors and cancellation
still reject the promise.

To check and submit in one call, use `imagine.image.generate(job, { validate: true })` or pass a saved
definition with `{ validate: model }`. This checks the same JSON the SDK will send. An invalid job throws
`InputValidationError` with an `issues` array before any generation request. Validation is off by default.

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
| `InputValidationError` | An opt-in generation check failed before submission. See `issues` for the field errors. |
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
- Each HTTP request times out after `timeoutMs` (default 60 s). Polling has its own `timeoutMs` (default 10 minutes), which also covers status checks that stall or are being retried.
- Pass an `AbortSignal` as `signal` to any method to cancel it, including while it polls.

## Not in v1 yet

- **Balance and usage.** The API's `/usage/*` endpoints don't accept API keys yet. They'll be added once they do; until then, see your balance and usage on the [ImagineArt platform](https://platform.imagine.art/?ref=github-imagine-js).
- Creating and deleting Apps, and managing API keys.

Full API reference: [platform.imagine.art/docs](https://platform.imagine.art/docs?ref=github-imagine-js).
