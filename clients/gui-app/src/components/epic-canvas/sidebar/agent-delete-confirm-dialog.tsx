import { useId, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { outsideBotOf } from "@/components/chat/outside-bot";
import { givenBackText } from "@/components/task-bots/given-place-text";
import { SidebarDialogMount } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import {
  ConfirmDestructiveDialog,
  type ConfirmDestructiveDialogProps,
} from "@/components/ui/confirm-destructive-dialog";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useRulesReturningToBot } from "@/hooks/bot-connectors/use-rules-returning-to-bot";
import { useEpicDeleteAgentSubtree } from "@/hooks/epic/use-epic-delete-agent-subtree";
import { useAgentSubtreeDeleteBlocker } from "@/hooks/epic/use-agent-subtree-delete-blocker";
import {
  agentSubtreeDeleteIds,
  describeTreeDeleteDisclosure,
  selectNestedAgentsKnown,
} from "@/lib/epic-tree-cascade";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useGivenPlaces } from "@/stores/task-bots/listening-agents-store";

interface AgentDeleteConfirmDialogProps extends ConfirmDestructiveDialogProps {
  readonly nodeId: string;
}

/** Keep mutation hooks and subtree reads off rows whose dialog never opens. */
export function AgentDeleteConfirmDialog(props: AgentDeleteConfirmDialogProps) {
  return (
    <SidebarDialogMount open={props.open}>
      <AgentDeleteConfirmDialogBody {...props} />
    </SidebarDialogMount>
  );
}

/** The question, after what the bot hears again and before the rules it gets back. */
function withReturns(
  goesBack: string | null,
  description: ReactNode,
  returning: string | null,
): ReactNode {
  if (goesBack === null && returning === null) return description;
  return (
    <>
      {goesBack === null ? null : `${goesBack} `}
      {description}
      {returning === null ? null : ` ${returning}`}
    </>
  );
}

