import { useCallback, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readPoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  resolveProjectedReparentNode,
  type ProjectedReparentNode,
} from "@/lib/reparent-projection-rules";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  routeChatWrite,
  type ChatWriteRoute,
} from "@/stores/epics/open-epic/chat-write-routing";
import { readEpicDocRecordArms } from "@/stores/epics/open-epic/doc-record-arms";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { ownValue } from "@/lib/own-value";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";

type ReparentRoute = ChatWriteRoute | "artifact";

/**
 * Where a reparent goes. An agent's parent pointer lives on its owner host's
 * record plane: the RPC, or nowhere. A chat that plane will not address has NO
 * route, because a local write would lose to the next record answer. See
 * `chat-write-routing.ts`. An artifact moves through the write-command queue.
 */
export function agentReparentRoute(
  state: OpenEpicState,
  node: ProjectedReparentNode,
  ownerHostId: string | null,
): ReparentRoute {
  if (isProvisionalRecordRow(state, node.id)) return "unavailable";
  if (node.family !== "agent") return "artifact";
  return routeChatWrite({
    chat: ownValue(state.chats.byId, node.id),
    docArm: readEpicDocRecordArms(ownerHostId),
  });
}

export function reparentOwnerHostId(
  state: OpenEpicState,
  node: ProjectedReparentNode,
  sessionHostId: string | null,
): string | null {
  if (node.family !== "agent") return sessionHostId;
  return ownValue(state.chats.byId, node.id)?.hostId ?? sessionHostId;
}

export function readPoolAgentReparentBlocked(
  route: ReparentRoute,
  ownerHostId: string | null,
): boolean {
  return (
    route !== "artifact" &&
    readPoolComputerUnavailable(route === "unavailable" ? null : ownerHostId)
  );
}

export function usePoolSidebarReparentBlocked(
  nodeId: string,
  sessionHostId: string | null,
): boolean {
  const onPool = useServingPeerHostId() === POOL_HOST_ID;
  const handle = useMaybeOpenEpicHandle();
  const store = onPool && handle !== null ? handle.store : null;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (store === null) return () => undefined;
      const stopProjection = store.subscribe(onChange);
      const stopLeases = useSelectionAuthorityStore.subscribe(onChange);
      return () => {
        stopProjection();
        stopLeases();
      };
    },
    [store],
  );
  const getSnapshot = useCallback(() => {
    if (store === null) return false;
    const state = store.getState();
    const node = resolveProjectedReparentNode(state.tree, nodeId);
    if (node?.family !== "agent") return false;
    const ownerHostId = reparentOwnerHostId(state, node, sessionHostId);
    return readPoolAgentReparentBlocked(
      agentReparentRoute(state, node, ownerHostId),
      ownerHostId,
    );
  }, [nodeId, sessionHostId, store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
