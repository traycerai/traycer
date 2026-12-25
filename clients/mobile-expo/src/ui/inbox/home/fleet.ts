import {
  mergeEpicAgentActivity,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import {
  focusActivityCoverage,
  focusActivityDegradedReason,
  type FocusActivityHealth,
} from "@/lib/home-focus/build-focus-model";
import type {
  FocusDegradedHost,
  FocusModel,
} from "@/lib/home-focus/focus-model";
import { focusAgentKey } from "@/lib/home-focus/focus-tasks";
import type { HostAgentActivity } from "@/stores/agent-activity-store";

const SEVERITY: Readonly<Record<FocusModel["coverage"]["activity"], number>> = {
  live: 0,
  unknown: 1,
  reconnecting: 2,
  disconnected: 3,
};

/** Before any computer has answered. */
const CONNECTING = {
  connectionStatus: "connecting",
  cloudSyncStatus: null,
  stateFrameSeenThisEpoch: false,
} as const;

export interface FleetActivity {
  readonly byEpic: ReadonlyMap<string, EpicAgentActivity>;
  /** Where each agent runs, from the computers that spoke for themselves. */
  readonly hostIds: ReadonlyMap<string, string>;
  /** The worst computer's, because one that is silent leaves tasks out. */
  readonly health: FocusActivityHealth;
  readonly degraded: readonly FocusDegradedHost[];
}

/** What is working on every computer, put together. */
export function fleetActivity(
  byHost: ReadonlyMap<string, HostAgentActivity>,
  connectable: Pick<
    FocusActivityHealth,
    "connectableHostCount" | "connectableHostsResolved"
  >,
): FleetActivity {
  const byEpic = new Map<string, EpicAgentActivity>();
  const hostIds = new Map<string, string>();
  const degraded: FocusDegradedHost[] = [];
  let health: FocusActivityHealth = { ...CONNECTING, ...connectable };
  let worst = -1;
  for (const hostId of [...byHost.keys()].sort()) {
    const host = byHost.get(hostId);
    if (host === undefined) continue;
    for (const [taskId, activity] of host.byEpic) {
      const held = byEpic.get(taskId);
      byEpic.set(
        taskId,
        held ? mergeEpicAgentActivity(held, activity) : activity,
      );
      // Served by the cloud, a computer answers for the others too.
      if (host.servedBy !== "local") continue;
      for (const agentId of activity.working) {
        const key = focusAgentKey(taskId, agentId);
        if (!hostIds.has(key)) hostIds.set(key, hostId);
      }
    }
    const own = {
      connectionStatus: host.connectionStatus,
      cloudSyncStatus: host.cloudSyncStatus,
      stateFrameSeenThisEpoch: host.stateFrameSeenThisEpoch,
      ...connectable,
    };
    const reason = focusActivityDegradedReason(own);
    if (reason !== null) degraded.push({ hostId, reason });
    const severity = SEVERITY[focusActivityCoverage(own)];
    if (severity <= worst) continue;
    worst = severity;
    health = own;
  }
  return { byEpic, hostIds, health, degraded };
}
