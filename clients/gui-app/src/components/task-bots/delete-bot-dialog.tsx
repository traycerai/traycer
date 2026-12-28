import type { ReactNode } from "react";
import { toast } from "sonner";
import {
  BotGroupLine,
  BotRulesList,
  DontAskAgain,
} from "@/components/task-bots/bot-rules-list";
import { ConfirmUnasked } from "@/components/task-bots/confirm-unasked";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { DialogDescription } from "@/components/ui/dialog";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import {
  awaitsBotRules,
  useBotInUseQuery,
} from "@/hooks/bot-connectors/use-bot-in-use";
import { useBotRulesListChoice } from "@/hooks/bot-connectors/use-bot-rules-list-choice";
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
import { staysInTelegram } from "@/lib/task-bots/bot-rules-copy";
import { beginBotLeaving } from "@/stores/task-bots/bot-leaving-store";
import type { UnaskedBotLeave } from "@/stores/task-bots/unasked-bot-leave-store";

/**
 * Delete bot's confirm: the bot, its threads and the workers started under
 * it or one of its threads go for good, leaves first. Anything working,
 * loading, moving or on a computer that can't take it blocks it, and so does
 * anything that changes the bot's chats while it runs: each delete is checked
 * against the task as it is then, and a delete stopped partway says how far
 * it got. Everything a service keeps in the bot goes with it. With `unasked`
 * it draws no window and deletes once what stays elsewhere is read; that, and
 * what blocks or stops it, is then a toast.
 */
export function DeleteBotDialog(props: {
  readonly epicId: string;
  readonly bot: ChatProjection;
  readonly unasked: UnaskedBotLeave | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
  /** The button that opened the confirmation, which closing returns focus to. */
  readonly returnFocusTo: HTMLElement | null;
  /** Called once focus is back on `returnFocusTo` after the confirm closed. */
  readonly onFocusReturnComplete: (() => void) | undefined;
  /** Called when the confirm is presented on screen. */
  readonly onPresent: (() => void) | undefined;
}): ReactNode {
  const { epicId, bot, unasked } = props;
  const botName = displayTitle(bot.title, "bot");
  const offer = useBotDeleteOffer(epicId, bot);
  const blockedReason = useAgentSubtreeDeleteBlocker(offer.ids);
  const sandboxGone = useTaskSandboxHost(epicId, bot.hostId).kind === "ended";
  const deletion = useEpicDeleteAgentSubtree();
  const botKey = connectorBotKeyOf(epicId, bot);
  const inUse = useBotInUseQuery(botKey, true);
  const rules = inUse.data ?? [];
  const listChoice = useBotRulesListChoice("delete");
  const handle = useOpenEpicHandle();
  const error = deletion.mutation.error;
  const shownError = error === null ? null : failureText(error);
  const refusal = offer.refusal ?? blockedReason;
  const notDeleted = `Couldn't delete ${botName}. Try again.`;
  const confirm = (): void => {
    if (!beginBotLeaving(epicId, bot.id, "delete")) {
      if (unasked !== null)
        tell(`${botName} is already being deleted or archived.`);
      return;
    }
    listChoice.keep();
    const confirmed = offer.ids;
    const stays = staysInTelegram(rules);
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
            if (result.complete) {
              props.onDeleted();
              if (unasked !== null) stays.forEach((line) => toast(line));
            } else if (unasked !== null) {
              tell(result.error === null ? null : failureText(result.error));
            }
          },
          (error: unknown) => {
            settleBotDelete(epicId, bot.id, handle.store, false);
            if (unasked !== null) tell(notDeleted);
            throw error;
          },
        ),
      "bot settings",
      "delete bot",
    );
  };
  const tell = (failure: string | null): void => {
    if (failure !== null) toast.error(failure);
    props.onOpenChange(false);
  };
  if (unasked !== null)
    return (
      <ConfirmUnasked
        leave={unasked}
        ready={
          refusal !== null ||
          botKey === null ||
          inUse.isSuccess ||
          inUse.isError
        }
        onConfirm={() => {
          if (refusal === null) confirm();
          else tell(refusal);
        }}
        onExpired={() => tell(notDeleted)}
      />
    );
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
      description={null}
      asksInLists
      cascadeSummary={null}
      actionLabel="Delete"
      isPending={deletion.mutation.isPending}
      // No sentence while what goes with the bot is still being read.
      blockedReason={refusal ?? (awaitsBotRules(inUse) ? "" : null)}
      onConfirm={confirm}
    >
      <div className="flex min-w-0 flex-col gap-2.5 px-5 pt-1.5 pb-5 text-ui-sm">
        <div className="flex items-center justify-between gap-2.5">
          <span className="text-muted-foreground">Chats and their history</span>
          <span>Deleted</span>
        </div>
        <BotGroupLine
          label="Deleted with it"
          threads={offer.threads}
          workers={offer.workers}
        />
        <BotRulesList bot={botKey} rules={rules} />
        <div className="flex items-center justify-between gap-2.5">
          <span className="text-muted-foreground">Shared connection</span>
          <span>Stays</span>
        </div>
        {inUse.isError ? (
          <p className="text-muted-foreground">Its triggers are deleted too.</p>
        ) : null}
        <DialogDescription>
          {sandboxGone
            ? "Its sandbox is already destroyed, so nothing is left to remove there. "
            : null}
          This can&apos;t be undone.
        </DialogDescription>
        <DontAskAgain
          choice={listChoice}
          disabled={deletion.mutation.isPending}
        />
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

/** What the person is told of a delete that failed, if anything. */
function failureText(error: Error): string | null {
  return reportedSaveFailure(error, error.message)?.message ?? null;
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
