import {
  RPC_REQUEST_TIMEOUT_FATAL_CODE,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";

/**
 * The complete reason emitted by hosts through 1.1.9 for the post-open timeout,
 * anchored at both ends so only the host's timeout value may vary.
 *
 * A prefix test is not good enough here. This match is what promotes an
 * `UNAUTHORIZED` - normally a hard credential rejection - into a no-dispatch
 * attestation that permits retrying a non-idempotent method, so it must
 * recognize the historical string and nothing that merely starts like it.
 */
const LEGACY_RPC_REQUEST_TIMEOUT_REASON =
  /^Timed out waiting for 'request' frame after openAck \(\d+ms\)$/;

export function isRpcRequestTimeout(details: FatalErrorDetails): boolean {
  if (details.code === RPC_REQUEST_TIMEOUT_FATAL_CODE) {
    return true;
  }
  return (
    details.code === "UNAUTHORIZED" &&
    LEGACY_RPC_REQUEST_TIMEOUT_REASON.test(details.reason)
  );
}
