import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import type { PreviousAccountHeld } from "../host-client/previous-account-words";
import {
  HostRpcError,
  RetryableTransportError,
} from "../host-transport/host-messenger";

/**
 * A made-up hold: three settings of one agent, one every agent reads, and one
 * sign-in. The app and the command line are both asked about it.
 */
export const HELD_PREVIOUS_ACCOUNT: PreviousAccountHeld = {
  held: true,
  settings: [
    { providerId: "claude-code", count: 3 },
    { providerId: null, count: 1 },
  ],
  signIns: 1,
};

/** A restarting host's refusal of the previous-account read. */
export function previousAccountRestartRefusal(): HostRpcError {
  const reason = "The host is restarting and expects to be back shortly";
  return new HostRpcError({
    code: "RPC_ERROR",
    message: reason,
    requestId: "previous-account-restart",
    method: "host.previousAccount.read",
    fatalDetails: {
      code: HOST_RESTARTING_FATAL_CODE,
      reason,
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    },
  });
}

/** The restart refusal of a computer whose start stopped on an unreadable record. */
export function previousAccountStoppedRecordRefusal(): HostRpcError {
  const refusal = previousAccountRestartRefusal();
  return new HostRpcError({
    code: refusal.code,
    message: refusal.message,
    requestId: "previous-account-stopped-record",
    method: refusal.method,
    fatalDetails: {
      code: HOST_RESTARTING_FATAL_CODE,
      reason: refusal.message,
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
      doorReason: "local_record_stalled",
    },
  });
}

/** A previous-account read whose connection failed before it was written. */
export function previousAccountDialFailure(): RetryableTransportError {
  return new RetryableTransportError({
    code: "RPC_ERROR",
    message: "Connection failed",
    requestId: "previous-account-dial",
    method: "host.previousAccount.read",
    fatalDetails: null,
    replaySafetyFromKey: false,
  });
}

/** A host's refusal of a variable write at a name a secret holds. */
export function slotHeldRefusal(
  method: string,
  secret: string | null,
): HostRpcError {
  return new HostRpcError({
    code: "ENVIRONMENT_SLOT_HELD",
    message: "a secret holds this name on this computer",
    requestId: "slot-held",
    method,
    fatalDetails: null,
    secret,
  });
}
