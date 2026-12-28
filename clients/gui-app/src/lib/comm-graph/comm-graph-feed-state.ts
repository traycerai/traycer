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
  loading: {
    waits: true,
    blocks: false,
    draws: false,
    mayOwnMissingPlace: true,
    retry: false,
  },
  ready: {
    waits: false,
    blocks: false,
    draws: true,
    mayOwnMissingPlace: false,
    retry: false,
  },
  "failed-before-page": {
    waits: false,
    blocks: false,
    draws: false,
    mayOwnMissingPlace: true,
    retry: true,
  },
  "failed-after-page": {
    waits: true,
    blocks: true,
    draws: false,
    mayOwnMissingPlace: true,
    retry: true,
  },
  withdrawn: {
    waits: false,
    blocks: false,
    draws: false,
    mayOwnMissingPlace: false,
    retry: false,
  },
} as const satisfies Record<
  GraphFeedState,
  {
    readonly waits: boolean;
    readonly blocks: boolean;
    readonly draws: boolean;
    readonly mayOwnMissingPlace: boolean;
    readonly retry: boolean;
  }
>;

export interface GraphFeedFacts {
  readonly supplied: boolean;
  readonly failed: boolean;
  readonly ready: boolean;
  readonly withdrawn: boolean;
}

export function graphFeedState(facts: GraphFeedFacts): GraphFeedState {
  if (facts.withdrawn) return "withdrawn";
  if (facts.failed)
    return facts.supplied ? "failed-after-page" : "failed-before-page";
  return facts.ready ? "ready" : "loading";
}

export type GraphFeedReplay = "opening" | "caught-up" | "replaying";

/**
 * First pages are drawable while their first tail catches up. Once a tail is
 * lost, any supplied feed must replay before playback can move. A held or
 * continued subscription never loses its place in this cycle.
 */
export function graphReplayAfterLoss(supplied: boolean): GraphFeedReplay {
  return supplied ? "replaying" : "opening";
}
