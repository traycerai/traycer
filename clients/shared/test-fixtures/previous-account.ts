import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import type { PreviousAccountHeld } from "../host-client/previous-account-words";
import { HostRpcError } from "../host-transport/host-messenger";

/**
 * A made-up hold: three settings of one agent, one every agent reads, and one
 * sign-in. The app and the command line are both asked about it.
 */
export const HELD_PREVIOUS_ACCOUNT: PreviousAccountHeld = {
  held: true,
  planRef: "test-plan",
  settings: [
    { providerId: "claude-code", count: 3 },
    { providerId: null, count: 1 },
  ],
  signIns: 1,
};

/** The restart refusal of a computer whose start stopped on an unreadable record. */
export function previousAccountStoppedRecordRefusal(): HostRpcError {
  const reason = "The host is restarting and expects to be back shortly";
  return new HostRpcError({
    code: "RPC_ERROR",
    message: reason,
    requestId: "previous-account-stopped-record",
    method: "host.previousAccount.read",
    fatalDetails: {
      code: HOST_RESTARTING_FATAL_CODE,
      reason,
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
      doorReason: "local_record_stalled",
    },
  });
}
