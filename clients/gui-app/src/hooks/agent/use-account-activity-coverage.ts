import { useCompleteHostIds } from "@/hooks/host/use-known-host-ids";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import {
  selectKnownHostsActivityCoverage,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";

/**
 * What the activity plane can say about anything whose agents may be on any
 * of the account's machines: a task hover card, a rail meter. The rule is
 * {@link selectKnownHostsActivityCoverage}; this pairs it with the directory's
 * settled host list. An unsettled fleet is `indeterminate`.
 */
export function useAccountActivityCoverage(): AgentActivityCoverage {
  const completeHostIds = useCompleteHostIds();
  return useAgentActivityStore((state) =>
    selectKnownHostsActivityCoverage(state.byHost, completeHostIds),
  );
}
