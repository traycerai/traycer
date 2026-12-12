import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  appendMentionToDraftContent,
  draftEndSelection,
} from "@/components/task-bots/message-bot-about-chat";
import {
  botOfferable,
  botSessionTakesMessage,
  botTileRef,
  currentOwnBot,
  presentedBotSession,
  presentedBotTile,
} from "@/components/task-bots/message-bot-reach";
import { openInBotsPane } from "@/lib/bots-in-tasks/open-task-pane";
import { requestChatComposerFocus } from "@/lib/composer/chat-composer-focus-request";
import {
  getChatSessionRegistry,
  subscribeTileSessionSelections,
} from "@/lib/registries/chat-session-registry";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";

/**
 * How a "Message <bot>" press ended: the chip is in the bot's message box,
 * the box that opened does not take a person's message here, or the person
 * moved on before it showed.
 */
export type MessageBotOutcome = "written" | "refused" | "cancelled";

/**
 * How long a press waits for the bot's tab to show which session its message
 * box writes through. A tab that has not said by then is not written to.
 */
export const MESSAGE_BOT_WAIT_MS = 5000;

/**
 * Opens the task's bot `botId` and adds `mention` to the end of its message
 * box, with the caret after it and the box focused once it shows. What was
 * typed there stays; a draft that already ends with the same chip is left as
 * it is. Nothing is sent.
 *
 * The write is gated by the tab the task then shows for the bot: only once
 * that tab's chat binding has recorded the session it selected, and only when
 * that session's message box takes a person's message by the chat tile's own
 * reads. A tab that is a published copy, or whose session does not take it,
 * gets nothing (`refused`); so does one that has not said within
 * {@link MESSAGE_BOT_WAIT_MS}. The person's next key or press anywhere before
 * then ends the wait with nothing written (`cancelled`). The bot is read as
 * it is at each step, so one archived, moved or no longer the person's is not
 * written to.
 *
 * `onSettled` is called once, perhaps before this returns. The returned
 * function ends the wait early with nothing written and no call.
 */
export function messageBotWithMention(input: {
  readonly taskId: string;
  readonly botId: string;
  readonly sessionHostId: string;
  readonly mention: JsonContent;
  readonly onSettled: (outcome: MessageBotOutcome) => void;
}): () => void {
  const { taskId, botId, sessionHostId, mention } = input;
  const opened = currentOwnBot(taskId, botId);
  if (opened === null || !botOfferable(taskId, botId, sessionHostId)) {
    input.onSettled("refused");
    return () => undefined;
  }
  openInBotsPane(taskId, botTileRef(taskId, opened, sessionHostId));

  let settled = false;
  const watches: Array<() => void> = [];
  const end = (): void => {
    settled = true;
    for (const unwatch of watches) unwatch();
    watches.length = 0;
  };
  const settle = (outcome: MessageBotOutcome): void => {
    if (settled) return;
    end();
    input.onSettled(outcome);
  };
  const check = (): void => {
    if (settled) return;
    const bot = currentOwnBot(taskId, botId);
    if (bot === null) {
      settle("refused");
      return;
    }
    const tile = presentedBotTile(taskId, bot, sessionHostId);
    if (tile === null) return;
    if (isPublishedChatTileRef(tile.ref)) {
      settle("refused");
      return;
    }
    const session = presentedBotSession(
      taskId,
      bot,
      sessionHostId,
      tile.instanceId,
    );
    if (session === null) return;
    if (!botSessionTakesMessage(taskId, bot, sessionHostId, session)) {
      settle("refused");
      return;
    }
    const address = { epicId: taskId, chatId: bot.id };
    const next = appendMentionToDraftContent(
      readComposerDraftSnapshot(address).content,
      mention,
    );
    if (next !== null) {
      // The caret is stored at the end, so an editor that mounts with this
      // draft starts after the chip even where nothing focuses it.
      useComposerDraftStore
        .getState()
        .replaceDraft(address, next, draftEndSelection(next));
    }
    requestChatComposerFocus(address);
    settle("written");
  };

  const personMovedOn = (): void => {
    settle("cancelled");
  };
  window.addEventListener("pointerdown", personMovedOn, true);
  window.addEventListener("keydown", personMovedOn, true);
  watches.push(() => {
    window.removeEventListener("pointerdown", personMovedOn, true);
    window.removeEventListener("keydown", personMovedOn, true);
  });
  const timer = window.setTimeout(() => {
    settle("refused");
  }, MESSAGE_BOT_WAIT_MS);
  watches.push(() => {
    window.clearTimeout(timer);
  });
  watches.push(subscribeTileSessionSelections(check));
  watches.push(getChatSessionRegistry().subscribe(check));
  watches.push(
    useEpicCanvasStore.subscribe((now, before) => {
      if (now.canvasByTabId !== before.canvasByTabId) check();
    }),
  );
  check();
  return end;
}
