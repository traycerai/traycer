import type { PreviousAccountHeld } from "../host-client/previous-account-words";
import { HostRpcError } from "../host-transport/host-messenger";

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
