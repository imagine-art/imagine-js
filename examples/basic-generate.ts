// Generate an image and print its URL.
// Run: IMAGINE_API_KEY=... npx tsx examples/basic-generate.ts
import { Imagine } from "@imagineartofficial/sdk";

const imagine = new Imagine({ appName: "basic-generate-example" });

const generation = await imagine.image.generate({
  model: "z-image-turbo",
  input: { prompt: "A red convertible above Cinque Terre at golden hour", aspect_ratio: "16:9" },
});

console.log(generation.images?.[0]?.url);
