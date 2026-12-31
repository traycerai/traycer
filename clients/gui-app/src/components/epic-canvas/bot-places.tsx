import { useEffect, useRef, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { useBotSetPlacesQuery } from "@/hooks/bot-connectors/use-bot-places";
import { useTaskChatServicesQuery } from "@/hooks/bot-connectors/use-task-chat-services-query";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import {
  pruneGivenPlaces,
  setGivenPlaces,
  type GivenPlace,
} from "@/stores/task-bots/listening-agents-store";

const NONE_IN_TURN: ReadonlySet<string> = new Set();

/**
 * Reads which places the bots of the task on screen gave to their workers and
 * threads, whose rows wear the service's mark and whose delete says what goes
 * back to the bot.
 */
export function BotPlaces(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const { data, refetch } = useTaskChatServicesQuery(epicId);
  const handle = useMaybeOpenEpicHandle();
  const { turn } = useEpicAgentActivity(epicId);
  const turnBefore = useRef(NONE_IN_TURN);
  useEffect(() => {
    // A bot's first place in a service is not in an answer from before its turn.
    const before = turnBefore.current;
    if (data === undefined) {
      turnBefore.current = new Set([...before, ...turn]);
      return;
    }
    turnBefore.current = turn;
    if (data === null) return;
    for (const id of before) {
      if (turn.has(id)) continue;
      if (
        data.some(({ botChatId }) => botChatId === id) ||
        (handle?.epicId === epicId &&
          taskPanelChatList(handle.store.getState(), id) === "bots")
      ) {
        void refetch();
        break;
      }
    }
  }, [data, epicId, handle, refetch, turn]);
  useEffect(() => {
    if (data) pruneGivenPlaces(epicId, data);
  }, [data, epicId]);
  return data?.flatMap(({ botOwnerKey, botChatId, services }) =>
    services.map((service) => (
      <PlacesOfBot
        key={`${botOwnerKey}/${botChatId}/${service.provider}`}
        bot={{ taskId: epicId, botOwnerKey, botChatId }}
        provider={service.provider}
        hears={service.channels + service.threads > 0}
      />
    )),
  );
}

function PlacesOfBot(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: ChatService["provider"];
  readonly hears: boolean;
}): null {
  const { bot, provider, hears } = props;
  const { taskId, botChatId } = bot;
  const { data, refetch } = useBotSetPlacesQuery(bot, provider, null, hears);
  const inTurn = useEpicAgentActivity(taskId).turn.has(botChatId);
  useEffect(() => {
    // The bot gives a place away in a turn of its own, and nothing else says so.
    if (hears && !inTurn) void refetch({ cancelRefetch: false });
  }, [hears, inTurn, refetch]);
  useEffect(() => {
    if (hears && data === undefined) return;
    const rows = hears && data ? [...data.places, ...data.threads] : [];
    setGivenPlaces(
      taskId,
      botChatId,
      provider,
      rows.flatMap((place): GivenPlace[] =>
        place.level === "off" || place.receiverChatId === null
          ? []
          : [{ provider, receiverChatId: place.receiverChatId, place }],
      ),
    );
  }, [botChatId, data, hears, provider, taskId]);
  return null;
}
