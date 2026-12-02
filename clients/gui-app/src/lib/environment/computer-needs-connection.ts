import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/**
 * The computer could not reach Traycer for the change, and changed nothing:
 * the host answers `E_CLOUD_UNREACHABLE` only before it has written anything.
 * The app's own failure to reach Traycer is never this code
 * (`environmentCloudHostError`).
 */
export function computerNeedsConnection(error: HostRpcError): boolean {
  return error.code === "E_CLOUD_UNREACHABLE";
}

/** The host's own line for a Stop it could not make for want of a connection. */
export const STOP_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before stopping sharing.";

export const MOVE_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before moving it to Personal.";

export const GIVE_NEEDS_CONNECTION =
  "Nothing changed. Connect this computer before giving it to the team.";
