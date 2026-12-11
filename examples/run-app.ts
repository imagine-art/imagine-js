// Upload a photo, run an App on it, and print the output URLs.
// Run: IMAGINE_API_KEY=... npx tsx examples/run-app.ts <app-id> <path/to/photo.png>
import { Imagine } from "@imagineartofficial/sdk";

const [appId, photo] = process.argv.slice(2);
if (!appId || !photo) throw new Error("Usage: run-app.ts <app-id> <path/to/photo.png>");

const imagine = new Imagine({ appName: "run-app-example" });

// See which inputs the App takes; pass each value by its handle (or by its id if two share a handle).
const app = await imagine.apps.get(appId);
console.log(`${app.name} takes:`, app.inputs.map((input) => `${input.handle} (${input.node_type})`).join(", "));

const file = await imagine.files.upload(photo);
// One run per execution; the default is a single execution.
const [run] = await imagine.apps.run(appId, { imageUrl: file.url });

console.log(run?.urls);
