import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "../host-transport/host-messenger";
import { StaleHostBindingAuthorityError } from "./host-binding-authority-error";
import { CLIENT_PREFLIGHT_REQUEST_ID } from "./host-client";
import { isHostRequestControlFlowError } from "./host-request-coordinator";

/**
 * The request ended without the host's answer: this client never sent it
 * (the host left the directory, or no host could take it), the connection
 * dropped, or the app stopped waiting. A refusal the host answered is never
 * one, including a retryable refusal at its door and a transport failure
 * carrying the host's fatal details. A retryable failure with no door
 * refusal is the host's own attestation that it never ran the call.
 */
export function hostAnswerMissing(error: unknown): boolean {
  if (
    isHostRequestControlFlowError(error) ||
    error instanceof StaleHostBindingAuthorityError
  )
    return true;
  if (!(error instanceof HostRpcError) || error.doorRefusal !== null)
    return false;
  if (error.requestId === CLIENT_PREFLIGHT_REQUEST_ID) return true;
  if (error instanceof RetryableTransportError) return true;
  return (
    error instanceof HostTransportFailureError && error.fatalDetails === null
  );
}
