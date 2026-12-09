import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useCallback, useSyncExternalStore } from "react";
import { readHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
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

/**
 * Whether an agent's reparent cannot be sent: the chat's row rule for a write
 * to its owner ({@link readHostCannotTakeWrite}), whoever serves. A chat with
 * no route asks about no host, which Traycer cloud refuses.
 */
export function readAgentReparentBlocked(
  route: ReparentRoute,
  ownerHostId: string | null,
  readLocalHostId: () => string | null,
): boolean {
  return (
    route !== "artifact" &&
    readHostCannotTakeWrite(
      route === "unavailable" ? null : ownerHostId,
      readLocalHostId,
    )
  );
}

export function useSidebarReparentBlocked(
  nodeId: string,
  sessionHostId: string | null,
): boolean {
  const handle = useMaybeOpenEpicHandle();
  const store = handle === null ? null : handle.store;
  const localHostId = useReactiveLocalHostId();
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
    return readAgentReparentBlocked(
      agentReparentRoute(state, node, ownerHostId),
      ownerHostId,
      () => localHostId,
    );
  }, [localHostId, nodeId, sessionHostId, store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
