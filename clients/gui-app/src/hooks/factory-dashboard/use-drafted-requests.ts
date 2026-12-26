import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { dashboardRequestIdsInContent } from "@traycer/protocol/common/dashboard-request-mention";
import { useDashboardChangeWrites } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import {
  draftedRequests,
  isHeldRequest,
  subscribeDraftedRequests,
  watchRemovedRequests,
  type DraftedRequest,
  type RemovalOutcome,
  type RequestTakenFrom,
} from "@/lib/factory-dashboard/drafted-requests";
import type { HostRpcRegistry } from "@/lib/host";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";

/** The requests waiting in this person's drafts, by request id. */
export function useDraftedRequests(
  epicId: string,
): ReadonlyMap<string, DraftedRequest> {
  // One string, so typing in a draft redraws nothing here.
  const held = useSyncExternalStore(subscribeDraftedRequests, () =>
    draftedRequests(epicId)
      .map(({ chatId, requestId }) => `${requestId}\t${chatId ?? ""}`)
      .join("\n"),
  );
  return useMemo(
    () =>
      new Map(
        held.split("\n").flatMap((line) => {
          const [requestId, chatId = ""] = line.split("\t");
          return requestId === ""
            ? []
            : [
                [
                  requestId,
                  { requestId, chatId: chatId === "" ? null : chatId },
                ] as const,
              ];
        }),
      ),
    [held],
  );
}

/** A message in the queue carries it, also while that message is edited. */
function isQueued(epicId: string, requestId: string): boolean {
  return getChatSessionRegistry().hasSessionWhere(
    epicId,
    (_chatId, _hostId, handle) =>
      handle.store
        .getState()
        .queue.items.some(
          (item) =>
            item.kind === "prompt" &&
            dashboardRequestIdsInContent(item.message.content).includes(
              requestId,
            ),
        ),
  );
}

/** A message in the queue carries it, told as soon as one does or none. */
export function useQueuedRequest(epicId: string, requestId: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeQueues(epicId, onChange),
    [epicId],
  );
  return useSyncExternalStore(subscribe, () => isQueued(epicId, requestId));
}

function subscribeQueues(epicId: string, onChange: () => void): () => void {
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

/**
 * Cancels a request the person took out of its draft or of the queue. One
 * that left its draft because it was sent is the agent's by now, and stays, as
 * does one a queued message still carries, such as when its host refused the
 * edit. Tried again later when the host can't be asked or the cancel fails.
 */
export function useCancelRemovedRequests(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
}): void {
  const { client, epicId } = input;
  const { refetch } = useFactoryDashboardQuery({
    client,
    epicId,
    enabled: false,
  });
  const writes = useDashboardChangeWrites({ client, epicId });
  const cancelRemoved = useEffectEvent(
    async (
      requestId: string,
      from: RequestTakenFrom,
    ): Promise<RemovalOutcome> => {
      // Settled now: by a later try the agent may have the message.
      if (from !== "emptiedDraft" && isQueued(epicId, requestId))
        return "settled";
      if (client === null) return "unread";
      const { data, isSuccess } = await refetch();
      // Put back in a draft while the host was asked.
      if (isHeldRequest(epicId, requestId)) return "settled";
      // A failed read still has the last answer, from before a send perhaps.
      if (!isSuccess) return "unread";
      const state = data.requests.find(
        (request) => request.requestId === requestId,
      )?.state;
      const taken =
        state === "draft" ||
        (state === "sent" &&
          from !== "emptiedDraft" &&
          !isQueued(epicId, requestId));
      if (!taken) return "settled";
      const cancelled = await writes.answer("cancel", requestId);
      return cancelled ? "settled" : "cancelFailed";
    },
  );
  useEffect(() => {
    // One after the other: a message can carry more than one request.
    let last: Promise<unknown> = Promise.resolve();
    return watchRemovedRequests(epicId, (requestId, from) => {
      const outcome = last.then(() => cancelRemoved(requestId, from));
      last = outcome;
      return outcome;
    });
  }, [epicId]);
}
