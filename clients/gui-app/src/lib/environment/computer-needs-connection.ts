import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/**
 * The computer could not reach Traycer for the change. The host answers
 * `E_CLOUD_UNREACHABLE` only when authn gave no verdict on a request it sent
 * and it recorded nothing; a Stop authn acted on whose answer was lost is the
 * one case it cannot know. The app's own failure to reach Traycer is never
 * this code (`environmentCloudHostError`).
 */
export function computerNeedsConnection(error: HostRpcError): boolean {
  return error.code === "E_CLOUD_UNREACHABLE";
}

/**
 * {@link computerNeedsConnection} from the Move's or Give's stage, which runs
 * before the app posts any acceptance. A later step keeps its own message: once
 * an acceptance is posted, the Move may finish by itself.
 */
export function stageNeedsConnection(error: HostRpcError): boolean {
  return (
    computerNeedsConnection(error) && error.method === "environment.move.stage"
  );
}

/** The host's own line for a Stop it could not make for want of a connection. */
export const STOP_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before stopping sharing.";

export const MOVE_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before moving it to Personal.";

export const GIVE_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before giving it to the team.";
