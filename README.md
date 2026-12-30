<div align="center">

# ImagineArt JavaScript SDK<br><sub>AI image and video generation API for Node.js and TypeScript</sub>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/imagine-art/imagine-js/main/assets/hero-still.webp">
  <img src="./assets/hero.webp" width="100%" alt="AI videos from Kling 4.5, Kling 4, Magi 2, Seedance 2.0 and MiniMax H3: a hoverboard rider chased by a giant robot, a phoenix of fire, huskies leaping a crevasse, a truck flying off a dune and horses galloping on a black beach">
</picture>

<sub>Five video models, one method: <code>imagine.video.generate()</code></sub>

</div>

<p align="center"><b>Generate AI images and videos in your app with one API key.</b><br>Kling, Seedance, Nano Banana, GPT Image, Seedream, MiniMax, Magi and ImagineArt models.</p>

```bash
npm i @imagineartofficial/sdk
```

<p align="center">
  <a href="https://www.npmjs.com/package/@imagineartofficial/sdk"><img src="https://img.shields.io/npm/v/@imagineartofficial/sdk?style=flat-square" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#text-to-image-api">Text to image</a> ·
  <a href="#image-to-video-api">Image to video</a> ·
  <a href="#image-editing-api">Image editing</a> ·
  <a href="#ai-video-and-image-models">Models</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="./docs/reference.md">Reference</a>
</p>

