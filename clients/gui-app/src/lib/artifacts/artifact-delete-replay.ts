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
  let firstHandoff: { wallMs: number; monotonicMs: number } | null = null;
  guardHostDispatch(signal, () => {
    if (!hostDispatchIsCurrent(dispatchSignal)) return false;
    if (firstHandoff === null) return true;

    const wallElapsed = Date.now() - firstHandoff.wallMs;
    const monotonicElapsed = performance.now() - firstHandoff.monotonicMs;
    return (
      wallElapsed >= 0 &&
      wallElapsed < ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS &&
      monotonicElapsed < ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS &&
      (canReplay?.() ?? true)
    );
  });
  return onHostHandoff(signal, () => {
    // Wall time counts sleep. Monotonic time prevents a clock correction
    // from giving back time the attempt has already spent.
    firstHandoff ??= { wallMs: Date.now(), monotonicMs: performance.now() };
    noteHostHandoff(dispatchSignal);
  });
}
