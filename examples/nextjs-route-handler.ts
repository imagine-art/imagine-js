// A Next.js App Router route handler: save as app/api/generate/route.ts.
// The API key stays on the server; the browser only ever sees the image URL.
//
//   const res = await fetch("/api/generate", { method: "POST", body: JSON.stringify({ prompt }) });
//   const { url } = await res.json();
import { GenerationFailedError, Imagine, ImagineError } from "@imagineartofficial/sdk";

const imagine = new Imagine({ appName: "my-next-app" }); // reads IMAGINE_API_KEY

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const prompt = body !== null && typeof body === "object" && "prompt" in body ? body.prompt : undefined;
  if (typeof prompt !== "string" || prompt.trim() === "") {
    return Response.json({ error: "prompt is required" }, { status: 400 });
  }

  try {
    const generation = await imagine.image.generate(
      { model: "imagineart-2.0", input: { prompt, aspect_ratio: "1:1" } },
      { signal: request.signal }, // stop polling if the visitor leaves
    );
    return Response.json({ url: generation.images?.[0]?.url });
  } catch (error) {
    if (error instanceof GenerationFailedError) {
      return Response.json({ error: "The image could not be generated. Try another prompt." }, { status: 422 });
    }
    if (error instanceof ImagineError && error.status !== undefined && error.status < 500) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
