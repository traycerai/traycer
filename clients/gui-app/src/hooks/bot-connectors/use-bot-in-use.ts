import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";
import {
  botConnectorReadsOf,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import { UNKEYED_BOT } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import { removedBotRuleParts } from "@/lib/task-bots/bot-rules-copy";

/**
 * `GET /api/connector-bindings/in-use`: what services keep in this bot, which
 * goes with it when it is archived or deleted. Asked anew each time a window
 * that lists it opens: what it lists is what it removes.
 */
export function useBotInUseQuery(
  bot: ConnectorBotKey | null,
  enabled: boolean,
): UseQueryResult<ReadonlyArray<ConnectorInUseItem>> {
  const viewer = useBotConnectorViewer();
  const asked = bot ?? UNKEYED_BOT;
  return useQuery(
    queryOptions<ReadonlyArray<ConnectorInUseItem>>({
      queryKey: botConnectorQueryKeys.inUse(viewer, asked),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (
          await sendBotConnectorRead(viewer, {
            op: "in-use.list",
            query: asked,
          })
        ).items,
      enabled: viewer.ready && enabled && isBotKey(asked),
      retry: retryBotConnectorRead,
      staleTime: 0,
      gcTime: 0,
    }),
  );
}

/**
 * Whether a window still waits to say what it removes. Only the first try is
 * worth waiting for: past it the window can be confirmed without a list.
 */
export function awaitsBotRules(
  query: Pick<UseQueryResult, "isLoading" | "failureCount">,
): boolean {
  return query.isLoading && query.failureCount === 0;
}

const removedParts = new Intl.ListFormat("en", { type: "conjunction" });

/** What a window has said it removes, and from which bot. */
export interface BotRulesRemoval {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly rules: ReadonlyArray<ConnectorInUseItem>;
}

/**
 * `POST /api/connector-bindings/in-use/remove`, prepared when a window is
 * confirmed and sent once its bot is archived, under the sign-in that
 * confirmed it. The archive closes the window, so a removal that fails says
 * so in a toast, which can send it again.
 */
export function useBotRulesRemoval(): (removal: BotRulesRemoval) => () => void {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return ({ bot, botName, rules }) => {
    const items = rules.map(({ provider, bindingId, kind }) => ({
      provider,
      bindingId,
      kind,
    }));
    const send = (): void => {
      const removal = queryClient.getMutationCache().build(queryClient, {
        mutationKey: botConnectorMutationKeys.removeInUse(viewer, bot),
        mutationFn: () =>
          sendBotConnectorRead(viewer, {
            op: "in-use.remove",
            write: { ...bot, items },
          }),
        retry: retryBotConnectorRead,
        onError: () => {
          toast.error(
            `Couldn't remove ${removedParts.format(removedBotRuleParts(rules))} from ${botName}.`,
            {
              id: `bot-rules-removal:${bot.taskId}:${bot.botChatId}`,
              action: { label: "Try again", onClick: send },
            },
          );
        },
        onSettled: () => {
          void refreshConnectorUsage(queryClient);
          return refreshBotConnectorReads(
            queryClient,
            botConnectorReadsOf(viewer, bot),
          );
        },
      });
      removal.execute(undefined).catch(() => undefined);
    };
    return items.length === 0 ? () => undefined : send;
  };
}
