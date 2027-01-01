import { log } from "../app/logger";

// First-pass `before-quit` sequencing for a quit driven by `quitAndInstall`
// (the user chose "Restart" to install a downloaded update). Extracted from
// the inline handler so the ordering contract is unit-testable:
//
//   host mutation drain -> renderer projection drain -> shell flush + quit
//
// Every step is fail-open: nothing here may block the install. The renderer
// drain exists because the update path skips the regular quit interception
// (prompting would swallow the install), and without it the state store is
// flushed with only the last ambient debounced writes - tabs/drafts touched
// while the drain waited (up to its bound) would be lost on the post-install
// relaunch.

// Quit may wait up to ten seconds for an in-flight host mutation.
// Never wait for a download.
export const QUIT_HOST_MUTATION_DRAIN_TIMEOUT_MS = 10_000;

export interface UpdateInstallQuitDeps {
  // Bounded wait for whatever `HostController` mutation is CURRENTLY in
  // flight to settle (`HostController.awaitMutationLaneIdle`) - never
  // starts a new one. `HostController` itself never rejects, but a throw is
  // still contained here so it can never block the install.
  readonly drainHostMutation: () => Promise<boolean>;
  // True while the downloaded update is still pending install. Flips false
  // when `quitAndInstall` failed while the drain ran - in that case the
  // failure was surfaced to the user and the app must stay open.
  readonly isInstallPending: () => boolean;
  // Bounded renderer projection drain: the fresh-unsynced-snapshot request,
  // which the renderer answers only after flushing its per-window projection
  // (tabs/canvas/drafts) into the desktop state store. Bounded per-window
  // with a cached-snapshot fallback, so a dead renderer resolves quickly.
  readonly drainRendererProjection: () => Promise<unknown>;
  // Flush shell state (desktop state store + window geometry) and let the
  // quit proceed.
  readonly authorizeQuitAfterFlush: () => void;
  // Abort the quit and stay open (install failed under us).
  readonly stayOpen: () => void;
}

export async function runUpdateInstallQuitSequence(
  deps: UpdateInstallQuitDeps,
): Promise<void> {
  try {
    const drained = await deps.drainHostMutation();
    log.info("[host-controller] quit-time mutation drain complete", {
      drained,
    });
  } catch (err) {
    log.warn("[host-controller] quit-time mutation drain threw", err);
  }

  // Installation can fail during the host drain. Stay open so the user
  // can read the error and retry.
  if (!deps.isInstallPending()) {
    log.info(
      "[desktop] before-quit - install failed during reconcile, staying open",
    );
    deps.stayOpen();
    return;
  }

  try {
    await deps.drainRendererProjection();
  } catch (err) {
    log.warn(
      "[desktop] update-install renderer drain failed - quitting anyway",
      err,
    );
  }

  // `quitAndInstall` can still fail asynchronously while the drain was in
  // flight - re-check before authorizing the quit.
  if (!deps.isInstallPending()) {
    log.info(
      "[desktop] before-quit - install failed during renderer drain, staying open",
    );
    deps.stayOpen();
    return;
  }
  deps.authorizeQuitAfterFlush();
}