function AgentDeleteConfirmDialogBody(props: AgentDeleteConfirmDialogProps) {
  const checkboxId = useId();
  const [includeNestedAgents, setIncludeNestedAgents] = useState(false);
  const [wasOpen, setWasOpen] = useState(props.open);
  const deletion = useEpicDeleteAgentSubtree();
  const handle = useOpenEpicHandle();
  const ids = useEpicStore(
    useShallow((state) =>
      props.open ? agentSubtreeDeleteIds(state.tree, props.nodeId) : [],
    ),
  );
  const blockedReason = useAgentSubtreeDeleteBlocker(ids);
  const { known, description, workers } = useEpicStore(
    useShallow((state) => {
      const known = selectNestedAgentsKnown(state);
      const workers =
        known &&
        ids.length > 1 &&
        chatTitleKindIn(state, props.nodeId) === "thread" &&
        ids.every(
          (id) => id === props.nodeId || chatTitleKindIn(state, id) === "agent",
        );
      return {
        known,
        workers,
        description:
          props.open && includeNestedAgents
            ? describeTreeDeleteDisclosure({
                tree: state.tree,
                kind: workers ? "thread" : "agent",
                nodeIds: [props.nodeId],
                nestedAgentsKnown: known,
                includeNestedAgents: true,
              }).description
            : props.description,
      };
    }),
  );
  const deletedIds = includeNestedAgents ? ids : [props.nodeId];
  const returning = useRulesReturningToBot(
    props.nodeId,
    deletedIds,
    props.open,
  );
  const given = useGivenPlaces(deletedIds);
  const goesBack = useEpicStore((state) => {
    if (given.length === 0) return null;
    const bot = outsideBotOf(state, handle.epicId, props.nodeId);
    return given
      .map((place) => givenBackText(bot?.name ?? "The bot", place))
      .join(" ");
  });
  const pending = props.isPending || deletion.mutation.isPending;
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    setIncludeNestedAgents(false);
  }
  if (
    !pending &&
    includeNestedAgents &&
    (blockedReason !== null || ids.length < 2)
  ) {
    setIncludeNestedAgents(false);
  }
  const cascadeAction =
    ids.length === 2 ? "Delete both" : `Delete all ${ids.length}`;
  const nestedCount = ids.length === 0 ? 0 : ids.length - 1;
  return (
    <ConfirmDestructiveDialog
      {...props}
      onOpenChange={(open) => {
        if (!open) deletion.mutation.reset();
        props.onOpenChange(open);
      }}
      description={withReturns(goesBack, description, returning)}
      actionLabel={includeNestedAgents ? cascadeAction : props.actionLabel}
      isPending={pending}
      blockedReason={
        includeNestedAgents
          ? (blockedReason ?? props.blockedReason)
          : props.blockedReason
      }
      onConfirm={() => {
        if (!includeNestedAgents) {
          props.onConfirm();
          return;
        }
        // A bot this deletes is leaving from here on, so no other delete or
        // archive of it starts while the delete runs.
        const leavingBots = beginBotsDelete(
          handle.epicId,
          handle.store.getState(),
          ids,
        );
        if (leavingBots === null) return;
        settleDetachedEpicMutation(
          (async () => {
            const result = await deletion.deleteSubtree(
              props.nodeId,
              ids,
              null,
            );
            // Per bot: one deleted before the run stopped is still leaving.
            for (const botId of leavingBots) {
              settleBotDelete(
                handle.epicId,
                botId,
                handle.store,
                result.deletedIds.has(botId),
              );
            }
            if (result.complete) props.onOpenChange(false);
          })(),
          "sidebar tree",
          "delete nested agents",
        );
      }}
    >
      <AgentSubtreeDeleteOption
        checkboxId={checkboxId}
        checked={includeNestedAgents}
        known={known}
        workers={workers}
        nestedCount={nestedCount}
        pending={pending}
        blockedReason={blockedReason}
        error={
          deletion.mutation.error === null
            ? null
            : (reportedSaveFailure(
                deletion.mutation.error,
                deletion.mutation.error.message,
              )?.message ?? null)
        }
        onCheckedChange={(checked) => {
          setIncludeNestedAgents(checked);
          deletion.mutation.reset();
        }}
      />
      {props.children}
    </ConfirmDestructiveDialog>
  );
}

function nestedDeleteLabel(
  known: boolean,
  workers: boolean,
  count: number,
): string {
  if (!known) return "Also delete all nested agents";
  if (workers)
    return `Also delete ${count} ${count === 1 ? "worker" : "workers"}`;
  return `Also delete all ${count} nested ${count === 1 ? "agent" : "agents"}`;
}

function AgentSubtreeDeleteOption(props: {
  readonly checkboxId: string;
  readonly checked: boolean;
  readonly known: boolean;
  readonly workers: boolean;
  readonly nestedCount: number;
  readonly pending: boolean;
  readonly blockedReason: string | null;
  readonly error: string | null;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  if (props.known && props.nestedCount === 0 && props.error === null)
    return null;
  return (
    <div className="space-y-2 px-5 pb-5">
      {!props.known || props.nestedCount > 0 ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id={props.checkboxId}
            checked={props.checked}
            disabled={
              !props.known || props.blockedReason !== null || props.pending
            }
            onCheckedChange={(value) => props.onCheckedChange(value === true)}
          />
          <Label htmlFor={props.checkboxId}>
            {nestedDeleteLabel(props.known, props.workers, props.nestedCount)}
          </Label>
        </div>
      ) : null}
      {props.blockedReason !== null ? (
        <p
          className="text-ui-sm text-muted-foreground wrap-anywhere"
          data-testid="agent-subtree-blocked-reason"
        >
          {props.blockedReason}
        </p>
      ) : null}
      {props.error !== null ? (
        <p role="alert" className="text-ui-sm text-destructive wrap-anywhere">
          {props.error}
        </p>
      ) : null}
    </div>
  );
}
