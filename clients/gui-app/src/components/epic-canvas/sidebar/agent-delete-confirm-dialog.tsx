import { useId, useMemo, useState, type ReactNode } from "react";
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
import { useWholeChatListConfirmation } from "@/hooks/chats/use-whole-chat-list-confirmation";
import { useSurfacePinFleet } from "@/hooks/host/use-surface-host-pin";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import {
  recheckThreadDelete,
  threadDeleteMembers,
  threadDeleteMode,
} from "@/lib/epics/thread-delete";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useRulesReturningToBot } from "@/hooks/bot-connectors/use-rules-returning-to-bot";
import { useEpicDeleteAgentSubtree } from "@/hooks/epic/use-epic-delete-agent-subtree";
import { useAgentSubtreeDeleteBlocker } from "@/hooks/epic/use-agent-subtree-delete-blocker";
import { describeTreeDeleteDisclosure } from "@/lib/epic-tree-cascade";
import { NESTED_AGENTS_LOADING } from "@/lib/epics/agent-subtree-delete";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useGivenPlaces } from "@/stores/task-bots/listening-agents-store";

interface AgentDeleteConfirmDialogProps extends Omit<
  ConfirmDestructiveDialogProps,
  "description" | "cascadeSummary" | "cascadeNestedUnder"
> {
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

/** The row `threadDeleteMode` admits as a root: a thread, or else a worker. */
function rootWithWorkers(
  state: OpenEpicState,
  nodeId: string,
): "thread" | "worker" {
  return chatTitleKindIn(state, nodeId) === "agent" ? "worker" : "thread";
}

function useThreadDeletePlan(
  { nodeId, open, blockedReason: rootBlock }: AgentDeleteConfirmDialogProps,
  checked: boolean,
) {
  const fleet = useSurfacePinFleet();
  const confirmed = useEpicStore(
    useShallow((state) =>
      open ? threadDeleteMembers(state, nodeId) : new Map<string, string>(),
    ),
  );
  const ids = useMemo(() => [...confirmed.keys()], [confirmed]);
  const mode = useEpicStore((state) =>
    threadDeleteMode(state, nodeId, ids, fleet),
  );
  const canChoose = mode === "choice";
  const includeNestedAgents = mode === "workers" || (canChoose && checked);
  const blockedReason = useAgentSubtreeDeleteBlocker(ids);
  const rootKind = useEpicStore((state) => rootWithWorkers(state, nodeId));
  const description = useEpicStore((state) =>
    open && mode !== "loading"
      ? describeTreeDeleteDisclosure({
          tree: state.tree,
          kind: mode === "workers" ? rootKind : "agent",
          nodeIds: [nodeId],
          nestedAgentsKnown: true,
          includeNestedAgents,
        }).description
      : null,
  );
  const confirmBlock =
    includeNestedAgents || mode === "loading"
      ? (blockedReason ?? rootBlock)
      : rootBlock;
  return {
    actionBlock:
      confirmBlock ?? (mode === "loading" ? NESTED_AGENTS_LOADING : null),
    confirmed,
    ids,
    mode,
    canChoose,
    includeNestedAgents,
    blockedReason,
    description,
    rootKind,
  };
}

function AgentDeleteConfirmDialogBody(props: AgentDeleteConfirmDialogProps) {
  const checkboxId = useId();
  const [checked, setChecked] = useState(false);
  const deletion = useEpicDeleteAgentSubtree();
  const handle = useOpenEpicHandle();
  const { ready: inventoryReady, canConfirm } = useWholeChatListConfirmation(
    props.open,
  );
  const {
    actionBlock,
    confirmed,
    ids,
    mode,
    canChoose,
    includeNestedAgents,
    blockedReason,
    description,
    rootKind,
  } = useThreadDeletePlan(props, checked);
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
  if (!pending && checked && (!canChoose || blockedReason !== null)) {
    setChecked(false);
  }
  const cascadeAction =
    ids.length === 2 ? "Delete both" : `Delete all ${ids.length}`;
  const question = {
    description: withReturns(goesBack, description, returning),
    actionLabel: includeNestedAgents ? cascadeAction : props.actionLabel,
    actionKey: JSON.stringify([mode, includeNestedAgents, ...confirmed]),
    actionBlock: inventoryReady ? actionBlock : NESTED_AGENTS_LOADING,
    checked,
    nestedCount: canChoose ? ids.length - 1 : 0,
    optionBlock: canChoose ? blockedReason : null,
  };
  // The registry or tree can change while a host answers. Keep showing
  // what was sent, but let the next attempt use the live plan.
  const [pressed, setPressed] = useState<typeof question | null>(null);
  const shown = pending && pressed !== null ? pressed : question;
  return (
    <ConfirmDestructiveDialog
      {...props}
      onOpenChange={(open) => {
        if (!open) deletion.mutation.reset();
        props.onOpenChange(open);
      }}
      description={shown.description}
      actionLabel={shown.actionLabel}
      isPending={pending}
      cascadeSummary={null}
      actionKey={shown.actionKey}
      blockedReason={shown.actionBlock}
      onConfirm={() => {
        if (!canConfirm()) return;
        setPressed(question);
        const recheck = recheckThreadDelete(props.nodeId, confirmed, rootKind);
        if (!includeNestedAgents) {
          const now = handle.store.getState();
          if (
            recheck(now, ids) !== null ||
            threadDeleteMode(now, props.nodeId, ids, readSurfacePinFleet()) !==
              mode
          )
            return;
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
              recheck,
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
        checked={shown.checked}
        nestedCount={shown.nestedCount}
        pending={pending}
        blockedReason={shown.optionBlock}
        error={deletion.mutation.error}
        onCheckedChange={(value) => {
          setChecked(value);
          deletion.mutation.reset();
        }}
      />
      {props.children}
    </ConfirmDestructiveDialog>
  );
}

function AgentSubtreeDeleteOption(props: {
  readonly checkboxId: string;
  readonly checked: boolean;
  readonly nestedCount: number;
  readonly pending: boolean;
  readonly blockedReason: string | null;
  readonly error: Error | null;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const error =
    props.error === null
      ? null
      : (reportedSaveFailure(props.error, props.error.message)?.message ??
        null);
  if (props.nestedCount === 0 && error === null) return null;
  return (
    <div className="space-y-2 px-5 pb-5">
      {props.nestedCount > 0 ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id={props.checkboxId}
            checked={props.checked}
            disabled={props.blockedReason !== null || props.pending}
            onCheckedChange={(value) => props.onCheckedChange(value === true)}
          />
          <Label htmlFor={props.checkboxId}>
            {`Also delete all ${props.nestedCount} nested ${props.nestedCount === 1 ? "agent" : "agents"}`}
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
      {error !== null ? (
        <p role="alert" className="text-ui-sm text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
    </div>
  );
}
