import { useMemo } from "react";
import type { NoGitWorktreesAction } from "@/components/epic-canvas/git-diff/empty-states/no-git-worktrees-action";
import { requestAddFolder } from "@/stores/task-bots/add-folder-request-store";
import type { TaskBotSummary } from "./task-bots-model";
import { openBotTab } from "./task-panel-open";

/**
 * The message box's Add folder, run in the chat of the bot in front (else the
 * most recent one), which opens: the folder joins that bot's folders as one
 * added from its box would. None when no bot of the person's can take it.
 */
export function useAddFolderAction(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): NoGitWorktreesAction | null {
  const { epicId, sessionHostId } = props;
  const ownBots = props.bots.filter((bot) => bot.chat.ownedByViewer);
  const bot =
    ownBots.find((candidate) => candidate.chat.id === props.frontBotId) ??
    ownBots.at(0) ??
    null;
  return useMemo(() => {
    if (bot === null) return null;
    return {
      onAddFolder: () => {
        requestAddFolder(bot.chat.id, Date.now());
        openBotTab(epicId, bot.chat, sessionHostId);
      },
      // The box takes no folder while its bot, a thread of it or a worker
      // under them works, in a turn or in the background; Needs you or
      // Failed alone leaves it free.
      disabledReason:
        bot.groupActivity === "idle" ? null : "Wait for the bot to finish",
    };
  }, [bot, epicId, sessionHostId]);
}
