import {
  accountWideAnswerer,
  readProcessHostRpcTierPlan,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";

/** A menu with its own pin source should not also retry the window read.
 * The independent local-home reading takes precedence in either case. */
export function taskPinMenuHost(
  sessionHostId: string | null,
  decision: HostServingDecision,
): string | null {
  return sessionHostId !== null &&
    readProcessHostRpcTierPlan().pool !== null &&
    accountWideAnswerer("epic.listTasks", null, decision) === "pool"
    ? sessionHostId
    : null;
}
