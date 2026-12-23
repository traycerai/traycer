import { hostAnswerMissing } from "@traycer-clients/shared/host-client/host-answer-missing";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import {
  HostAuthoritySupersededError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

/** Nobody could be asked for the image yet, so nobody has refused it. */
export class ImageSourceNotReadyError extends Error {}

/**
 * Whether a failed fetch says nothing about the image itself. A computer that
 * refuses the connection hasn't said anything about it either, and the app
 * forgets that refusal after 30 seconds and connects again.
 */
export function canImageStillCome(error: unknown): boolean {
  return (
    error instanceof ImageSourceNotReadyError ||
    error instanceof HostAuthoritySupersededError ||
    hostAnswerMissing(error) ||
    (error instanceof HostRpcError && hostRefusalOf(error) !== null)
  );
}
