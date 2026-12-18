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
  /** Whether what was got for the object may still be used or handed on. */
  readonly holds: (sha256: string) => boolean;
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
 * A host query's response for `sha256`, kept only while `guard` holds: a
 * reply that arrives after it no longer does is never cached.
 */
export function heldObjectResponse<Response>(
  guard: ArtifactObjectGuard | null,
  sha256: string,
): (args: { readonly response: Response }) => Response {
  return ({ response }) => {
    if (guard?.holds(sha256) === false)
      throw new Error("The artifact no longer names this object");
    return response;
  };
}
