import type { ListParams, Page, RequestOptions } from "./types.js";

/**
 * Yields every item of a list endpoint. The next page is requested only once the loop has used up the
 * current one, with the same params and the cursor the API returned.
 */
export async function* paginate<T, P extends ListParams>(
  list: (params: P, options: RequestOptions) => Promise<Page<T>>,
  params: P,
  options: RequestOptions,
): AsyncGenerator<T, void, undefined> {
  // Capture filters when iteration starts: callers may reuse or edit their params while we yield.
  const initial = { ...params };
  let next = initial;
  for (;;) {
    const { data, pagination } = await list(next, options);
    for (const item of data) {
      options.signal?.throwIfAborted();
      yield item;
    }
    if (!pagination?.has_more || !pagination.next_cursor) return;
    next = { ...initial, cursor: pagination.next_cursor };
  }
}
