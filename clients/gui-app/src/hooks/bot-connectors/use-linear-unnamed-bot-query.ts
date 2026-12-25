import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** The bot that gets a message in Linear that names none, in an environment. */
export function useLinearUnnamedBotQuery(environmentId: string | null) {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.unnamedBot(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      retry: retryBotConnectorRead,
      staleTime: 0,
      queryFn:
        viewer.ready && environmentId !== null
          ? async () => {
              const { unnamed } = await sendBotConnectorRead(viewer, {
                op: "unnamed-bot.get",
                environmentId,
                provider: "linear",
              });
              return unnamed;
            }
          : skipToken,
    }),
  );
}
