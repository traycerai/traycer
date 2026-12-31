import type { GuiHarnessId } from "@traycer/protocol/host/index";

/**
 * The guard that keeps an ASYNC submit from clearing a draft it did not send.
 *
 * The draft stays editable during IndexedDB reads and host uploads for
 * hash-only images. Clearing it blindly can erase unsent edits or annotations.
 *
 * The rule is therefore: NEVER CLEAR A DOCUMENT YOU DID NOT SEND. Capture a
 * generation at submit entry, and before any dispatch-and-clear ask whether the
 * draft is still the one that was captured.
 *
 * Share this check across upload and inline sends on both surfaces so new
 * async paths follow the same rule.
 *
 * WHAT COUNTS AS THE GENERATION is the caller's to name, because the surfaces
 * disagree about what a draft is: the chat composer's `revision` bumps on both
 * document edits and browser-annotation add/remove (the sidecar is work too,
 * and the clear wipes it), while the new-conversation modal has no sidecar and
 * its `revision` is content alone. Both deliberately ignore selection — moving
 * the caret is not work worth cancelling a send over.
 */
export interface ComposerSubmitGeneration {
  /**
   * Whether the draft captured at submit entry is still the one on screen.
   * `false` means the user changed it during the await, so the captured
   * document is stale and clearing would destroy the newer work.
   */
  readonly stillCurrent: () => boolean;
}

export function captureComposerSubmitGeneration(
  readRevision: () => number,
): ComposerSubmitGeneration {
  const capturedAtSubmit = readRevision();
  return { stillCurrent: () => readRevision() === capturedAtSubmit };
}
export interface ComposerSubmitAccount {
  readonly hostId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly profileId: string | null;
}

export function submitAccountChangedOnHost(
  submitted: ComposerSubmitAccount,
  current: ComposerSubmitAccount,
): boolean {
  return (
    submitted.hostId === current.hostId &&
    (submitted.harnessId !== current.harnessId ||
      submitted.profileId !== current.profileId)
  );
}
