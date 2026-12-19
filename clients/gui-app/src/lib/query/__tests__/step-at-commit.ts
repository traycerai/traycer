import type { Query } from "@tanstack/react-query";

/**
 * Runs `step` once the entry's fetch has fulfilled and before its answer is
 * committed to the cache: the window in which the fetch can no longer be
 * cancelled and the answer is not yet the entry's data.
 */
export function stepAtCommit(query: Query | undefined, step: () => void): void {
  if (query === undefined) {
    throw new Error("No query entry to step in");
  }
  const commit = query.setData.bind(query);
  query.setData = (data, options) => {
    query.setData = commit;
    step();
    return commit(data, options);
  };
}
