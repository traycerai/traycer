export type GraphFeedState =
  | "loading"
  | "ready"
  | "failed-before-page"
  | "failed-after-page"
  | "withdrawn";

/**
 * Apply the same rule to the person's feed and each team feed. A failed
 * opening can be left out of a picture without proving a message is absent.
 */
export const graphFeedRules = {
  loading: { waits: true, mayOwnMissingPlace: true, retry: false },
  ready: { waits: false, mayOwnMissingPlace: false, retry: false },
  "failed-before-page": { waits: false, mayOwnMissingPlace: true, retry: true },
  "failed-after-page": { waits: true, mayOwnMissingPlace: true, retry: true },
  withdrawn: { waits: false, mayOwnMissingPlace: false, retry: false },
} as const satisfies Record<
  GraphFeedState,
  {
    readonly waits: boolean;
    readonly mayOwnMissingPlace: boolean;
    readonly retry: boolean;
  }
>;

export function failedGraphFeed(supplied: boolean): GraphFeedState {
  return supplied ? "failed-after-page" : "failed-before-page";
}
