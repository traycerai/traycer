import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";

/**
 * Deregistration refreshes renderer state. Main needs its own refresh so
 * the selection authority can stop picking a removed host.
 */
export type FleetRefreshCapableShell = Pick<IRunnerHost, "refreshHostFleet">;

/**
 * Only signal staleness. Duplicate or late calls cost a refetch without
 * asserting membership. Leave retries to directory polling and avoid
 * delaying the deregistration toast.
 */
export function requestFleetRefresh(shell: FleetRefreshCapableShell): void {
  void shell.refreshHostFleet();
}
