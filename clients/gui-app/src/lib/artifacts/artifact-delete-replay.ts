import {
  guardHostDispatch,
  hostDispatchIsCurrent,
  noteHostHandoff,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type { ArtifactDeleteReplyExpiry } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";

/** Shared by the queued Delete outcome and the computer Delete replay check. */
export const ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS = 30_000;

/** Limit new Delete dispatches once the transport first takes the request. */
export function limitArtifactDeleteReplay(
  dispatchSignal: AbortSignal,
  canDispatch: ((hasHandedOff: boolean) => boolean) | undefined,
  onFirstHandoff: ((remainingMs: () => number) => void) | undefined,
): AbortSignal {
  const signal = AbortSignal.any([dispatchSignal]);
  let firstHandoff: { wallMs: number; monotonicMs: number } | null = null;
  const remainingMs = (): number => {
    if (firstHandoff === null)
      return ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS;
    const wallElapsed = Date.now() - firstHandoff.wallMs;
    if (wallElapsed < 0) return 0;
    const monotonicElapsed = performance.now() - firstHandoff.monotonicMs;
    return Math.max(
      0,
      ARTIFACT_DELETE_UNKNOWN_OUTCOME_TIMEOUT_MS -
        Math.max(wallElapsed, monotonicElapsed),
    );
  };
  guardHostDispatch(
    signal,
    () =>
      hostDispatchIsCurrent(dispatchSignal) &&
      (firstHandoff === null || remainingMs() > 0) &&
      (canDispatch?.(firstHandoff !== null) ?? true),
  );
  return onHostHandoff(signal, () => {
    // Wall time counts sleep. Monotonic time prevents a clock correction
    // from giving back time the attempt has already spent.
    if (firstHandoff === null) {
      firstHandoff = { wallMs: Date.now(), monotonicMs: performance.now() };
      onFirstHandoff?.(remainingMs);
    }
    noteHostHandoff(dispatchSignal);
  });
}

/** End a queued computer Delete's wait at the same deadline as its replays. */
export interface QueuedArtifactDeleteReplyDeadline {
  readonly signal: AbortSignal;
  readonly onFirstHandoff: (remainingMs: () => number) => void;
  readonly throwIfExpired: () => void;
  readonly expiry: () => ArtifactDeleteReplyExpiry | undefined;
  readonly dispose: () => void;
}

export function watchQueuedArtifactDeleteReply(
  commandId: string,
  scheduler: RuntimeScheduler,
): QueuedArtifactDeleteReplyDeadline {
  const controller = new AbortController();
  let readRemaining: (() => number) | null = null;
  let timer: RuntimeTimer | null = null;
  const expire = (): void => {
    controller.abort(
      new HostRequestAbortedError({
        message: "The computer did not answer Delete before the deadline.",
        requestId: commandId,
        method: "epic.deleteArtifact",
        mayHaveDispatched: true,
      }),
    );
  };
  return {
    signal: controller.signal,
    onFirstHandoff: (remainingMs: () => number): void => {
      readRemaining = remainingMs;
      timer = scheduler.schedule(Math.ceil(remainingMs()), expire);
    },
    throwIfExpired: (): void => {
      if (readRemaining?.() === 0) expire();
      controller.signal.throwIfAborted();
    },
    expiry: (): ArtifactDeleteReplyExpiry | undefined => {
      if (readRemaining === null) return undefined;
      const remainingMs = readRemaining();
      return { wallDeadlineMs: Date.now() + remainingMs, remainingMs };
    },
    dispose: (): void => timer?.cancel(),
  };
}
