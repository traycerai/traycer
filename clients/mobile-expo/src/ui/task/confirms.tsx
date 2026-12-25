import { useState } from "react";
import {
  botPrivacyCounts,
  makeBotPrivateDescription,
} from "@/lib/chats/chat-privacy-hierarchy";
import { displayTitle } from "@/lib/display-title";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import type { ComputerClient } from "../../client";
import { Group, Row } from "../shell/rows";
import { toast } from "../shell/toast";
import {
  archiveBot,
  archivePlan,
  archiveWords,
  deletePlan,
  deleteTree,
  deleteWords,
} from "./groups";
import { refreshTask, useTaskLive, withTask, type TaskLive } from "./live";
import { Confirm } from "./sheets";
import { makeThreadABot, setChatShared } from "./writes";

interface Props {
  computer: ComputerClient;
  taskId: string;
  chatId: string;
  /** Leaves the chat, where it is the one on screen. */
  onGone: (chatIds: readonly string[]) => void;
}

const GONE = "It is no longer in this task.";

function chatIn(live: TaskLive, chatId: string): TaskChatRow | null {
  return live.rows.find((chat) => chat.id === chatId) ?? null;
}

export function ConfirmArchiveBot({ computer, taskId, chatId, onGone }: Props) {
  const { live } = useTaskLive(computer, taskId);
  const bot = chatIn(live, chatId);
  const plan = bot && archivePlan(live, bot);
  return (
    <Confirm
      title={`Archive ${plan?.bot.name ?? "this bot"}?`}
      body={plan ? archiveWords(plan) : GONE}
      action={plan?.busy.length ? "Stop and archive" : "Archive"}
      destructive={!!plan?.busy.length}
      refused={plan ? plan.refused : GONE}
      failure="Couldn’t archive it. Try again."
      run={async () => {
        if (!plan) return;
        await withTask(computer, taskId, (task) =>
          archiveBot(computer, taskId, plan, (ids, within) =>
            task.until(
              ({ activity }) => ids.every((id) => !activity.working.has(id)),
              within,
            ),
          ),
        );
        onGone(
          [plan.bot, ...plan.threads, ...plan.workers].map((chat) => chat.id),
        );
      }}
    />
  );
}

export function ConfirmDelete({ computer, taskId, chatId, onGone }: Props) {
  const { live } = useTaskLive(computer, taskId);
  const [nested, setNested] = useState(false);
  const chat = chatIn(live, chatId);
  const plan = chat && deletePlan(live, chat, nested);
  const under = chat ? deletePlan(live, chat, false).kept : 0;
  return (
    <Confirm
      title={`Delete ${chat ? `“${displayTitle(chat.title, "chat")}”` : "this chat"}?`}
      body={plan ? deleteWords(plan) : GONE}
      action="Delete"
      destructive
      refused={plan ? plan.refused : GONE}
      failure="Couldn’t delete it. Try again."
      run={async () => {
        if (!plan || !chat) return;
        await withTask(computer, taskId, (task) =>
          deleteTree(computer, taskId, chat, plan, nested, task.current),
        );
        onGone(plan.chats.map((row) => row.id));
      }}
    >
      {under > 0 && (
        <Group style={{ paddingHorizontal: 0 }}>
          <Row
            title={
              under === 1
                ? "Also delete the chat under it"
                : `Also delete all ${under} chats under it`
            }
            toggle={{ on: nested, onChange: setNested }}
          />
        </Group>
      )}
    </Confirm>
  );
}

export function ConfirmMakeBot({
  computer,
  taskId,
  chatId,
}: Omit<Props, "onGone">) {
  const { live } = useTaskLive(computer, taskId);
  const thread = chatIn(live, chatId);
  return (
    <Confirm
      title={`Make “${displayTitle(thread?.title ?? "", "thread")}” a bot?`}
      body="This thread will become an independent bot. Its nested threads will stay with it. You can’t turn it back into a thread."
      action="Make bot"
      destructive={false}
      refused={thread ? null : GONE}
      failure="This thread could not become a bot."
      run={async () => {
        if (!thread) return;
        await makeThreadABot(computer, {
          taskId,
          chatId,
          hostId: thread.hostId,
        });
        refreshTask(computer, taskId);
        toast({ message: "It is now a bot.", tone: "success" });
      }}
    />
  );
}

/** Asked only when chats under the bot become private with it. */
export function ConfirmPrivate({
  computer,
  taskId,
  chatId,
}: Omit<Props, "onGone">) {
  const { live } = useTaskLive(computer, taskId);
  const bot = chatIn(live, chatId);
  const { becomingPrivate } = privacyOf(live, chatId);
  return (
    <Confirm
      title={`Make ${displayTitle(bot?.title ?? "", "bot")} private?`}
      body={makeBotPrivateDescription(becomingPrivate)}
      action="Make private"
      destructive={false}
      refused={bot ? null : GONE}
      failure="Couldn’t update sharing."
      run={async () => {
        await setChatShared(computer, taskId, chatId, false);
        refreshTask(computer, taskId);
      }}
    />
  );
}

export function privacyOf(live: TaskLive, botId: string) {
  return botPrivacyCounts(
    botId,
    new Map(
      live.cloudChats
        .filter((chat) => chat.isOwnedByViewer)
        .map((chat) => [chat.identity.chatId, chat]),
    ),
  );
}
