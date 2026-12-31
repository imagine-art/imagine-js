import { afterEach, describe, expect, it, vi } from "vitest";
import type { ListAppsParams, ListGenerationsParams, ListParams } from "../src/index.js";
import { client, mockFetch, ok } from "./helpers.js";

afterEach(() => vi.unstubAllGlobals());

const page = (id: string, cursor: string | null) => ok([{ id }], {
  pagination: { limit: 2, has_more: cursor !== null, next_cursor: cursor },
});

describe("listAll filter snapshots", () => {
  it("keeps generation filters when the caller edits or removes them between pages", async () => {
    const params: ListGenerationsParams = { model: "model-a", status: "completed", limit: 2, cursor: "start-a" };
    const { calls } = mockFetch(page("a1", "a-next"), page("a2", "a-last"), page("a3", null));
    const items = client().generations.listAll(params);
    expect((await items.next()).value).toMatchObject({ id: "a1" });
    params.model = "model-b";
    params.status = "failed";
    params.limit = 100;
    params.cursor = "start-b";
    expect((await items.next()).value).toMatchObject({ id: "a2" });
    delete params.model;
    delete params.status;
    expect((await items.next()).value).toMatchObject({ id: "a3" });
    expect((await items.next()).done).toBe(true);
    expect(calls.map((call) => Object.fromEntries(call.url.searchParams))).toEqual([
      { model: "model-a", status: "completed", limit: "2", cursor: "start-a" },
      { model: "model-a", status: "completed", limit: "2", cursor: "a-next" },
      { model: "model-a", status: "completed", limit: "2", cursor: "a-last" },
    ]);
    expect(params).toEqual({ limit: 100, cursor: "start-b" });
  });

  it("keeps App scope when the caller reuses the filter object", async () => {
    const params: ListAppsParams = { scope: "mine", limit: 2 };
    const { calls } = mockFetch(page("a", "next"), page("b", null));
    const items = client().apps.listAll(params);
    await items.next();
    delete params.scope;
    params.limit = 50;
    await items.next();
    await items.next();
    expect(calls.map((call) => Object.fromEntries(call.url.searchParams))).toEqual([
      { scope: "mine", limit: "2" }, { scope: "mine", limit: "2", cursor: "next" },
    ]);
  });

  it.each(["files", "models"] as const)("keeps %s page size when the caller edits params", async (resource) => {
    const params: ListParams = { limit: 2 };
    const { calls } = mockFetch(page("a", "next"), page("b", null));
    const items = client()[resource].listAll(params);
    await items.next();
    params.limit = 100;
    await items.next();
    await items.next();
    expect(calls[1]!.url.searchParams.get("limit")).toBe("2");
    expect(calls[1]!.url.searchParams.get("cursor")).toBe("next");
  });

  it("keeps concurrent iterators independent when they start with the same mutable object", async () => {
    const params = { model: "model-a", limit: 2 };
    const { calls } = mockFetch(page("a1", "a-next"), page("b1", "b-next"), page("a2", null), page("b2", null));
    const imagine = client();
    const a = imagine.generations.listAll(params);
    await a.next();
    params.model = "model-b";
    const b = imagine.generations.listAll(params);
    await b.next();
    params.model = "model-c";
    await a.next();
    await b.next();
    await a.next();
    await b.next();
    expect(calls.map((call) => [call.url.searchParams.get("model"), call.url.searchParams.get("cursor")])).toEqual([
      ["model-a", null], ["model-b", null], ["model-a", "a-next"], ["model-b", "b-next"],
    ]);
  });

  it("captures params before waiting for the first page response", async () => {
    const params = { model: "model-a" };
    let respond!: (response: Response) => void;
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { respond = resolve; }))
      .mockResolvedValueOnce(Response.json(page("a2", null).body));
    vi.stubGlobal("fetch", fetch);
    const items = client().generations.listAll(params);
    const first = items.next();
    params.model = "model-b";
    respond(Response.json(page("a1", "next").body));
    await first;
    await items.next();
    await items.next();
    expect(new URL(String(fetch.mock.calls[1]![0])).searchParams.get("model")).toBe("model-a");
  });

  it("stays lazy and uses filters as they are when iteration first starts", async () => {
    const params = { model: "before" };
    const { calls } = mockFetch(page("a", null));
    const items = client().generations.listAll(params);
    params.model = "at-start";
    expect(calls).toHaveLength(0);
    await items.next();
    await items.return();
    expect(calls[0]!.url.searchParams.get("model")).toBe("at-start");
    expect(calls).toHaveLength(1);
  });

  it("accepts frozen params without writing the next cursor into them", async () => {
    const params = Object.freeze({ limit: 2, cursor: "start" });
    const { calls } = mockFetch(page("a", "next"), page("b", null));
    const seen: string[] = [];
    for await (const item of client().models.listAll(params)) seen.push(item.id);
    expect(seen).toEqual(["a", "b"]);
    expect(params).toEqual({ limit: 2, cursor: "start" });
    expect(calls[1]!.url.searchParams.get("cursor")).toBe("next");
  });
});
