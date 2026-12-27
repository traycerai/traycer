import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  ListAgentSkillsRequest,
  ListAgentSkillsResponse,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { QueryActivityOptions } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";

const METHOD = "agent.gui.listAgentSkills";

/** The chat a message box writes to, whose agent may have skills of its own. */
export type AgentSkillsScope = Pick<ListAgentSkillsRequest, "epicId" | "chat">;

/** The scope of a chat that exists, one object per chat; `null` without one. */
export function useChatAgentSkillsScope(
  epicId: string | null,
  chatId: string | null,
): AgentSkillsScope | null {
  return useMemo(
    () =>
      epicId === null || chatId === null
        ? null
        : { epicId, chat: { kind: "existing", chatId } },
    [epicId, chatId],
  );
}

/** Keys the read of a box outside a task, which asks nothing. */
const NO_SCOPE: AgentSkillsScope = {
  epicId: "",
  chat: { kind: "new", botChatId: null },
};

/**
 * The skills the agent of `scope`'s chat has beyond the list every chat of its
 * folder shares (`useGuiHarnessCommandsQuery`). Asks nothing without a scope,
 * or of a computer from before the read. Its failure is no failure of the
 * list: a reader shows the shared rows without these.
 */
export function useAgentSkillsQuery(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  scope: AgentSkillsScope | null,
  activity: QueryActivityOptions,
): UseQueryResult<ListAgentSkillsResponse, HostRpcError> {
  const { hostId } = useReactiveHostReadiness(client);
  const answers = useHostSupportsMethod(hostId, METHOD) && scope !== null;
  const { epicId, chat } = scope ?? NO_SCOPE;
  const params = useMemo(
    () => ({ harnessId, epicId, chat }),
    [harnessId, epicId, chat],
  );
  return useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: undefined,
    client,
    method: METHOD,
    params,
    options: {
      enabled: answers && activity.enabled,
      subscribed: answers && activity.subscribed,
      // Starts no provider, so every opening asks again: a chat can move to
      // another bot, which no skill change announces.
      staleTime: 0,
    },
  });
}
