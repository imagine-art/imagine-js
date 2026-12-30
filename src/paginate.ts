import { ImagineError } from "./errors.js";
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
  let next = params;
  const seenCursors = new Set<string>();
  if (params.cursor) seenCursors.add(params.cursor);
  for (;;) {
    const { data, pagination } = await list(next, options);
    for (const item of data) {
      options.signal?.throwIfAborted();
      yield item;
    }
    if (!pagination?.has_more || !pagination.next_cursor) return;
    if (seenCursors.has(pagination.next_cursor)) {
      throw new ImagineError(
        "Pagination stopped because the API returned a repeated cursor. Continuing would request the same page forever.",
      );
    }
    seenCursors.add(pagination.next_cursor);
    next = { ...params, cursor: pagination.next_cursor };
  }
}
