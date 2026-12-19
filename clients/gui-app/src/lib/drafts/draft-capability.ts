import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRequestDispatchOptions } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { DraftWrite } from "@traycer/protocol/host";

const releasedDraftDispatchOptions = {
  idempotencyKey: null,
  responseTimeoutMs: null,
  requiredHostMethodVersion: null,
  signal: undefined,
} satisfies HostRequestDispatchOptions;

export const RELEASED_DRAFT_UPSERT_OPTIONS = {
  ...releasedDraftDispatchOptions,
  callerVersion: { major: 2, minor: 1 },
  fallbackWireVersions: [
    { major: 2, minor: 0 },
    { major: 1, minor: 0 },
  ],
} as const;

/**
 * `@2.2` is the first list that returns a chat-composer row carrying an
 * opening. Older minors omit those rows and still list every tombstone.
 * `@2.1` stays in the fallbacks so a host exactly there is not skipped.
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

const OPENING_UPSERT_REQUIREMENT = {
  method: "drafts.upsert",
  version: { major: 2, minor: 1 },
} as const;

/**
 * Ordinary writes keep the shared upsert contract, including its fallbacks.
 * A chat-composer write that names an opening must be upsert@2.1: the 2.0
 * request schema has no field for it and refuses the write rather than
 * stripping it.
 */
export function draftUpsertDispatchOptions(write: DraftWrite) {
  if (write.kind === "chat-composer" && write.opening !== null) {
    return {
      ...RELEASED_DRAFT_UPSERT_OPTIONS,
      requiredHostMethodVersion: OPENING_UPSERT_REQUIREMENT,
    };
  }
  return RELEASED_DRAFT_UPSERT_OPTIONS;
}

export const RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS = {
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
