import {
  guardHostDispatch,
  hostDispatchIsCurrent,
  noteHostHandoff,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";

/** Shared by the queued Delete outcome and the computer Delete replay check. */
export const ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS = 30_000;

/** Limit new Delete dispatches once the transport first takes the request. */
export function limitArtifactDeleteReplay(
  dispatchSignal: AbortSignal,
  canReplay: (() => boolean) | undefined,
): AbortSignal {
  const signal = AbortSignal.any([dispatchSignal]);
  let expiresAt: number | null = null;
  guardHostDispatch(
    signal,
    () =>
      hostDispatchIsCurrent(dispatchSignal) &&
      (expiresAt === null ||
        (Date.now() < expiresAt && (canReplay?.() ?? true))),
  );
  return onHostHandoff(signal, () => {
    // Use wall time so a suspended app cannot pause the replay window.
    expiresAt ??= Date.now() + ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS;
    noteHostHandoff(dispatchSignal);
  });
}
