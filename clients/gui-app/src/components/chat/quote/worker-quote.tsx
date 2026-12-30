import { owningBotId } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  currentTaskBot,
  taskChatMention,
} from "@/components/task-bots/message-bot-about-chat";
import { personCanWriteIn } from "@/components/task-bots/recipients";
import { openBotTab } from "@/components/task-bots/task-panel/task-panel-open";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import { displayTitle } from "@/lib/display-title";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  appendBlocksToChatDraft,
  buildQuoteBlockquote,
} from "./append-quote-to-draft";
import type { QuoteDestination } from "./quote-sink-context";
import { clearBrowserSelection } from "./quote-snapshot-into-draft";

/** A selection belongs only to the worker's own bot, even under a thread.
 * Never substitute the next available bot if that one disappears. */
export function workerQuoteDestination(
  handle: OpenEpicStoreHandle,
  sessionHostId: string,
  workerId: string,
  workerHostId: string,
): QuoteDestination | null {
  const readBot = () => {
    const state = handle.store.getState();
    const worker = chatRow(state.chats.byId, workerId);
    if (!worker || (worker.hostId ?? sessionHostId) !== workerHostId)
      return null;
    const id = owningBotId(state.chats.byId, workerId, taskChatCensus(state));
    if (id === null || id === workerId) return null;
    const bot = currentTaskBot(state, id);
    return bot && personCanWriteIn(state, bot, sessionHostId) ? bot : null;
  };
  const target = readBot();
  if (!target) return null;
  return {
    label: `Quote in ${displayTitle(target.title, "bot")}`,
    icon: (
      <BotMascot
        chatId={target.id}
        appearance={target.appearance ?? null}
        taskId={handle.epicId}
        size="xs"
      />
    ),
    place: ({ epicId }, snapshot) => {
      const bot = readBot();
      if (epicId === null || bot?.id !== target.id) return false;
      const mention = taskChatMention(
        handle.store.getState(),
        epicId,
        workerId,
      );
      if (!mention) return false;
      appendBlocksToChatDraft({ epicId, chatId: bot.id }, [
        buildQuoteBlockquote(snapshot),
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: mentionAttrsFromAttachment(mention) },
            { type: "text", text: " " },
          ],
        },
      ]);
      clearBrowserSelection();
      openBotTab(epicId, bot, sessionHostId, null);
      return true;
    },
  };
}
