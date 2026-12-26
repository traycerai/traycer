import { queryOptions, useQuery } from "@tanstack/react-query";
import type { WaitingBot } from "@traycer/protocol/environment/connector-chat-services";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { slackServiceKey } from "@/hooks/environment/use-slack-service-query";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/**
 * The bots of an environment that wait for a chat service's admins. Undefined
 * until they are read. Null: this server has no such answer.
 */
export function useWaitingBotsQuery(
  environmentId: string | null,
): readonly WaitingBot[] | null | undefined {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly WaitingBot[] | null>({
      // Under Slack's own answer: what reads that again reads this too.
      queryKey: botConnectorQueryKeys.waitingBots(
        slackServiceKey(environmentId ?? "", viewer.userId ?? ""),
        viewer,
      ),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () => {
        if (environmentId === null) throw new Error("No environment");
        const { bots } = await sendBotConnectorRead(viewer, {
          op: "chat-services.waiting",
          environmentId,
        });
        return bots;
      },
      enabled: viewer.ready && environmentId !== null,
      retry: retryBotConnectorRead,
      staleTime: 0,
      refetchOnWindowFocus: true,
    }),
  ).data;
}
