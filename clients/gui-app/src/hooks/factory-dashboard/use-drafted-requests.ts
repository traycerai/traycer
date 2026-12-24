import {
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
  subscribeDraftedRequests,
  watchRemovedRequests,
  type DraftedRequest,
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

/**
 * Cancels a request the person took out of its draft or of the queue. One
 * that left its draft because it was sent is the agent's by now, and stays.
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
    async (requestId: string, from: RequestTakenFrom) => {
      if (client === null) return;
      const { data } = await refetch();
      const state = data?.requests.find(
        (request) => request.requestId === requestId,
      )?.state;
      const taken =
        state === "draft" ||
        (state === "sent" &&
          (from === "queue" ||
            (from === "draft" && !isQueued(epicId, requestId))));
      if (taken) await writes.answer("cancel", requestId);
    },
  );
  useEffect(() => {
    // One after the other: a message can carry more than one request.
    let last = Promise.resolve();
    return watchRemovedRequests(epicId, (requestId, from) => {
      last = last.then(() => cancelRemoved(requestId, from));
    });
  }, [epicId]);
}
