import type { Imagine } from "../client.js";
import type { Costs, ListParams, Model, Page, RequestOptions } from "../types.js";

export class Models {
  constructor(private readonly client: Imagine) {}

  /** Models your key can use, with each model's inputs, limits and allowed values. */
  list(params: ListParams = {}, options: RequestOptions = {}): Promise<Page<Model>> {
    return this.client.requestPage<Model>("/models", { ...params }, options);
  }

  /** Each model's base price in credits and the factors that multiply it, grouped by endpoint. */
  cost(options: RequestOptions = {}): Promise<Costs> {
    return this.client.request<Costs>("GET", "/cost", options);
  }
}
