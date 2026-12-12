import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  botDeleteBlock,
  botDeleteBlockReason,
  botDeletePlan,
  keepsBot,
} from "@/lib/task-bots/bot-delete-guard";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  deletingBotIdsOf,
  isBotDeleting,
  useBotDeleteStore,
} from "@/stores/task-bots/bot-delete-store";

/**
 * Why a delete of the chat `chatId` alone would take a bot the task cannot
 * lose (its last, or one with another bot under it), or `null`: the Workers
 * tree's own Delete on a row.
 */
export function useBotRowDeleteReason(
  taskId: string,
  chatId: string,
): string | null {
  const deleting = useBotDeleteStore((state) => state.deleting);
  return useEpicStore((state) => {
    const block = botDeleteBlock(
      state,
      [chatId],
      deletingBotIdsOf(deleting, taskId),
    );
    return block === null ? null : botDeleteBlockReason(block);
  });
}

/**
 * Whether the bot is the task's last: no other bot would be left were it
 * archived or deleted, by the one rule every delete keeps ({@link keepsBot}),
 * so a bot whose delete is running elsewhere does not count.
 */
export function useIsLastBot(taskId: string, botId: string): boolean {
  const deleting = useBotDeleteStore((state) => state.deleting);
  return useEpicStore(
    (state) => !keepsBot(state, [botId], deletingBotIdsOf(deleting, taskId)),
  );
}

/** A bot's settings' Delete bot: what it would take, and why it can't now. */
export interface BotDeleteOffer {
  /** The bot's own chats, each under it before it, the bot last. */
  readonly ids: readonly string[];
  readonly threads: number;
  readonly workers: number;
  readonly refusal: string | null;
}

/**
 * Only the owner deletes a bot, and only when every chat it would take is
 * theirs and plainly the bot's own: the host refuses another person's chat,
 * and the delete goes one chat at a time, so a refusal there would stop it
 * with part of the bot already gone. One delete of a bot runs at a time.
 */
export function useBotDeleteOffer(
  taskId: string,
  bot: ChatProjection,
): BotDeleteOffer {
  const deleting = useBotDeleteStore((state) => state.deleting);
  const offer = useEpicStore(
    useShallow((state) => {
      const plan = botDeletePlan(state, bot.id);
      const block = botDeleteBlock(
        state,
        plan.ids,
        deletingBotIdsOf(deleting, taskId),
      );
      let refusal: string | null = null;
      if (isBotDeleting({ deleting }, taskId, bot.id)) {
        refusal = "It is being deleted.";
      } else if (block !== null) {
        refusal = botDeleteBlockReason(block);
      } else if (!bot.ownedByViewer) {
        refusal = "Only the bot's owner can delete it.";
      } else if (plan.blocked !== null) {
        refusal = plan.blocked;
      } else if (
        !plan.ids.every(
          (id) =>
            Object.hasOwn(state.chats.byId, id) &&
            state.chats.byId[id].ownedByViewer,
        )
      ) {
        refusal = "Someone else has a chat under this bot.";
      }
      return {
        key: plan.ids.join("\n"),
        threads: plan.threads,
        workers: plan.workers,
        refusal,
      };
    }),
  );
  return {
    ids: offer.key.length === 0 ? [] : offer.key.split("\n"),
    threads: offer.threads,
    workers: offer.workers,
    refusal: offer.refusal,
  };
}
