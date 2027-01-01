import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createSelector } from "reselect";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { isLocalHomedEpicHandle } from "@/lib/epic-selectors";
import {
  cloudChatListQueryKey,
  type CachedCloudChatList,
} from "@/lib/chats/cloud-chat-list-cache";
import { parseHostIdStamp, stampHostIds } from "@/lib/host/host-id-stamp";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const selectNodeHostStamp = createSelector(
  [
    (state: OpenEpicState) => state.chats,
    (state: OpenEpicState) =>
      state.chatRecordListWithoutAgents ? state.shortListTaskHostStamp : null,
  ],
  (chats, additional) =>
    stampHostIds([
      ...chats.allIds.map((id) => chats.byId[id].hostId),
      ...parseHostIdStamp(additional ?? "[]"),
    ]),
);

/** Keep the same host evidence for rendered controls and their click handlers. */
export function useShortListTaskHostEvidence(epicId: string): void {
  const handle = useMaybeOpenEpicHandle();
  const withoutAgents = useMaybeEpicStore(
    (state) => state.chatRecordListWithoutAgents === true,
    false,
  );
  const locallyHomed = useMaybeEpicStore(
    () => isLocalHomedEpicHandle(handle),
    false,
  );
  const viewerGeneration = useMaybeEpicStore(
    (state) => state.chatRecordRefs.viewerGeneration,
    null,
  );
  const summary = useTaskHostsView(
    withoutAgents && !locallyHomed ? epicId : "",
  );
  const viewerUserId = useCloudChatViewerId();
  const hostId = useEpicSessionHostId();
  const cloud = useCachedCloudChatList(hostId, viewerUserId, epicId);
  const stamp = useMemo(() => {
    if (!withoutAgents) return null;
    if (locallyHomed) return stampHostIds([handle?.hostId ?? null]);
    if (summary.kind !== "hosts") return null;
    const ownedCloudHosts = new Set(
      cloud?.chats
        .filter((row) => row.isOwnedByViewer)
        .map((row) => row.ownerHostId),
    );
    return stampHostIds(
      summary.hosts.flatMap(({ hostId, principal, sandboxEnd }) =>
        sandboxEnd === null &&
        ((principal.kind === "user" && principal.id === viewerUserId) ||
          ownedCloudHosts.has(hostId))
          ? [hostId]
          : [],
      ),
    );
  }, [cloud, handle, locallyHomed, summary, viewerUserId, withoutAgents]);

  useEffect(() => {
    if (handle === null) return;
    const state = handle.store.getState();
    if (state.chatRecordRefs.viewerGeneration !== viewerGeneration) return;
    if (state.shortListTaskHostStamp !== stamp)
      handle.store.setState({ shortListTaskHostStamp: stamp });
  }, [handle, stamp, viewerGeneration]);
}

/** Observe the owner's cache without changing its query options or reads. */
function useCachedCloudChatList(
  hostId: string | null,
  viewerUserId: string,
  taskId: string,
): CachedCloudChatList | undefined {
  const client = useQueryClient();
  const queryKey = useMemo(
    () => cloudChatListQueryKey({ hostId, viewerUserId, taskId }),
    [hostId, viewerUserId, taskId],
  );
  const { queryHash } = client.defaultQueryOptions({ queryKey });
  const subscribe = useCallback(
    (notify: () => void) =>
      client.getQueryCache().subscribe(({ query }) => {
        if (query.queryHash === queryHash) notify();
      }),
    [client, queryHash],
  );
  const read = useCallback(
    () => client.getQueryData<CachedCloudChatList>(queryKey),
    [client, queryKey],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** {@link useEpicNodeHostIds} of a task's state, for a caller outside React. */
export const selectEpicNodeHostIds = createSelector(
  [selectNodeHostStamp],
  parseHostIdStamp,
);

/** The same task default for callers outside the Epic context, such as the palette. */
export const selectSoleEpicNodeHostId = createSelector(
  [selectNodeHostStamp],
  (stamp): string | null => {
    const hostIds = parseHostIdStamp(stamp);
    return hostIds.length === 1 ? hostIds[0] : null;
  },
);

/**
 * The hosts the OPEN Epic's node records name - every chat in the
 * projection, folded to the set of machines they live on.
 *
 * Node records carry their `hostId`. While the task holds a short list,
 * its host summary also covers computers named only by omitted workers. It is the
 * evidence behind Sweep's occupancy badge - "this Task has agents here" - and
 * deliberately NOT a claim about worktrees. It is wrong in BOTH directions,
 * by design:
 *
 *   - it UNDER-claims: a host can hold a Task's worktree with no surviving
 *     node record, because worktree owner-binding cascades on chat deletion
 *     are best-effort host-side. That is why the picker lists every usable
 *     host rather than only the ones this set names.
 *   - it OVER-claims: `ChatProjection` carries no workspace information at
 *     all - the `local`/`worktree` entry mode exists only in the host's
 *     binding rows.
 *     So a badged host may have nothing to sweep, and the dialog's empty
 *     state is the correct outcome. Do not try to narrow this by reading path
 *     shapes; the only reliable per-host oracle is that host's own binding
 *     registry, which is what the dialog already asks for.
 *
 * Every word of copy built on this therefore claims AGENTS, never worktrees.
 *
 * Legacy chats that predate `Chat.hostId` contribute nothing rather than
 * falling back to the app's active host - the same rule the comm graph
 * follows, and for the same reason: a badge that moved when you switched
 * hosts somewhere else in the app would be describing the app, not the Task.
 * Outside an Epic session the set is empty, including while its sidebar loads.
 */
export function useEpicNodeHostIds(): ReadonlySet<string> {
  // Through a sorted string stamp so the returned Set's IDENTITY only changes
  // when the SET does. Chat projections churn constantly (titles, `updatedAt`,
  // streaming settings) and consumers key memos and dialogs on this value.
  const stamp = useMaybeEpicStore(selectNodeHostStamp, "[]");
  return useMemo(() => new Set(parseHostIdStamp(stamp)), [stamp]);
}
