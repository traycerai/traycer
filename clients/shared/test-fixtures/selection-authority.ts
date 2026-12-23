import type {
  SelectionAuthorityClient,
  SelectionSubscription,
} from "../host-selection/selection-authority-contract";

const NO_SUBSCRIPTION: SelectionSubscription = {
  dispose: () => undefined,
};

/**
 * A {@link SelectionAuthorityClient} that never attaches - for test doubles
 * and shell fixtures whose subject has nothing to do with host selection.
 *
 * `attach` answers `superseded` (this client holds no issued generation and
 * never will), so a fixture that accidentally depends on the authority fails
 * visibly instead of observing an empty selection that looks like a real one.
 *
 * Production shells never use this: desktop binds the main-process engine and
 * a shell with no main process mounts the engine in-window
 * (`MockRunnerHost`), because "which host is effective" must have exactly one
 * answer per app.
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
