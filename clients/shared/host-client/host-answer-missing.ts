import {
  HostTransportFailureError,
  RetryableTransportError,
} from "../host-transport/host-messenger";
import { isHostRequestControlFlowError } from "./host-request-coordinator";

/**
 * The request ended without the host's answer: the host was unreachable or
 * went away, or the app stopped waiting for it. A refusal the host answered
 * is never one; a transport failure carrying the host's fatal details is
 * that answer.
 */
export function hostAnswerMissing(error: unknown): boolean {
  if (isHostRequestControlFlowError(error)) return true;
  if (error instanceof RetryableTransportError) return true;
  return (
    error instanceof HostTransportFailureError && error.fatalDetails === null
  );
}
