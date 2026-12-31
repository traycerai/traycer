import type {
  SelectionAuthorityClient,
  SelectionSubscription,
} from "../host-selection/selection-authority-contract";

const NO_SUBSCRIPTION: SelectionSubscription = {
  dispose: () => undefined,
};

/**
 * For tests unrelated to selection. With no issued generation, `attach`
 * returns `superseded` so accidental dependencies fail visibly.
 * Production requires one authority per app, in desktop main or in the
 * window for `MockRunnerHost`.
 */
export function createInertSelectionAuthorityClient(): SelectionAuthorityClient {
  return {
    attach: () => Promise.resolve({ ok: false, kind: "superseded" }),
    reportEvidence: () => Promise.resolve(),
    onSelectionChanged: () => NO_SUBSCRIPTION,
    onLeasesChanged: () => NO_SUBSCRIPTION,
    onReattachRequired: () => NO_SUBSCRIPTION,
  };
}
