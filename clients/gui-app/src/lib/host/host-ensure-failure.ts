import type {
  HostControllerStatus,
  HostEnsureFailure,
} from "@traycer-clients/shared/platform/runner-host";

/**
 * Main runs launch and retries, so renderer errors miss those failures.
 * Use main's last ensure failure and show its user-facing message verbatim.
 * Main clears it on the next ok ensure or once the host is reachable. A Windows
 * reopen requirement stays while the host is below the minimum version or the
 * version a manual update asked for. Hide the message during a controller
 * mutation or renderer converge that may succeed.
 */
export function settledEnsureFailure(
  status: HostControllerStatus | undefined,
  convergePending: boolean,
): HostEnsureFailure | null {
  if (status === undefined || convergePending || status.mutation !== null) {
    return null;
  }
  return status.lastEnsureFailure;
}
