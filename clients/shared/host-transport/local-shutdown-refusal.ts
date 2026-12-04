import {
  HOST_RESTARTING_FATAL_CODE,
  HOST_SHUTTING_DOWN_CODE,
  type FatalErrorDetails,
  type HostResponseFrame,
} from "@traycer/protocol/framework/ws-protocol";
import {
  markUpdateRestartRefusedBeforeEntry,
  RetryableTransportError,
} from "@traycer/protocol/host-transport/remote/rpc-types";

// Provenance belongs to the error from the individual local attempt. The
// retry loop retains only the fact that an earlier attempt was received.
const shutdownRefusalSources = new WeakMap<
  RetryableTransportError,
  "open" | "response"
>();

function isShutdownRefusalCode(code: string): boolean {
  return (
    code === HOST_RESTARTING_FATAL_CODE || code === HOST_SHUTTING_DOWN_CODE
  );
}

// The retry ending can report that an earlier attempt was received without
// taking on that attempt's refusal, credentials, or update cause.
const earlierLocalShutdownReceipts = new WeakSet<RetryableTransportError>();

export function recordEarlierLocalShutdownReceipt(
  error: RetryableTransportError,
): void {
  earlierLocalShutdownReceipts.add(error);
}

export function hasEarlierLocalShutdownReceipt(
  error: RetryableTransportError,
): boolean {
  return earlierLocalShutdownReceipts.has(error);
}

export function localShutdownRefusalSource(
  error: unknown,
): "open" | "response" | null {
  return error instanceof RetryableTransportError
    ? (shutdownRefusalSources.get(error) ?? null)
    : null;
}

export function recordLocalShutdownOpenRefusal(
  error: RetryableTransportError,
  details: FatalErrorDetails,
): void {
  if (isShutdownRefusalCode(details.code) && details.doorReason === undefined) {
    shutdownRefusalSources.set(error, "open");
  }
}

/** Call only after validating the response against the current local request. */
export function localShutdownResponseRefusal(
  frame: HostResponseFrame,
  requestId: string,
  method: string,
): RetryableTransportError | null {
  const error = frame.error;
  if (
    error === null ||
    frame.result !== null ||
    error.retryable !== true ||
    error.doorReason !== undefined ||
    !isShutdownRefusalCode(error.code)
  ) {
    return null;
  }
  const restartIntent =
    error.code === HOST_RESTARTING_FATAL_CODE ? error.restartIntent : undefined;
  const refusal = new RetryableTransportError({
    code: "RPC_ERROR",
    message: error.message,
    requestId,
    method,
    replaySafetyFromKey: false,
    fatalDetails: {
      code: error.code,
      reason: error.message,
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
      ...(restartIntent === undefined ? {} : { restartIntent }),
    },
  });
  shutdownRefusalSources.set(refusal, "response");
  return restartIntent?.cause === "update"
    ? markUpdateRestartRefusedBeforeEntry(refusal)
    : refusal;
}
