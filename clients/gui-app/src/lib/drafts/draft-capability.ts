import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRequestDispatchOptions } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

const releasedDraftDispatchOptions = {
  idempotencyKey: null,
  responseTimeoutMs: null,
  requiredHostMethodVersion: null,
  signal: undefined,
} satisfies HostRequestDispatchOptions;

export const RELEASED_DRAFT_UPSERT_OPTIONS = {
  ...releasedDraftDispatchOptions,
  callerVersion: { major: 2, minor: 0 },
  fallbackWireVersions: [{ major: 1, minor: 0 }],
} as const;

/**
 * `@2.2` can bind an owner snapshot to its store instance.
 * `@2.1` names the drafts the caller holds. A host on `@2.0` or `@1.0` is sent
 * the request without them and lists every tombstone.
 */
export const DRAFT_LIST_OPTIONS = {
  ...releasedDraftDispatchOptions,
  callerVersion: { major: 2, minor: 2 },
  fallbackWireVersions: [
    { major: 2, minor: 1 },
    { major: 2, minor: 0 },
    { major: 1, minor: 0 },
  ],
} as const;

export const RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS = {
  ...releasedDraftDispatchOptions,
  callerVersion: { major: 1, minor: 0 },
  fallbackWireVersions: [],
} as const;

/** The pool's methods for the drafts of a computer that keeps none itself. */
export const CLOUD_DRAFT_OPTIONS = {
  ...releasedDraftDispatchOptions,
  callerVersion: { major: 1, minor: 0 },
  fallbackWireVersions: [],
} as const;

export function isDraftsCapabilityMissing(error: unknown): boolean {
  return error instanceof HostRpcError && isUnservedMethodCode(error.code);
}

// The released delete's false result is the usual absence proof. Some hosts
// send the same answer as an RPC error.
export function isDraftDeleteAbsent(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.method === "drafts.delete" &&
    error.code === "RPC_ERROR" &&
    !isTransientHostRpcFailure(error) &&
    /^(?:no such (?:row|draft)|(?:(?:row|draft) )?not found)[.!]?$/i.test(
      error.message.trim(),
    )
  );
}
