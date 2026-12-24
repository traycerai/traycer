import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import type { HostRpcRegistry } from "@/lib/host";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";

interface AgentCostProps {
  readonly agentId: string;
  readonly fallback: string;
  /** The workers its row counts in, whose turns are not its own. */
  readonly workerCount: number;
  /** `null` in a list without the cost, where words open the same usage. */
  readonly cost: ReactNode;
}

/**
 * An agent's model cost, opening its own usage turn by turn. It is asked of
 * the computer that answered the list, so both are of the same records.
 */
export function DashboardAgentCost(props: AgentCostProps): ReactNode {
  const { client } = useDashboardTabScope();
  return client === null ? (
    props.cost
  ) : (
    <AgentCostButton {...props} client={client} />
  );
}

function AgentCostButton(
  props: AgentCostProps & { readonly client: HostClient<HostRpcRegistry> },
): ReactNode {
  const { agentId, cost, fallback, workerCount } = props;
  const { epicId, hostId } = useDashboardTabScope();
  const openUsage = useChatUsageDialogStore((state) => state.open);
  const { data } = useEpicChatTitleQuery({
    client: props.client,
    taskId: epicId,
    chatId: agentId,
  });
  const title = data?.chat?.title ?? "";
  const chatTitle = title.length === 0 ? fallback : title;
  return (
    <Button
      type="button"
      variant={cost === null ? "underlined" : "name-link"}
      size={cost === null ? "inline-xs" : "inline"}
      data-testid={`dashboard-agent-cost-${agentId}`}
      data-usage-export-exclude={cost === null ? "" : undefined}
      onClick={() =>
        openUsage({
          hostId,
          chatId: agentId,
          chatTitle,
          epicId,
          ownerUserId: null,
          workersLeftOut: workerCount,
        })
      }
    >
      {cost === null ? (
        "Usage per turn"
      ) : (
        <>
          {cost}
          <span className="sr-only">, usage per turn</span>
        </>
      )}
    </Button>
  );
}
