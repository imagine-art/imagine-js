// Live smoke test against the real API. Spends 5 credits ($0.015) for one z-image-turbo image.
// Runs only with `npm run test:live` and an IMAGINE_API_KEY in the environment or in .env.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Imagine } from "../../src/index.js";

if (!process.env["IMAGINE_API_KEY"] && existsSync(".env")) process.loadEnvFile(".env");
const hasKey = Boolean(process.env["IMAGINE_API_KEY"]);

describe.skipIf(!hasKey)("live API", () => {
  it("generates one image and reads it back", { timeout: 11 * 60_000 }, async () => {
    const imagine = new Imagine({ appName: "imagine-js-smoke-test" });

    const generation = await imagine.image.generate({
      model: "z-image-turbo",
      input: { prompt: "A small red paper boat on a calm blue lake, minimal", aspect_ratio: "1:1" },
    });
    // Log the shape without the signed query string of the output URL.
    console.log("generation:", JSON.stringify({ ...generation, images: generation.images?.map((i) => ({ ...i, url: i.url.split("?")[0] })) }));
    expect(generation.status).toBe("completed");
    expect(generation.images?.[0]?.url).toMatch(/^https:\/\//);

    const again = await imagine.generations.get(generation.id);
    expect(again).toMatchObject({ id: generation.id, status: "completed" });
    expect(again.images?.[0]?.url).toMatch(/^https:\/\//);
  });
});
