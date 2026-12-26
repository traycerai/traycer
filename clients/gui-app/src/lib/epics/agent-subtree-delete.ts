import type { QueryClient } from "@tanstack/react-query";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { selectNestedAgentsKnown } from "@/lib/epic-tree-cascade";
import { readChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { readSelectionFleetSnapshot } from "@/lib/host/owner-gone-write-routing";
import {
  isListedSandboxAway,
  isTaskSandboxEnded,
} from "@/lib/sandboxes/sandbox-host-away";
import { isSurfacePinDeposed } from "@/stores/host/surface-host-selection-store";
import { agentActivityTiers } from "@/lib/agent-activity";
import { getEpicAgentActivity } from "@/stores/agent-activity-store";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import { displayTitle } from "@/lib/display-title";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { isChatPendingMove } from "@/stores/epics/open-epic/projection-helpers";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  botDeleteBlock,
  describeBotDeleteBlock,
} from "@/lib/task-bots/bot-delete-guard";

export interface AgentDeleteTarget {
  readonly id: string;
  readonly name: string;
  readonly hostId: string | null;
}

/** IDs come from the canonical agent-only subtree, never a filtered panel. */
export function agentSubtreeDeleteTargets(
  state: OpenEpicState,
  ids: readonly string[],
  sessionHostId: string | null,
): readonly AgentDeleteTarget[] {
  return ids.flatMap((id) => {
    if (!Object.hasOwn(state.tree.nodeById, id)) return [];
    const node = state.tree.nodeById[id];
    const ownerHostId = Object.hasOwn(state.chats.byId, id)
      ? state.chats.byId[id].hostId
      : null;
    return [
      {
        id,
        name: displayTitle(node.title, "chat"),
        hostId: ownerHostId ?? sessionHostId,
      },
    ];
  });
}

/**
 * Whether the chat's host is a sandbox that is asleep or destroyed. Nothing
 * of the chat runs there now, so a delete another computer writes for it is
 * the whole delete.
 */
export function isDeleteTargetSandboxAway(
  queryClient: QueryClient,
  epicId: string,
  target: AgentDeleteTarget,
): boolean {
  return (
    target.hostId !== null &&
    (isTaskSandboxEnded(queryClient, epicId, target.hostId) ||
      isListedSandboxAway(target.hostId, readSelectionFleetSnapshot()))
  );
}

/** The task a subtree delete runs in, as its checks read it. */
export interface AgentSubtreeDeleteContext {
  readonly state: OpenEpicState;
  readonly epicId: string;
  readonly sessionHostId: string | null;
  readonly queryClient: QueryClient;
}

export function agentSubtreeDeleteBlockedReason(
  context: AgentSubtreeDeleteContext,
  ids: readonly string[],
): string | null {
  const { state, sessionHostId } = context;
  if (!selectNestedAgentsKnown(state))
    return "Nested agents are still loading.";
  const bots = botDeleteBlock(state, ids);
  if (bots !== null) return describeBotDeleteBlock(state, bots);
  for (const target of agentSubtreeDeleteTargets(state, ids, sessionHostId)) {
    if (isTargetWorking(context, target))
      return `“${target.name}” is working. Stop it first.`;
    const reason =
      notReadyReason(state, target) ?? unroutableReason(context, target);
    if (reason !== null) return reason;
  }
  return null;
}

/** The same raw running tier as the archive gate, before attention-kind folding. */
function isTargetWorking(
  { epicId, queryClient }: AgentSubtreeDeleteContext,
  target: AgentDeleteTarget,
): boolean {
  // Whatever was last heard of a chat whose sandbox is destroyed, it stopped.
  if (
    target.hostId !== null &&
    isTaskSandboxEnded(queryClient, epicId, target.hostId)
  )
    return false;
  const session =
    target.hostId === null
      ? null
      : getChatSessionRegistry().peek(epicId, target.id, target.hostId);
  const tier =
    (session === null
      ? null
      : chatActivityIndicator(session.store.getState())) ??
    agentActivityTiers(getEpicAgentActivity(epicId)).get(target.id) ??
    false;
  return tier !== false;
}

/** Why no connected computer can delete the chat now, or `null`. */
function unroutableReason(
  { state, epicId, sessionHostId, queryClient }: AgentSubtreeDeleteContext,
  target: AgentDeleteTarget,
): string | null {
  const route = readChatWriteRoute({
    chatsById: state.chats.byId,
    isChatRow: true,
    nodeId: target.id,
    sessionHostId,
    method: "epic.deleteChat",
    readLocalHostId: readLocalHostIdSnapshot,
  });
  if (route === "unavailable") {
    return `“${target.name}” isn't adopted by its host yet, so it can't be deleted from here.`;
  }
  if (target.hostId === null)
    return `The host for “${target.name}” isn't available.`;
  const fleet = readSelectionFleetSnapshot();
  const servedElsewhere =
    readRecordWriteServingHostId(
      target.hostId,
      "epic.deleteChat",
      sessionHostId,
    ) !== target.hostId;
  const offline =
    servedElsewhere ||
    isSurfacePinDeposed(target.hostId, fleet) ||
    isListedSandboxAway(target.hostId, fleet);
  if (offline && isDeleteTargetSandboxAway(queryClient, epicId, target)) {
    return servedElsewhere
      ? null
      : `No other computer is connected to delete “${target.name}”. Connect one, then try again.`;
  }
  if (route === "computer-needed") {
    return `“${target.name}” is on a computer that isn't available. Wait for it to connect.`;
  }
  return offline
    ? `“${target.name}” is on an offline host. Delete it separately or wait for its host to reconnect.`
    : null;
}

/** Why the chat is not a record a delete can name yet, or `null`. */
function notReadyReason(
  state: OpenEpicState,
  target: AgentDeleteTarget,
): string | null {
  if (isProvisionalRecordRow(state, target.id))
    return `“${target.name}” is still loading.`;
  if (state.recordStandIns.pendingChatIds.includes(target.id))
    return `“${target.name}” is still being created.`;
  if (isChatPendingMove(state.chats, target.id))
    return `“${target.name}” is still moving.`;
  return null;
}

/**
 * Whether a chat other than `deletedIds` sits directly under `id` in the
 * task's tree now: a delete must not take the parent of a chat that stays.
 */
export function hasChatThatStaysUnder(
  state: OpenEpicState,
  id: string,
  deletedIds: ReadonlySet<string>,
): boolean {
  const { tree } = state;
  if (!Object.hasOwn(tree.childrenByParent, id)) return false;
  return tree.childrenByParent[id].some(
    (childId) =>
      !deletedIds.has(childId) &&
      Object.hasOwn(tree.nodeById, childId) &&
      tree.nodeById[childId].type === "chat",
  );
}
