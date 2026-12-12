import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useAgentSubtreeDeleteBlocker } from "@/hooks/epic/use-agent-subtree-delete-blocker";
import { useEpicDeleteAgentSubtree } from "@/hooks/epic/use-epic-delete-agent-subtree";
import { useEpicStore } from "@/hooks/use-epic-store";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { displayTitle } from "@/lib/display-title";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { agentSubtreeDeleteIds } from "@/lib/epic-tree-cascade";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Why a task's last bot is neither archived nor deleted. */
export const LAST_BOT_REASON = "A task needs at least one bot.";

/**
 * Why the bot cannot be deleted by this viewer, or `null` when it can. Only
 * the owner deletes a bot, and only when every chat under it is theirs too:
 * the host refuses another person's chat, and the delete goes one chat at a
 * time, so a refusal there would stop it with part of the bot already gone.
 */
export function useBotDeleteRefusal(
  bot: ChatProjection,
  last: boolean,
): string | null {
  const members = useEpicStore((state) => {
    const ids = agentSubtreeDeleteIds(state.tree, bot.id);
    // The bot is its own subtree's last id; with no tree row yet there is
    // nothing the delete could name.
    if (ids.length === 0) return "loading";
    return ids.every(
      (id) =>
        Object.hasOwn(state.chats.byId, id) &&
        state.chats.byId[id].ownedByViewer,
    )
      ? "own"
      : "shared";
  });
  if (last) return LAST_BOT_REASON;
  if (!bot.ownedByViewer) return "Only the bot's owner can delete it.";
  if (members === "loading") return "It is still loading.";
  if (members === "shared") return "Someone else has a chat under this bot.";
  return null;
}

/**
 * Delete bot's confirm: the bot, its threads and the workers started under
 * it or one of its threads go for good, leaves first. Anything working,
 * loading or on an offline computer blocks it; a delete stopped partway says
 * how far it got.
 */
export function DeleteBotDialog(props: {
  readonly bot: ChatProjection;
  readonly last: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
}): ReactNode {
  const { bot } = props;
  const botName = displayTitle(bot.title, "bot");
  const ids = useEpicStore(
    useShallow((state) => agentSubtreeDeleteIds(state.tree, bot.id)),
  );
  const threads = useEpicStore(
    (state) =>
      ids.filter((id) => {
        if (id === bot.id || !Object.hasOwn(state.chats.byId, id)) {
          return false;
        }
        const chat = state.chats.byId[id];
        return chat.threadOf === bot.id || chat.chatKind === "thread";
      }).length,
  );
  const workers = Math.max(0, ids.length - 1 - threads);
  const refusal = useBotDeleteRefusal(bot, props.last);
  const blockedReason = useAgentSubtreeDeleteBlocker(ids);
  const deletion = useEpicDeleteAgentSubtree();
  const error = deletion.mutation.error;
  const shownError =
    error === null
      ? null
      : (reportedSaveFailure(error, error.message)?.message ?? null);
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) deletion.mutation.reset();
        props.onOpenChange(open);
      }}
      title={`Delete ${botName}?`}
      description={
        threads + workers > 0
          ? "It is deleted for good, with everything that belongs to it:"
          : "It is deleted for good. It has no threads or workers."
      }
      cascadeSummary={null}
      actionLabel="Delete"
      isPending={deletion.mutation.isPending}
      blockedReason={refusal ?? blockedReason}
      onConfirm={() => {
        settleDetachedEpicMutation(
          deletion.deleteSubtree(bot.id, ids).then((deleted) => {
            if (deleted) props.onDeleted();
          }),
          "bot settings",
          "delete bot",
        );
      }}
    >
      <div className="flex flex-col gap-3 px-5 pb-5 text-ui-sm text-muted-foreground">
        {threads + workers > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-foreground">
            {threads > 0 ? <li>{countOf(threads, "thread")}</li> : null}
            {workers > 0 ? (
              <li>{`${countOf(workers, "worker")} it started`}</li>
            ) : null}
          </ul>
        ) : null}
        <p>This can't be undone.</p>
        {shownError === null ? null : (
          <p
            role="alert"
            className="font-medium text-destructive wrap-anywhere"
            data-testid="delete-bot-failed"
          >
            {shownError}
          </p>
        )}
      </div>
    </ConfirmDestructiveDialog>
  );
}

function countOf(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}
