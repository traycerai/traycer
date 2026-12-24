import {
  useEffect,
  useEffectEvent,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useDashboardChangeWrites } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import { useFactoryDashboardQuery } from "@/hooks/factory-dashboard/use-factory-dashboard-query";
import {
  draftedRequests,
  subscribeDraftedRequests,
  watchRemovedRequests,
  type DraftedRequest,
} from "@/lib/factory-dashboard/drafted-requests";
import type { HostRpcRegistry } from "@/lib/host";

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

/**
 * Cancels a request whose draft the person removed. One that left its draft
 * because it was sent is the host's by now, and stays.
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
  const cancelRemoved = useEffectEvent(async (requestId: string) => {
    if (client === null) return;
    const { data } = await refetch();
    const unsent = data?.requests.some(
      (request) => request.requestId === requestId && request.state === "draft",
    );
    if (unsent === true) await writes.answer("cancel", requestId);
  });
  useEffect(
    () =>
      watchRemovedRequests(epicId, (requestId) => {
        void cancelRemoved(requestId);
      }),
    [epicId],
  );
}
