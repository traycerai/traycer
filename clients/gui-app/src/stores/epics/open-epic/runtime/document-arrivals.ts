/** Tells who waits for a document when one has come that will be installed. */
export interface DocumentArrivals {
  /**
   * A document came and was accepted for install: everything waiting for it
   * runs, once. What starts to wait meanwhile waits for the next one.
   */
  readonly accepted: (artifactId: string) => void;
  /**
   * Leaves `run` waiting for the document's next accepted arrival. The answer
   * ends the wait.
   */
  readonly wait: (artifactId: string, run: () => void) => () => void;
}

/** `reportFault` gets what a waiting `run` threw; the others still run. */
export function createDocumentArrivals(
  reportFault: (artifactId: string, cause: unknown) => void,
): DocumentArrivals {
  const waiting = new Map<string, Set<() => void>>();
  return {
    accepted: (artifactId) => {
      const due = waiting.get(artifactId);
      waiting.delete(artifactId);
      for (const run of due ?? []) {
        try {
          run();
        } catch (cause: unknown) {
          reportFault(artifactId, cause);
        }
      }
    },
    wait: (artifactId, run) => {
      const runs = waiting.get(artifactId) ?? new Set();
      waiting.set(artifactId, runs);
      runs.add(run);
      return () => {
        runs.delete(run);
        if (runs.size === 0 && waiting.get(artifactId) === runs)
          waiting.delete(artifactId);
      };
    },
  };
}
