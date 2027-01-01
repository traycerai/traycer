import {
  guardHostDispatch,
  hostDispatchIsCurrent,
  noteHostHandoff,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";

/** Limit new dispatches after a write first reached the transport handoff. */
export function limitHostWriteReplay(
  dispatchSignal: AbortSignal,
  timeoutMs: number,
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
    expiresAt ??= Date.now() + timeoutMs;
    noteHostHandoff(dispatchSignal);
  });
}
