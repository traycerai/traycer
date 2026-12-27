import { hostAnswerMissing } from "@traycer-clients/shared/host-client/host-answer-missing";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import {
  HostAuthoritySupersededError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";

/** Nobody could be asked for the image yet, so nobody has refused it. */
export class ImageSourceNotReadyError extends Error {}

/** A chat message may reach the reader before its picture does. */
export class ChatImageMissingError extends Error {}

/**
 * Whether a failed fetch leaves open if there is an image for this person. A
 * computer that hasn't got it answers `missing`, and it says so when they may
 * not read it. Any other error means that it couldn't tell, or that nobody
 * could ask it. A refused connection is one of those: the app forgets the
 * refusal after 30 seconds and connects again.
 */
export function canImageStillCome(error: unknown): boolean {
  if (error instanceof HostRpcError)
    return error.code !== "FORBIDDEN" || hostRefusalOf(error) !== null;
  return (
    error instanceof ImageSourceNotReadyError ||
    error instanceof HostAuthoritySupersededError ||
    hostAnswerMissing(error)
  );
}
