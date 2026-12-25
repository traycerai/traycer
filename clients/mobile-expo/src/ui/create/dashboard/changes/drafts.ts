import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  draftedRequests,
  isHeldRequest,
  subscribeDraftedRequests,
  watchRemovedRequests,
  type DraftedRequest,
  type RemovalOutcome,
  type RequestTakenFrom,
} from "@/lib/factory-dashboard/drafted-requests";
import { toast } from "../../../parts";
import { request, type Remote } from "../../creation";
import { HostRead } from "../../read";
import { dashboards } from "../reads";
import { isQueued, queueHoldsRequest, subscribeQueues } from "./queue";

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

const watched = new WeakMap<Remote, Set<string>>();

/**
 * Mounted for the open task, its dashboard open or not: a request is taken out
 * of its draft or of the queue in the chat.
 */
export function RequestWatch({
  remote,
  epicId,
}: {
  remote: Remote;
  epicId: string;
}) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stops = [
        subscribeDraftedRequests(onChange),
        subscribeQueues(epicId, onChange),
      ];
      return () => stops.forEach((stop) => stop());
    },
    [epicId],
  );
  const waits = useSyncExternalStore(
    subscribe,
    () => draftedRequests(epicId).length > 0 || queueHoldsRequest(epicId),
  );
  useEffect(() => {
    if (waits) watchRequests(remote, epicId);
  }, [waits, remote, epicId]);
  return null;
}

/**
 * Cancels a request once the person has taken it out of its draft or of the
 * queue. That is told some time later, so this outlives the task's screen and
 * ends with the connection.
 */
function watchRequests(remote: Remote, epicId: string): void {
  if (remote.signal.aborted) return;
  const tasks = watched.get(remote) ?? new Set();
  if (tasks.has(epicId)) return;
  watched.set(remote, tasks.add(epicId));
  const stop = watchRemovedRequests(epicId, (requestId, from) =>
    cancelRemoved(remote, epicId, requestId, from),
  );
  remote.signal.addEventListener("abort", stop, { once: true });
}

async function cancelRemoved(
  remote: Remote,
  epicId: string,
  requestId: string,
  from: RequestTakenFrom,
): Promise<RemovalOutcome> {
  // Settled now: by a later try the agent may have the message.
  if (from !== "emptiedDraft" && isQueued(epicId, requestId)) return "settled";
  await dashboards.load(remote, { epicId });
  // Put back in a draft while the host was asked.
  if (isHeldRequest(epicId, requestId)) return "settled";
  const { data, error } = dashboards.read(HostRead.key(remote, { epicId }));
  if (error !== null || data === null) return "unread";
  const state = data.requests.find(
    (entry) => entry.requestId === requestId,
  )?.state;
  // One that left its draft because it was sent is the agent's by now.
  const taken =
    state === "draft" ||
    (state === "sent" &&
      from !== "emptiedDraft" &&
      !isQueued(epicId, requestId));
  if (!taken) return "settled";
  try {
    const answer = await request(remote, "host.factory.dashboard.request", {
      action: "cancel",
      epicId,
      operationId: globalThis.crypto.randomUUID(),
      requestId,
    });
    dashboards.put(remote, { epicId }, answer.dashboard);
    return "settled";
  } catch {
    toast({ tone: "error", message: "Couldn't cancel the request." });
    return "cancelFailed";
  }
}
