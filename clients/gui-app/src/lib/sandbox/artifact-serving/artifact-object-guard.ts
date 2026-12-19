import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";

/**
 * What a viewer's own requests for an object (a download or stream address,
 * a probe read) are held to when its bytes come through a guarded reader,
 * such as an indexed task's content pin. A viewer with no guard asks its
 * tile's host as before.
 */
export interface ArtifactObjectGuard {
  /**
   * Names the requester, its authority and the artifact; key what a request
   * keeps by it.
   */
  readonly scope: string;
  /** The requester the guarded requests are sent through. */
  readonly client: HostClient<HostRpcRegistry>;
  /** Whether a new request for the object may be sent now. */
  readonly maySend: (sha256: string) => boolean;
  /**
   * Whether a request that may not be sent now waits for an answer still to
   * come, rather than being refused by the current one.
   */
  readonly waits: (sha256: string) => boolean;
  /**
   * Settles `true` once the answer a request waits for has come, and at once
   * where nothing is waited for; `false` when the wait ends without an
   * answer, on `signal` aborting or the index closing. Whether the request may
   * be sent then is `maySend`'s to say.
   */
  readonly awaitAnswer: (
    sha256: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** Whether what was got for the object may still be used or handed on. */
  readonly holds: (sha256: string) => boolean;
}

/**
 * Whether a request for `sha256` under `guard` may be sent now, waits for an
 * answer still to come, or is refused by the current one.
 */
export function objectAccess(
  guard: ArtifactObjectGuard | null,
  sha256: string,
): "send" | "wait" | "refused" {
  if (guard === null || guard.maySend(sha256)) return "send";
  return guard.waits(sha256) ? "wait" : "refused";
}

/**
 * A host query's checks for a request for `sha256` under `guard`: refused
 * before it leaves and again when it would be sent. None without a guard.
 */
export function guardedObjectQuery(
  guard: ArtifactObjectGuard | null,
  sha256: string,
): {
  readonly preflight?: () => void;
  readonly dispatchIsCurrent?: () => boolean;
} {
  if (guard === null) return {};
  return {
    preflight: () => {
      if (!guard.maySend(sha256))
        throw new Error("The artifact no longer names this object");
    },
    dispatchIsCurrent: () => guard.maySend(sha256),
  };
}

/**
 * A host query's response for `sha256`, kept only while `guard`'s own answer
 * names the object, as it must to send one. The host may answer a request
 * together with another requester's identical one, sent under that
 * requester's answer, so a reply that arrives while this answer does not
 * name the object is never cached.
 */
export function answeredObjectResponse<Response>(
  guard: ArtifactObjectGuard | null,
  sha256: string,
): (args: { readonly response: Response }) => Response {
  return ({ response }) => {
    if (guard?.maySend(sha256) === false)
      throw new Error("The artifact's answer does not name this object");
    return response;
  };
}
