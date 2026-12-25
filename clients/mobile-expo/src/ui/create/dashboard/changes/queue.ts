import { useCallback, useSyncExternalStore } from "react";
import { dashboardRequestIdsInContent } from "@traycer/protocol/common/dashboard-request-mention";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";

/** Whether a message waiting in an open chat of the task carries such a request. */
function queueHolds(
  epicId: string,
  test: (requestIds: readonly string[]) => boolean,
): boolean {
  return getChatSessionRegistry().hasSessionWhere(
    epicId,
    (_chatId, _hostId, handle) =>
      handle.store
        .getState()
        .queue.items.some(
          (item) =>
            item.kind === "prompt" &&
            test(dashboardRequestIdsInContent(item.message.content)),
        ),
  );
}

export function isQueued(epicId: string, requestId: string): boolean {
  return queueHolds(epicId, (ids) => ids.includes(requestId));
}

export function queueHoldsRequest(epicId: string): boolean {
  return queueHolds(epicId, (ids) => ids.length > 0);
}

/** A message in the queue carries it, told as soon as one does or none. */
export function useQueuedRequest(epicId: string, requestId: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeQueues(epicId, onChange),
    [epicId],
  );
  return useSyncExternalStore(subscribe, () => isQueued(epicId, requestId));
}

export function subscribeQueues(
  epicId: string,
  onChange: () => void,
): () => void {
  const registry = getChatSessionRegistry();
  const openChats = (): readonly (() => void)[] =>
    registry
      .listHandles()
      .filter((handle) => handle.epicId === epicId)
      .map((handle) => handle.store.subscribe(onChange));
  let stops = openChats();
  const stop = registry.subscribe(() => {
    stops.forEach((stopChat) => stopChat());
    stops = openChats();
    onChange();
  });
  return () => {
    stop();
    stops.forEach((stopChat) => stopChat());
  };
}
