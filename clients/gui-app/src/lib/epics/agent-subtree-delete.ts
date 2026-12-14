import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { selectNestedAgentsKnown } from "@/lib/epic-tree-cascade";
import { readChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { readSelectionFleetSnapshot } from "@/lib/host/owner-gone-write-routing";
import { isSurfacePinDeposed } from "@/stores/host/surface-host-selection-store";
import { agentActivityTiers } from "@/lib/agent-activity";
import { getEpicAgentActivity } from "@/stores/agent-activity-store";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { readBoundChatSessions } from "@/lib/chats/chat-tile-surface-owner";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import { displayTitle } from "@/lib/display-title";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { isChatPendingMove } from "@/stores/epics/open-epic/projection-helpers";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  botDeleteBlock,
  describeBotDeleteBlock,
} from "@/lib/task-bots/bot-delete-guard";
import { leavingBotIds } from "@/stores/task-bots/bot-leaving-store";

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

/** A local send in any mounted pane can precede task-wide activity. */
export function agentDeleteSessions(
  state: OpenEpicState,
  epicId: string,
  target: AgentDeleteTarget,
) {
  if (target.hostId === null) return [];
  const sessions = readBoundChatSessions({
    epicId,
    chatId: target.id,
    hostId: target.hostId,
    ownerUserId: state.chats.byId[target.id]?.userId ?? null,
  }).map(({ handle }) => handle);
  const warm = getChatSessionRegistry().peek(epicId, target.id, target.hostId);
  if (warm !== null) sessions.push(warm);
  return sessions;
}

/** The same raw running tier as the archive gate, before attention-kind folding. */
export function agentSubtreeDeleteBlockedReason(
  state: OpenEpicState,
  epicId: string,
  ids: readonly string[],
  sessionHostId: string | null,
): string | null {
  if (!selectNestedAgentsKnown(state))
    return "Nested agents are still loading.";
  const bots = botDeleteBlock(state, ids, leavingBotIds(epicId));
  if (bots !== null) return describeBotDeleteBlock(state, bots);
  const awareness = agentActivityTiers(getEpicAgentActivity(epicId));
  const fleet = readSelectionFleetSnapshot();
  for (const target of agentSubtreeDeleteTargets(state, ids, sessionHostId)) {
    if (
      awareness.has(target.id) ||
      agentDeleteSessions(state, epicId, target).some(
        (session) => chatActivityIndicator(session.store.getState()) !== null,
      )
    )
      return `“${target.name}” is working. Stop it first.`;
    const notReady = notReadyReason(state, target);
    if (notReady !== null) return notReady;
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
    if (route === "computer-needed") {
      return `“${target.name}” is on a computer that isn't available. Wait for it to connect.`;
    }
    if (target.hostId === null)
      return `The host for “${target.name}” isn't available.`;
    const servingHostId = readRecordWriteServingHostId(
      target.hostId,
      "epic.deleteChat",
      sessionHostId,
    );
    if (
      servingHostId !== target.hostId ||
      isSurfacePinDeposed(target.hostId, fleet)
    ) {
      return `“${target.name}” is on an offline host. Delete it separately or wait for its host to reconnect.`;
    }
  }
  return null;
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
