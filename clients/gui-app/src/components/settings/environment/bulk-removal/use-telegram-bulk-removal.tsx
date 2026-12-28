import { useState, type ReactNode } from "react";
import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type {
  TelegramChannelResponse,
  TelegramState,
} from "@traycer/protocol/environment/connector-telegram";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { telegramSetupStatus } from "@/components/task-bots/bot-channels/telegram-setup-status";
import {
  botConnectorReadsOf,
  isBotConnectorStale,
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botTelegramQueryOptions } from "@/hooks/bot-connectors/use-bot-telegram";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import type { ServiceBulkRemoval, UseServiceBulkRemoval } from "./types";

const COULD_NOT_REMOVE = "Couldn’t remove Telegram. Try again.";

type Connected = Extract<TelegramState, { readonly kind: "connected" }>;

/** A bot as the question shows it. */
interface Shown {
  readonly key: string;
  readonly answer: TelegramChannelResponse;
}

function keyOf(bot: ConnectorUsageBot): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/**
 * Whether the answer since the question opened is still to come. One kept from
 * before can name a bot that isn't there any more.
 */
function isReading(read: UseQueryResult<TelegramChannelResponse>): boolean {
  return !read.isFetchedAfterMount || (read.isError && read.isFetching);
}

function listed(names: readonly string[]): string {
  const last = names.at(-1) ?? "";
  return names.length < 2
    ? last
    : `${names.slice(0, -1).join(", ")} and ${last}`;
}

/** "Launch team, Support and 2 more", or null for a bot in no group. */
function groupsText(groups: readonly string[]): string | null {
  if (groups.length === 0) return null;
  if (groups.length < 3) return groups.join(" and ");
  return `${groups.slice(0, 2).join(", ")} and ${groups.length - 2} more`;
}

function stopsText({ username, groups }: Connected): string {
  const left = groupsText(groups);
  return `@${username} stops answering${left === null ? "" : ` and leaves ${left}`}.`;
}

/** What the single question says after the first sentence, for all of them. */
function afterText(
  bots: readonly Connected[],
  switchable: readonly Connected[],
): string {
  const lost =
    bots.length === 1
      ? "It stays in your Telegram until you delete it there. If you add the bot to Telegram again, it gets a new @name."
      : "They stay in your Telegram until you delete them there. If you add a bot to Telegram again, it gets a new @name.";
  if (switchable.length === 0) return lost;
  const names = listed(switchable.map(({ username }) => `@${username}`));
  return `${lost} To keep ${names}, switch ${switchable.length === 1 ? "it" : "them"} off instead.`;
}

function removalBody(shown: readonly Shown[]): ReactNode {
  const connected = shown.flatMap(({ key, answer }) =>
    answer.canEdit && answer.state.kind === "connected"
      ? [{ key, state: answer.state, notices: answer.notices }]
      : [],
  );
  const locked = shown.filter(({ answer }) => !answer.canEdit).length;
  // A bot whose groups need something has no switch in its row.
  const switchable = connected.filter(
    ({ state, notices }) => state.enabled && notices.length === 0,
  );
  return (
    <span className="flex min-w-0 flex-col gap-2 wrap-anywhere">
      {connected.map(({ key, state }) => (
        <span key={key}>{stopsText(state)}</span>
      ))}
      {connected.length === 0 ? null : (
        <span>
          {afterText(
            connected.map(({ state }) => state),
            switchable.map(({ state }) => state),
          )}
        </span>
      )}
      {locked === 0 ? null : (
        <span>{`${COPY.bots(locked)} you can't edit`}</span>
      )}
    </span>
  );
}

/** Takes several bots off Telegram, each as its own Remove in Channels does. */
export const useTelegramBulkRemoval: UseServiceBulkRemoval = ({
  bots,
  open,
}): ServiceBulkRemoval => {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const reads = useQueries({
    queries: bots.map((bot) => ({
      ...botTelegramQueryOptions({
        viewer,
        bot: keyOf(bot),
        offered: open,
        writing: false,
      }),
      // The question stays as it was read.
      refetchInterval: false as const,
    })),
  });
  /** What was on the screen for each bot whose Remove was pressed. */
  const [pressed, setPressed] = useState<ReadonlyMap<string, Shown>>(new Map());

  const shown = bots.map((bot, index): Shown | "reading" | "failed" => {
    const key = usageBotKey(bot);
    const taken = pressed.get(key);
    if (taken !== undefined) return taken;
    const read = reads[index];
    if (!open || isReading(read)) return "reading";
    return read.isError || read.data === undefined
      ? "failed"
      : { key, answer: read.data };
  });
  const known = shown.filter((one) => typeof one !== "string");
  const reading = shown.includes("reading");
  const failed = !reading && shown.includes("failed");

  async function remove(bot: ConnectorUsageBot): Promise<void> {
    const mutationKey = botConnectorMutationKeys.writeTelegram(
      viewer,
      keyOf(bot),
    );
    if (queryClient.isMutating({ mutationKey }))
      throw new Error(COULD_NOT_REMOVE);
    await queryClient
      .getMutationCache()
      .build(queryClient, {
        mutationKey,
        retry: false,
        mutationFn: () => disconnect(bot),
      })
      .execute(undefined);
  }

  const disconnect = async (bot: ConnectorUsageBot): Promise<void> => {
    const key = usageBotKey(bot);
    const one = known.find((candidate) => candidate.key === key);
    if (one?.answer.canEdit !== true || bot.canEdit === false)
      throw new Error(COULD_NOT_REMOVE);
    const { state } = one.answer;
    // Someone else removed it meanwhile.
    if (state.kind === "none") return;
    if (state.kind !== "connected")
      throw new Error(telegramSetupStatus(state).text);
    const botKey = keyOf(bot);
    const telegramKey = botConnectorQueryKeys.telegram(viewer, botKey);
    const latest =
      queryClient.getQueryData<TelegramChannelResponse>(telegramKey);
    if (!latest?.canEdit) throw new Error(COULD_NOT_REMOVE);
    if (latest.state.kind === "none") return;
    if (
      latest.state.kind !== "connected" ||
      latest.state.connectionId !== state.connectionId
    )
      throw new Error("Another Telegram bot is connected now.");
    setPressed((now) => new Map(now).set(key, one));
    try {
      const answer = await sendBotConnectorRead(viewer, {
        op: "telegram.remove",
        // The one on screen, also when another has come once this is sent.
        write: { ...botKey, connectionId: state.connectionId },
      });
      queryClient.setQueryData<TelegramChannelResponse>(
        telegramKey,
        (current) =>
          current && {
            canEdit: current.canEdit,
            state: answer.state,
            notices: [],
          },
      );
      void refreshBotConnectorReads(
        queryClient,
        botConnectorReadsOf(viewer, botKey),
      );
    } catch (error) {
      // It may have landed all the same. A second try goes by what is there.
      void refreshBotConnectorReads(queryClient, {
        queryKey: telegramKey,
        exact: true,
      }).finally(() =>
        setPressed((now) => {
          const next = new Map(now);
          next.delete(key);
          return next;
        }),
      );
      throw new Error(
        isBotConnectorStale(error)
          ? "Another Telegram bot is connected now."
          : COULD_NOT_REMOVE,
        { cause: error },
      );
    }
  };

  return {
    body: reading || failed ? null : removalBody(known),
    failed: failed
      ? {
          message: "Couldn't load Telegram.",
          retry: () => {
            for (const read of reads) if (read.isError) void read.refetch();
          },
        }
      : null,
    remove,
  };
};
