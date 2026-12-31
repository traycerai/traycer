import type {
  HostControllerStatus,
  HostEnsureFailure,
} from "@traycer-clients/shared/platform/runner-host";

/**
 * Main runs launch and retries, so renderer errors miss those failures.
 * Main records each failed ensure and clears it on success or when the
 * host becomes reachable. Show the CLI's user-facing message verbatim
 * for any code. Hide it while a controller mutation or renderer converge
 * is pending because the new attempt may succeed.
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
