/**
 * Accept only increasing revisions on the main thread. Replaying a whole
 * slice silently rolls the UI back to a consistent but stale state. Even a
 * test fixture overriding one field can be overwritten by the next publish.
 * After the revision check, the composition root reassembles large list
 * changes in `accept` and throws if the start is missing. It owns narrowing
 * so the boundary stays in sync with the store's slice type.
 */

export interface RuntimeProjectionHandlers<TProjection> {
  /**
   * Both ends ship together, so a cheap envelope check suffices. Return
   * `null` for foreign payloads.
   */
  accept(value: unknown): TProjection | null;
  /** Called once per accepted, in-order publication. */
  apply(value: TProjection, revision: number): void;
  /** Distinguish shape skew from stale or duplicate delivery in logs. */
  reject(reason: "unrecognised" | "stale", revision: number): void;
}

/**
 * The spawner owns one watermark per worker. Keep `onEvent` off the returned
 * port so a competing reducer cannot discard valid deliveries as stale.
 */
export interface RuntimeProjectionOrdering {
  deliver(revision: number, value: unknown): void;
}

export function createRuntimeProjectionOrdering<TProjection>(
  handlers: RuntimeProjectionHandlers<TProjection>,
): RuntimeProjectionOrdering {
  // Starts below every real revision: the sink's first delivery is 1.
  let appliedRevision = 0;
  return {
    deliver(revision, value): void {
      if (revision <= appliedRevision) {
        handlers.reject("stale", revision);
        return;
      }
      const accepted = handlers.accept(value);
      if (accepted === null) {
        handlers.reject("unrecognised", revision);
        return;
      }
      // Advance only for accepted slices so a rejected frame cannot block
      // a valid publication at the same revision.
      appliedRevision = revision;
      handlers.apply(accepted, revision);
    },
  };
}
