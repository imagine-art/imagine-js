import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagineError, InternalServerError } from "../src/index.js";
import { client, fail, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const page = (ids: string[], next_cursor: string | null) =>
  ok(ids.map((id) => ({ id })), { pagination: { limit: 2, has_more: next_cursor !== null, next_cursor } });

async function collect(items: AsyncIterable<{ id: string }>): Promise<string[]> {
  const ids: string[] = [];
  for await (const item of items) ids.push(item.id);
  return ids;
}

describe("listAll", () => {
  it("yields every item in order, sending the filters and the new cursor with each page", async () => {
    const { calls } = mockFetch(page(["a", "b"], "c1"), page(["c", "d"], "c2"), page(["e"], null));
    const params = { model: "m", status: "completed", limit: 2 } as const;
    expect(await collect(client().generations.listAll(params))).toEqual(["a", "b", "c", "d", "e"]);
    const filters = { model: "m", status: "completed", limit: "2" };
    expect(calls.map((call) => Object.fromEntries(call.url.searchParams))).toEqual([
      filters,
      { ...filters, cursor: "c1" },
      { ...filters, cursor: "c2" },
    ]);
    expect(params).toEqual({ model: "m", status: "completed", limit: 2 });
  });

  it.each([
    ["generations", "/v1/generations", () => client().generations.listAll()],
    ["files", "/v1/assets/files", () => client().files.listAll()],
    ["apps", "/v1/flow/app/", () => client().apps.listAll()],
    ["models", "/v1/models", () => client().models.listAll()],
  ])("works for %s", async (_name, path, listAll) => {
    const { calls } = mockFetch(page(["a"], "c1"), page(["b"], null));
    expect(await collect(listAll())).toEqual(["a", "b"]);
    expect(calls.map((call) => call.url.pathname)).toEqual([path, path]);
    expect(calls[1]!.url.search).toBe("?cursor=c1");
  });

  it("keeps the scope when listing your own Apps", async () => {
    const { calls } = mockFetch(page(["a"], "c1"), page(["b"], null));
    await collect(client().apps.listAll({ scope: "mine" }));
    expect(calls.map((call) => call.url.search)).toEqual(["?scope=mine", "?scope=mine&cursor=c1"]);
  });

  it("starts from a given cursor", async () => {
    const { calls } = mockFetch(page(["c"], "c2"), page(["d"], null));
    expect(await collect(client().models.listAll({ cursor: "c1" }))).toEqual(["c", "d"]);
    expect(calls.map((call) => call.url.search)).toEqual(["?cursor=c1", "?cursor=c2"]);
  });

  it("requests a page only when the loop reaches it, and none after a break", async () => {
    const { calls } = mockFetch(page(["a", "b"], "c1"), page(["c"], "c2"));
    const items = client().models.listAll();
    expect(calls).toHaveLength(0);
    const seen: [string, number][] = [];
    for await (const item of items) {
      seen.push([item.id, calls.length]);
      if (item.id === "c") break;
    }
    expect(seen).toEqual([["a", 1], ["b", 1], ["c", 2]]);
    expect(calls).toHaveLength(2);
  });

  it("goes on past an empty page that has more after it", async () => {
    mockFetch(page([], "c1"), page(["a"], null));
    expect(await collect(client().models.listAll())).toEqual(["a"]);
  });

  it("yields nothing for an empty list, and stops when the response has no pagination", async () => {
    mockFetch(page([], null));
    expect(await collect(client().models.listAll())).toEqual([]);
    const { calls } = mockFetch(ok([{ id: "a" }]));
    expect(await collect(client().models.listAll())).toEqual(["a"]);
    expect(calls).toHaveLength(1);
  });

  it("stops instead of looping forever when the API repeats a cursor", async () => {
    const { calls } = mockFetch(page(["a"], "c1"), page(["b"], "c1"));
    const seen: string[] = [];
    const loop = async () => {
      for await (const item of client().models.listAll()) seen.push(item.id);
    };
    const error = await loop().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImagineError);
    expect((error as Error).message).toMatch(/repeated cursor/);
    expect(seen).toEqual(["a", "b"]);
    expect(calls).toHaveLength(2);
  });

  it("stops when cursors cycle back to an earlier page", async () => {
    const { calls } = mockFetch(page(["a"], "c1"), page(["b"], "c2"), page(["c"], "c1"));
    await expect(collect(client().models.listAll())).rejects.toThrow(/repeated cursor/);
    expect(calls).toHaveLength(3);
  });

  it("throws the error of a page that fails, after the items before it", async () => {
    mockFetch(page(["a"], "c1"), fail(500, 1500, "boom"));
    const seen: string[] = [];
    const loop = async () => {
      for await (const item of client().models.listAll()) seen.push(item.id);
    };
    await expect(loop()).rejects.toBeInstanceOf(InternalServerError);
    expect(seen).toEqual(["a"]);
  });

  it("stops with the caller's reason when they abort, even in the middle of a page", async () => {
    const { calls } = mockFetch(page(["a", "b"], "c1"));
    const controller = new AbortController();
    const seen: string[] = [];
    const loop = async () => {
      for await (const item of client().models.listAll({}, { signal: controller.signal })) {
        seen.push(item.id);
        controller.abort(new Error("stop"));
      }
    };
    await expect(loop()).rejects.toThrow("stop");
    expect(seen).toEqual(["a"]);
    expect(calls).toHaveLength(1);
  });
});
