import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import { SESSION_CLOSE_REQUEST_ID } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "../host-transport/host-messenger";
import { StaleHostBindingAuthorityError } from "./host-binding-authority-error";
import { isRpcRequestTimeout } from "../host-transport/rpc-request-timeout";
import { CLIENT_PREFLIGHT_REQUEST_ID } from "./host-client";
import { isHostRequestControlFlowError } from "./host-request-coordinator";

/**
 * The request ended without the host's answer: this client never sent it
 * (the host left the directory, or no host could take it), the connection
 * dropped or its session was closed, the host attested it never ran the call
 * or announced its own restart, or the app stopped waiting. A refusal the host
 * answered is never one, retryable or not.
 */
export function hostAnswerMissing(error: unknown): boolean {
  if (
    isHostRequestControlFlowError(error) ||
    error instanceof StaleHostBindingAuthorityError
  )
    return true;
  if (!(error instanceof HostRpcError) || error.doorRefusal !== null)
    return false;
  if (
    error.requestId === CLIENT_PREFLIGHT_REQUEST_ID ||
    error.requestId === SESSION_CLOSE_REQUEST_ID
  )
    return true;
  // The restart tombstone reaches a call already sent as a plain HostRpcError:
  // the host is going away, not refusing the call.
  if (error.fatalDetails?.code === HOST_RESTARTING_FATAL_CODE) return true;
  // Only positive evidence counts: no host details at all, or the host's one
  // attestation that it never ran the call. Any other details are the host
  // refusing, retryable or not, however the transport carries them.
  if (!(error instanceof HostTransportFailureError)) return false;
  if (error.fatalDetails === null) return true;
  return (
    error instanceof RetryableTransportError &&
    isRpcRequestTimeout(error.fatalDetails)
  );
}
