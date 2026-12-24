import type { Imagine } from "../client.js";
import { paginate } from "../paginate.js";
import type { Costs, ListParams, Model, Page, RequestOptions } from "../types.js";

export class Models {
  constructor(private readonly client: Imagine) {}

  /** Models your key can use, with each model's inputs, limits and allowed values. */
  list(params: ListParams = {}, options: RequestOptions = {}): Promise<Page<Model>> {
    return this.client.requestPage<Model>("/models", { ...params }, options);
  }

  /** Every model your key can use: loop with `for await`, and pages are fetched as you reach them. */
  listAll(params: ListParams = {}, options: RequestOptions = {}): AsyncGenerator<Model, void, undefined> {
    return paginate((p: ListParams, o) => this.list(p, o), params, options);
  }

  /** Each model's base price in credits and the factors that multiply it, grouped by endpoint. */
  cost(options: RequestOptions = {}): Promise<Costs> {
    return this.client.request<Costs>("GET", "/cost", options);
  }
}
