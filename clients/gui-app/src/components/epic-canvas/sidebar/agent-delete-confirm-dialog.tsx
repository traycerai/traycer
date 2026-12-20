import { useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SidebarDialogMount } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import {
  ConfirmDestructiveDialog,
  type ConfirmDestructiveDialogProps,
} from "@/components/ui/confirm-destructive-dialog";
import { useEpicStore } from "@/hooks/use-epic-store";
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

interface AgentDeleteConfirmDialogProps extends ConfirmDestructiveDialogProps {
  readonly nodeId: string;
}

type AgentDeleteChoice = "single" | "group" | "group-interrupted";

function currentDeleteChoice({
  choice,
  partial,
  pending,
  blockedReason,
  groupSize,
}: {
  readonly choice: AgentDeleteChoice;
  readonly partial: boolean;
  readonly pending: boolean;
  readonly blockedReason: string | null;
  readonly groupSize: number;
}): AgentDeleteChoice {
  // Losing coverage must not turn a group confirmation into a single delete.
  if (partial && choice === "group") return "group-interrupted";
  if (
    !pending &&
    choice === "group" &&
    (blockedReason !== null || groupSize < 2)
  )
    return "single";
  return choice;
}

/** Keep mutation hooks and subtree reads off rows whose dialog never opens. */
export function AgentDeleteConfirmDialog(props: AgentDeleteConfirmDialogProps) {
  return (
    <SidebarDialogMount open={props.open}>
      <AgentDeleteConfirmDialogBody {...props} />
    </SidebarDialogMount>
  );
}

function AgentDeleteConfirmDialogBody(props: AgentDeleteConfirmDialogProps) {
  const checkboxId = useId();
  const [choice, setChoice] = useState<AgentDeleteChoice>("single");
  const includeNestedAgents = choice !== "single";
  const [wasOpen, setWasOpen] = useState(props.open);
  const deletion = useEpicDeleteAgentSubtree();
  const handle = useOpenEpicHandle();
  const ids = useEpicStore(
    useShallow((state) =>
      props.open ? agentSubtreeDeleteIds(state.tree, props.nodeId) : [],
    ),
  );
  const blockedReason = useAgentSubtreeDeleteBlocker(ids);
  const { partial, known, description } = useEpicStore(
    useShallow((state) => {
      const known = selectNestedAgentsKnown(state);
      return {
        partial: state.chatListCoverage !== "whole",
        known,
        description:
          props.open && includeNestedAgents
            ? describeTreeDeleteDisclosure({
                tree: state.tree,
                kind: "agent",
                nodeIds: [props.nodeId],
                nestedAgentsKnown: known,
                includeNestedAgents: true,
              }).description
            : props.description,
      };
    }),
  );
  const pending = props.isPending || deletion.mutation.isPending;
  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    setChoice("single");
  } else {
    const currentChoice = currentDeleteChoice({
      choice,
      partial,
      pending,
      blockedReason,
      groupSize: ids.length,
    });
    if (currentChoice !== choice) setChoice(currentChoice);
  }
  const nestedCount = ids.length === 0 ? 0 : ids.length - 1;
  const groupBlock =
    blockedReason ??
    (choice === "group-interrupted" && nestedCount === 0
      ? "The nested agents changed. Review the updated count and try again."
      : null);
  return (
    <ConfirmDestructiveDialog
      {...props}
      onOpenChange={(open) => {
        if (!open) deletion.mutation.reset();
        props.onOpenChange(open);
      }}
      description={description}
      actionLabel={
        includeNestedAgents ? `Delete ${ids.length} agents` : props.actionLabel
      }
      isPending={pending}
      blockedReason={
        includeNestedAgents
          ? (groupBlock ?? props.blockedReason)
          : props.blockedReason
      }
      onConfirm={() => {
        if (!includeNestedAgents) {
          props.onConfirm();
          return;
        }
        if (
          !selectNestedAgentsKnown(handle.store.getState()) ||
          ids.length < 2
        ) {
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
        canDeselect={choice === "group-interrupted"}
        known={known}
        nestedCount={nestedCount}
        pending={pending}
        blockedReason={groupBlock}
        error={
          deletion.mutation.error === null
            ? null
            : (reportedSaveFailure(
                deletion.mutation.error,
                deletion.mutation.error.message,
              )?.message ?? null)
        }
        onCheckedChange={(checked) => {
          setChoice(checked ? "group" : "single");
          deletion.mutation.reset();
        }}
      />
      {props.children}
    </ConfirmDestructiveDialog>
  );
}

interface AgentSubtreeDeleteOptionProps {
  readonly checkboxId: string;
  readonly checked: boolean;
  readonly canDeselect: boolean;
  readonly known: boolean;
  readonly nestedCount: number;
  readonly pending: boolean;
  readonly blockedReason: string | null;
  readonly error: string | null;
  readonly onCheckedChange: (checked: boolean) => void;
}

function AgentSubtreeDeleteOption({
  error,
  ...checkbox
}: AgentSubtreeDeleteOptionProps) {
  const showCheckbox =
    !checkbox.known || checkbox.nestedCount > 0 || checkbox.canDeselect;
  if (!showCheckbox && error === null) return null;
  return (
    <div className="space-y-2 px-5 pb-5">
      {showCheckbox ? <AgentSubtreeDeleteCheckbox {...checkbox} /> : null}
      {checkbox.blockedReason !== null ? (
        <p
          className="text-ui-sm text-muted-foreground wrap-anywhere"
          data-testid="agent-subtree-blocked-reason"
        >
          {checkbox.blockedReason}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-ui-sm text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function AgentSubtreeDeleteCheckbox({
  checkboxId,
  checked,
  canDeselect,
  known,
  nestedCount,
  pending,
  blockedReason,
  onCheckedChange,
}: Omit<AgentSubtreeDeleteOptionProps, "error">) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={checkboxId}
        checked={checked}
        disabled={
          pending || (!canDeselect && (!known || blockedReason !== null))
        }
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <Label htmlFor={checkboxId}>
        {known && nestedCount > 0
          ? `Also delete all ${nestedCount} nested ${nestedCount === 1 ? "agent" : "agents"}`
          : "Also delete all nested agents"}
      </Label>
    </div>
  );
}
