import { describe, expect, it } from "vitest";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markNeverSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { isRateLimitReadStillRunningOnHost } from "@/lib/rate-limits/rate-limit-read-status";

const BASE = {
  code: "RPC_ERROR" as const,
  message: "no response inside the budget",
  requestId: "req-1",
  method: "host.getRateLimitUsage",
};

/**
 * The DISPATCHED-but-unheard case: a slow-but-healthy `ephemeralProcess` probe
 * that outran our response budget. The host finishes regardless and banks the
 * reading in its gauge cache, which is what `fetchProviderRateLimits`'s
 * collection attempt picks up.
 */
function stillRunning(): HostTransportFailureError {
  return new HostTransportFailureError({ ...BASE, fatalDetails: null });
}

/**
 * The TERMINAL pre-dispatch case: `RemoteSession.notReadyRejection` on a closed
 * session. Also a plain `HostTransportFailureError` - it must not be retried,
 * so it cannot be a `RetryableTransportError` - but nothing was ever sent.
 */
function terminalPreDispatch(reason: string): HostTransportFailureError {
  return new HostTransportFailureError({
    ...BASE,
    message: "Remote session is closed",
    fatalDetails: {
      code: "E_SESSION_FATAL",
      reason,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

describe("isRateLimitReadStillRunningOnHost", () => {
  it("is true only for a dispatched read we stopped waiting for", () => {
    expect(isRateLimitReadStillRunningOnHost(stillRunning())).toBe(true);
  });

  it("is false when the session was closed before the read left", () => {
    const error = new HostTransportFailureError({
      ...BASE,
      message: "Remote session is closed",
      fatalDetails: null,
    });
    markNeverSent(error);
    expect(isRateLimitReadStillRunningOnHost(error)).toBe(false);
  });

  it("is false for a request the transport never dispatched", () => {
    expect(
      isRateLimitReadStillRunningOnHost(
        new RetryableTransportError({
          ...BASE,
          fatalDetails: null,
          replaySafetyFromKey: false,
        }),
      ),
    ).toBe(false);
  });

  it("is false once the authority was disposed", () => {
    expect(
      isRateLimitReadStillRunningOnHost(
        new HostRequestAbortedError({ ...BASE, mayHaveDispatched: false }),
      ),
    ).toBe(false);
  });

  // The gap the two subclass exclusions miss. A closed remote session rejects
  // pre-dispatch with the BASE class, because a terminal failure must not be
  // retried - so class alone cannot separate it from a slow probe. Treating it
  // as "still running" would suppress a failure nothing can resolve and arm a
  // collection with nothing to collect, leaving stale usage looking healthy.
  it.each([
    ["a revoked credential", "credentials revoked"],
    ["a plan restriction", "plan does not permit remote hosts"],
    ["an incompatible protocol", "protocol incompatible"],
  ])(
    "is false for %s that closed the session before dispatch",
    (_l, reason) => {
      expect(
        isRateLimitReadStillRunningOnHost(terminalPreDispatch(reason)),
      ).toBe(false);
    },
  );

  it("is false for an ordinary RPC error, which is an answer", () => {
    expect(
      isRateLimitReadStillRunningOnHost(
        new HostRpcError({ ...BASE, fatalDetails: null }),
      ),
    ).toBe(false);
  });
});
