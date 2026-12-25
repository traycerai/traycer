import { useMemo, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, FlatList } from "react-native";
import {
  appendTerminalQuoteToDraft,
  type TerminalQuote,
} from "@/components/chat/quote/append-terminal-quote-to-draft";
import {
  summarizeTaskBots,
  writtenThreadsOnly,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { displayTitle } from "@/lib/display-title";
import type { Chat, ComputerClient, Task } from "../../../client";
import { openTask, type TaskLive } from "../../../live/directory/task";
import { Mascot } from "../../Mascot";
import { CreateRefused } from "../../create/creation";
import { haptic, Row, SkeletonRows, toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { createBot } from "../../task/create";
import { failureText } from "../../task/writes";

interface Recipient {
  chat: Chat;
  thread: boolean;
  /** Its agent can read this terminal: both are on one computer. */
  reaches: boolean;
}

function recipients(live: TaskLive, hostId: string): Recipient[] {
  const unchecked = new Set(live.uncheckedChatIds);
  const writable = (chat: TaskChatRow) =>
    chat.ownedByViewer && !chat.pendingMove && !unchecked.has(chat.id);
  const reaches = (chat: TaskChatRow) =>
    chat.hostId === null || chat.hostId === hostId;
  const bots = writtenThreadsOnly(
    summarizeTaskBots({
      chats: live.rows,
      census: censusOf({
        chatIds: live.rows.map((chat) => chat.id),
        uncheckedChatIds: live.uncheckedChatIds,
      }),
      activity: live.activity,
      needsYou: live.needsYou,
      failures: live.failures,
    }),
  );
  const ordered = live.botOrder
    ? ownBotsInOrder(bots, (bot) => bot.chat.id, live.botOrder)
    : bots;
  return ordered.flatMap((bot) => {
    if (!writable(bot.chat)) return [];
    const reached = reaches(bot.chat);
    const threads = reached
      ? bot.threads
          .map((thread) => thread.chat)
          .filter((chat) => writable(chat) && reaches(chat))
      : [];
    return [
      {
        chat: chatOf(bot.chat, "bot", live.sessionHostId),
        thread: false,
        reaches: reached,
      },
      ...threads.map((chat) => ({
        chat: chatOf(chat, "thread", live.sessionHostId),
        thread: true,
        reaches: true,
      })),
    ];
  });
}
function chatOf(
  row: TaskChatRow,
  kind: "bot" | "thread",
  servingHostId: string,
): Chat {
  return {
    ...(row.hostId !== null &&
      row.hostId !== servingHostId && { remoteHostId: row.hostId }),
    id: row.id,
    title: displayTitle(row.title, kind),
    kind,
    appearance: row.appearance,
    threadOf: row.threadOf,
    parentId: row.parentId,
  };
}

/** Puts terminal text in a chat's message field. Nothing is sent. */
export function SendTo({
  computer,
  task,
  hostId,
  quote,
}: {
  computer: ComputerClient;
  task: Task;
  hostId: string;
  quote: TerminalQuote;
}) {
  const navigator = useNavigator();
  const source = openTask(computer, task.id);
  const live = useSyncExternalStore(source.subscribe, source.get);
  const rows = useMemo(() => recipients(live, hostId), [live, hostId]);
  const [creating, setCreating] = useState(false);
  function send(chat: Chat) {
    appendTerminalQuoteToDraft({ epicId: task.id, chatId: chat.id }, quote);
    navigator.openChat(task, chat, null);
  }
  async function sendToNew() {
    setCreating(true);
    try {
      // On the terminal's computer, or its agent couldn't read the terminal.
      send(await createBot(computer, task, hostId));
    } catch (error) {
      setCreating(false);
      toast({
        tone: "error",
        message:
          error instanceof CreateRefused
            ? error.message
            : failureText(error, "Couldn’t create the bot. Try again."),
      });
    }
  }
  return (
    <FlatList
      data={rows}
      keyExtractor={(item) => item.chat.id}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={
        live.status === "loading" && !rows.length ? (
          <SkeletonRows count={3} />
        ) : undefined
      }
      renderItem={({ item: { chat, thread, reaches } }) => (
        <Row
          title={chat.title}
          subtitle={reaches ? undefined : "On a different host"}
          leading={thread ? undefined : <Mascot chat={chat} />}
          symbol={thread ? "arrow.turn.down.right" : undefined}
          disabled={!reaches}
          onPress={() => {
            haptic("selection");
            send(chat);
          }}
        />
      )}
      ListFooterComponent={
        <Row
          title="New bot"
          symbol="plus"
          tone="accent"
          disabled={creating}
          trailing={creating ? <ActivityIndicator /> : undefined}
          onPress={() => void sendToNew()}
        />
      }
    />
  );
}
