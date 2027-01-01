import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { SurfacePinFleetView } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import {
  agentSubtreeDeleteIds,
  selectNestedAgentsKnown,
} from "@/lib/epic-tree-cascade";
import { isSandboxAway } from "@/lib/sandboxes/sandbox-host-away";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

// A missing lease can also mean offline. Only the full registry for
// this account can prove that waiting for a reconnect would be futile.
function workerComputerRemoved(
  hostId: string | null,
  fleet: SurfacePinFleetView,
): boolean {
  return (
    hostId !== null &&
    fleet.authorityAttached &&
    fleetConfirmsHostAbsent(fleet.membership, hostId) &&
    !isSandboxAway(hostId, fleet)
  );
}

/** The rows this delete takes as its root: a thread, or a worker. */
const DELETE_ROOT_KINDS: ReadonlySet<string> = new Set(["thread", "agent"]);

export function threadDeleteMode(
  state: OpenEpicState,
  root: string,
  ids: readonly string[],
  fleet: SurfacePinFleetView,
): "loading" | "single" | "workers" | "choice" {
  if (
    ids.length === 0 ||
    !selectNestedAgentsKnown(state) ||
    !DELETE_ROOT_KINDS.has(chatTitleKindIn(state, root))
  )
    return "loading";
  if (ids.length === 1) return "single";
  let bot = false;
  let removed = false;
  const pending = new Set(state.recordStandIns.pendingChatIds);
  for (const id of ids) {
    if (id === root) continue;
    const kind = chatTitleKindIn(state, id);
    if (kind === "chat" || pending.has(id) || isProvisionalRecordRow(state, id))
      return "loading";
    if (kind === "bot") bot = true;
    if (
      kind === "agent" &&
      workerComputerRemoved(state.chats.byId[id].hostId, fleet)
    )
      removed = true;
  }
  if (bot || removed) return "choice";
  return ids.every(
    (id) => id === root || chatTitleKindIn(state, id) === "agent",
  )
    ? "workers"
    : "loading";
}

// A promotion to bot, a move or a transfer can keep the same chat id.
function memberIdentity(state: OpenEpicState, id: string): string {
  if (!Object.hasOwn(state.chats.byId, id)) return "missing";
  const chat = state.chats.byId[id];
  return JSON.stringify([
    chatTitleKindIn(state, id),
    chat.userId,
    chat.ownedByViewer,
    chat.hostId,
    chat.chatKind,
    chat.threadOf,
    chat.parentId,
    chat.parentKind,
    chat.originThreadId,
    state.tree.nodeById[id].parentId,
  ]);
}

export function threadDeleteMembers(state: OpenEpicState, root: string) {
  const ids = agentSubtreeDeleteIds(state.tree, root);
  return new Map(ids.map((id) => [id, memberIdentity(state, id)]));
}

export function recheckThreadDelete(
  root: string,
  confirmed: ReadonlyMap<string, string>,
  /** What the root was when the person confirmed. */
  rootKind: "thread" | "worker",
) {
  return (
    state: OpenEpicState,
    remaining: readonly string[],
  ): string | null => {
    const current = threadDeleteMembers(state, root);
    // Already accepted deletes may still be visible. Every other row must
    // be present, unchanged, and part of the original confirmation.
    if (
      [...current.keys()].some((id) => !confirmed.has(id)) ||
      remaining.some((id) => current.get(id) !== confirmed.get(id))
    )
      return rootKind === "worker"
        ? "The worker or the workers it started changed. Review the worker and try again."
        : "The thread or its nested agents changed. Review the thread and try again.";
    return null;
  };
}
