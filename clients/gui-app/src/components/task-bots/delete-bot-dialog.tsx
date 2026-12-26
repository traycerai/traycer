import type { ReactNode } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useAgentSubtreeDeleteBlocker } from "@/hooks/epic/use-agent-subtree-delete-blocker";
import { useTaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import { useBotDeleteOffer } from "@/hooks/epic/use-bot-delete-refusal";
import {
  useEpicDeleteAgentSubtree,
  type SubtreeDeleteRecheck,
} from "@/hooks/epic/use-epic-delete-agent-subtree";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { displayTitle } from "@/lib/display-title";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { botDeletePlan } from "@/lib/task-bots/bot-delete-guard";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { beginBotLeaving } from "@/stores/task-bots/bot-leaving-store";

/**
 * Delete bot's confirm: the bot, its threads and the workers started under
 * it or one of its threads go for good, leaves first. Anything working,
 * loading, moving or on a computer that can't take it blocks it, and so does
 * anything that changes the bot's chats while it runs: each delete is checked
 * against the task as it is then, and a delete stopped partway says how far
 * it got.
 */
export function DeleteBotDialog(props: {
  readonly epicId: string;
  readonly bot: ChatProjection;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
  /** The button that opened the confirmation, which closing returns focus to. */
  readonly returnFocusTo: HTMLElement | null;
  /** Called once focus is back on `returnFocusTo` after the confirm closed. */
  readonly onFocusReturnComplete: (() => void) | undefined;
  /** Called when the confirm is presented on screen. */
  readonly onPresent: (() => void) | undefined;
}): ReactNode {
  const { epicId, bot } = props;
  const botName = displayTitle(bot.title, "bot");
  const offer = useBotDeleteOffer(epicId, bot);
  const blockedReason = useAgentSubtreeDeleteBlocker(offer.ids);
  const sandboxGone = useTaskSandboxHost(epicId, bot.hostId).kind === "ended";
  const deletion = useEpicDeleteAgentSubtree();
  const handle = useOpenEpicHandle();
  const error = deletion.mutation.error;
  const shownError =
    error === null
      ? null
      : (reportedSaveFailure(error, error.message)?.message ?? null);
  const confirm = (): void => {
    if (!beginBotLeaving(epicId, bot.id, "delete")) return;
    const confirmed = offer.ids;
    settleDetachedEpicMutation(
      deletion
        .deleteSubtree(bot.id, confirmed, recheckBotDelete(bot.id, confirmed))
        .then(
          (result) => {
            settleBotDelete(
              epicId,
              bot.id,
              handle.store,
              result.deletedIds.has(bot.id),
            );
            if (result.complete) props.onDeleted();
          },
          (error: unknown) => {
            settleBotDelete(epicId, bot.id, handle.store, false);
            throw error;
          },
        ),
      "bot settings",
      "delete bot",
    );
  };
  return (
    <ConfirmDestructiveDialog
      open
      returnFocusTo={props.returnFocusTo}
      onFocusReturnComplete={props.onFocusReturnComplete}
      onPresent={props.onPresent}
      onOpenChange={(open) => {
        if (!open) deletion.mutation.reset();
        props.onOpenChange(open);
      }}
      title={`Delete ${botName}?`}
      description={`${goesWithIt(offer.threads, offer.workers)}${
        sandboxGone
          ? " Its sandbox is already destroyed, so nothing is left to remove there."
          : ""
      } This can't be undone.`}
      cascadeSummary={null}
      actionLabel="Delete"
      isPending={deletion.mutation.isPending}
      blockedReason={offer.refusal ?? blockedReason}
      onConfirm={confirm}
    >
      {shownError === null ? null : (
        <p
          role="alert"
          className="px-5 pb-5 text-ui-sm font-medium text-destructive wrap-anywhere"
          data-testid="delete-bot-failed"
        >
          {shownError}
        </p>
      )}
    </ConfirmDestructiveDialog>
  );
}

/**
 * The bot's own check before each delete: the chats not deleted yet are
 * still exactly the bot's own, each still there and still the viewer's.
 * No bot under another and nothing working are checked for every delete
 * already (`agentSubtreeDeleteBlockedReason`).
 */
function recheckBotDelete(
  botId: string,
  confirmed: readonly string[],
): SubtreeDeleteRecheck {
  return (state, remainingIds) => {
    const plan = botDeletePlan(state, botId);
    if (plan.blocked !== null) return plan.blocked;
    const remaining = new Set(remainingIds);
    // A chat this delete removed can still be listed until its removal lands.
    const done = new Set(confirmed.filter((id) => !remaining.has(id)));
    const planned = plan.ids.filter((id) => !done.has(id));
    if (
      planned.length !== remaining.size ||
      planned.some((id) => !remaining.has(id))
    ) {
      return "Its threads or workers changed. Review them and try again.";
    }
    const notOwn = planned.some(
      (id) =>
        !Object.hasOwn(state.chats.byId, id) ||
        !state.chats.byId[id].ownedByViewer,
    );
    return notOwn ? "Someone else has a chat under this bot." : null;
  };
}

/** What the confirm says goes with the bot, counted. */
function goesWithIt(threads: number, workers: number): string {
  const parts = [
    ...(threads > 0 ? [countOf(threads, "thread")] : []),
    ...(workers > 0 ? [countOf(workers, "worker")] : []),
  ];
  return parts.length === 0
    ? "It is deleted for good. It has no threads or workers."
    : `It is deleted for good, with its ${parts.join(" and ")}.`;
}

function countOf(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}