The official SDK for the [ImagineArt API](https://www.imagine.art/api?ref=github-imagine-js). Typed results, polling and retries are built in, with no dependencies. It runs on Node.js 22 or newer, Deno, Bun, Cloudflare Workers and Vercel.

## Quickstart

Create a key under **API keys** on the [ImagineArt platform](https://platform.imagine.art/?ref=github-imagine-js) and set it as `IMAGINE_API_KEY` on your server.

```ts
import { Imagine } from "@imagineartofficial/sdk";

const imagine = new Imagine();

const image = await imagine.image.generate({
  model: "z-image-turbo",
  input: {
    prompt: "A red convertible above Cinque Terre at golden hour",
    aspect_ratio: "16:9",
  },
});

console.log(image.images?.[0]?.url);
```

`generate` submits the job, polls until it finishes and returns the result.

## Text to image API

Change `model` to switch. Each of these takes a `prompt` and an `aspect_ratio`:

<table>
  <tr>
    <td width="50%" align="center"><img src="./assets/models/imagineart-2.0.webp" width="100%" alt="ImagineArt 2.0 image: a woman in a sequin dress gallops a black horse through giant daisies"><br><code>imagineart-2.0</code></td>
    <td width="50%" align="center"><img src="./assets/models/nano-banana-2.1.webp" width="100%" alt="Nano Banana 2.1 image: a swimmer dives off a pink wall toward a floating disc of turquoise water"><br><code>nano-banana-2.1</code></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="./assets/models/seedream-5.5.webp" width="100%" alt="Seedream 5.5 image: a woman in green silk sits on a giant orange handbag in a field of flowers"><br><code>seedream-5.5</code></td>
    <td width="50%" align="center"><img src="./assets/models/gpt-image-2.0.webp" width="100%" alt="GPT Image 2 image: a woman in a ruffled blue gown rides a giant origami crane by the sea"><br><code>gpt-image-2.0</code></td>
  </tr>
</table>

## Image to video API

Models whose id ends in `-frames` animate a still. For text to video, drop `-frames` and send only a `prompt`.

```ts
const video = await imagine.video.generate({
  model: "kling-3.0-pro-frames",
  input: {
    image_url: "https://example.com/tiger.jpg",
    prompt: "They walk toward the camera",
  },
});
```

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/imagine-art/imagine-js/main/assets/image-to-video-still.webp">
  <img src="./assets/image-to-video.webp" width="100%" alt="Image to video with Kling 3.0 Pro: a still of a woman and a white tiger in a neon laundromat starts to move, and they walk toward the camera">
</picture>

## Image editing API

```ts
const photo = await imagine.files.upload("./photo.jpg");

const edited = await imagine.image.generate({
  model: "imagineart-2.0-edit",
  input: {
    prompt: "Make it a summer day by the sea and swap the tree for a surfboard",
    image_urls: [photo.url],
  },
});
```

<img src="./assets/image-editing.webp" width="100%" alt="AI image editing with ImagineArt 2.0: a man leaning on a mint green car on a snowy night, moved to a sunny coast road with a surfboard on the roof instead of the tree">

## AI video and image models

<table>
  <tr><td colspan="2"><img src="./assets/ai-models.webp" width="100%" alt="Ten AI images from ten models: Z-Image Turbo, Nano Banana 2, GPT Image 2.6 Flare, ImagineArt 1.5, Nano Banana 3, GPT Image 2.5 Sunburst, GPT Image 2.5 Flare, ImagineArt 1.5 Pro, Seedream 5.0 Flash and Nano Banana Pro"></td></tr>
  <tr><th width="50%">Video</th><th width="50%">Image</th></tr>
  <tr>
    <td align="center"><a href="https://www.imagine.art/models/kling-4-5?ref=github-imagine-js">Kling 4.5</a><br><code>kling-4.5</code></td>
    <td align="center"><a href="https://www.imagine.art/apps/imagineart-2-0?ref=github-imagine-js">ImagineArt 2.0</a><br><code>imagineart-2.0</code></td>
  </tr>
  <tr>
    <td align="center"><a href="https://github.com/imagine-art/kling-4-api">Kling 4</a><br><code>kling-4.0</code></td>
    <td align="center"><a href="https://www.imagine.art/models/nano-banana-3?ref=github-imagine-js">Nano Banana 3</a><br><code>nano-banana-3</code></td>
  </tr>
  <tr>
    <td align="center"><a href="https://www.imagine.art/models/seedance-2-6?ref=github-imagine-js">Seedance 2.6</a><br><code>seedance-2.6</code></td>
    <td align="center"><a href="https://www.imagine.art/models/gemini/nano-banana-2-1?ref=github-imagine-js">Nano Banana 2.1</a><br><code>nano-banana-2.1</code></td>
  </tr>
  <tr>
    <td align="center"><a href="https://github.com/imagine-art/seedance-2.5-api">Seedance 2.5</a><br><code>seedance-2.5</code></td>
    <td align="center"><a href="https://www.imagine.art/models/openai/gpt-image-2-6?ref=github-imagine-js">GPT Image 2.6 Flare</a><br><code>gpt-image-2.6-flare</code></td>
  </tr>
  <tr>
    <td align="center"><a href="https://github.com/imagine-art/magi-2-api">Magi 2</a><br><code>magi-2.0</code></td>
    <td align="center"><a href="https://www.imagine.art/models/openai/gpt-image-2?ref=github-imagine-js">GPT Image 2</a><br><code>gpt-image-2.0</code></td>
  </tr>
  <tr>
    <td align="center"><a href="https://github.com/imagine-art/minimax-h3-api">MiniMax H3</a><br><code>minimax-h3</code></td>
    <td align="center"><a href="https://www.imagine.art/models/bytedance/seedream-5-5?ref=github-imagine-js">Seedream 5.5</a><br><code>seedream-5.5</code></td>
  </tr>
</table>

`imagine.models.listAll()` returns every model with its inputs, and `imagine.models.cost()` returns the prices.

## FAQ

<details>
<summary><b>Can I use the Kling, Seedance, Nano Banana and GPT Image APIs from JavaScript?</b></summary>

Yes, with one ImagineArt API key. Pass the model's id to `imagine.video.generate()` or `imagine.image.generate()`. See the [AI video generation API](https://www.imagine.art/api/video?ref=github-imagine-js) and the [AI image generation API](https://www.imagine.art/api/image?ref=github-imagine-js).

</details>

<details>
<summary><b>How much does the AI image and video API cost?</b></summary>

You pay per generation, in credits. One credit is $0.003, so a `z-image-turbo` image at 5 credits costs $0.015. See the [API pricing](https://www.imagine.art/api/pricing?ref=github-imagine-js).

</details>

<details>
<summary><b>Can I call it from the browser?</b></summary>

No. Keep your key on the server and never ship it in browser or mobile code. The [Next.js example](./examples/nextjs-route-handler.ts) generates on the server and returns the URL.

</details>

<details>
<summary><b>How long do the output URLs work?</b></summary>

166 hours. Save what you want to keep:

```ts
const [file] = await imagine.generations.download(video, "./videos");
console.log(file?.path);
```

</details>

## Docs and examples

- [SDK reference](./docs/reference.md): options, files, Apps, paging, errors and retries. HTTP API: [platform.imagine.art/docs](https://platform.imagine.art/docs?ref=github-imagine-js).
- Examples: [generate an image](./examples/basic-generate.ts), [run an App](./examples/run-app.ts), [Next.js route](./examples/nextjs-route-handler.ts).
- More from ImagineArt: [CLI](https://github.com/imagine-art/cli), [Skills](https://github.com/imagine-art/skills) for Claude Code, Cursor and Codex, and the [MCP server](https://www.imagine.art/mcp?ref=github-imagine-js) for any AI app.

<p align="center">If this is useful, a star helps us a lot ⭐</p>

<p align="center"><a href="./CONTRIBUTING.md">Contributing</a> · <a href="./LICENSE">Apache-2.0</a></p>
