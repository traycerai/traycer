/** Tells who waits for a document when a server has served it. */
export interface DocumentArrivals {
  /** The document was served: everything waiting for it runs, once. */
  readonly served: (artifactId: string) => void;
  /**
   * From now on, `run` can be left waiting for the document's next arrival.
   * The answer is null when it was served since, and otherwise ends the wait.
   */
  readonly watch: (
    artifactId: string,
  ) => (run: () => void) => (() => void) | null;
}

export function createDocumentArrivals(): DocumentArrivals {
  const counts = new Map<string, number>();
  const waiting = new Map<string, Set<() => void>>();
  return {
    served: (artifactId) => {
      const due = waiting.get(artifactId);
      waiting.delete(artifactId);
      for (const run of due ?? []) run();
      // Counted last: for what `run` watches, this document has come.
      counts.set(artifactId, (counts.get(artifactId) ?? 0) + 1);
    },
    watch: (artifactId) => {
      const before = counts.get(artifactId);
      return (run) => {
        if (counts.get(artifactId) !== before) return null;
        const runs = waiting.get(artifactId) ?? new Set();
        waiting.set(artifactId, runs);
        runs.add(run);
        return () => {
          runs.delete(run);
        };
      };
    },
  };
}
