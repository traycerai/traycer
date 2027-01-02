import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  archivedChatPagesMatchRequest,
  type ArchivedChatGroup,
  type ArchivedChatPagesResponse,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { useArchiveWindowRefresh } from "@/hooks/chats/use-archive-window-refresh";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

const METHOD = "epic.listArchivedChatRecords";
const BOT_GROUPS: [ArchivedChatGroup] = [{ kind: "bots" }];
const noSubscription = () => () => undefined;

export function useArchivedChatCounts(args: {
  readonly epicId: string;
  readonly hostId: string | null;
  readonly viewerId: string | null;
  readonly groups: ArchivedChatGroup[];
  readonly enabled: boolean;
}) {
  const binding = useHostBinding();
  const supported = useHostMethodSupport(args.hostId, METHOD);
  const hostId = args.enabled && supported === true ? args.hostId : null;
  const client = useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
  const requestUserId = useRequestContextUserId(client);
  return useArchiveWindowRefresh({
    client,
    cacheKeyIdentity: [args.viewerId],
    params: {
      kind: "counts",
      epicId: args.epicId,
      hasDocReplica: false,
      groups: args.groups,
    },
    options: {
      enabled:
        args.enabled &&
        supported === true &&
        args.viewerId !== null &&
        requestUserId === args.viewerId,
      staleTime: 0,
    },
  });
}

function membershipOf(state: OpenEpicState | undefined) {
  if (!state?.snapshotLoaded || state.accessLost || state.epicDeleted)
    return "unknown";
  // Any admitted held row proves presence, even on a peer that can page
  // archives. The distinction matters only when the snapshot holds no rows.
  if (state.chats.allIds.length > 0) return "present";
  if (state.chatRecordListFailed) return "unknown";
  if (
    !state.chatRecordListAuthoritative ||
    state.chatRecordListCycle !== state.statusCycle
  )
    return "snapshot-empty";
  return "list-empty";
}

/** Presence for display. An empty result can omit archived artifact chats. */
export function useTaskChatPresence(
  epicId: string,
  enabled: boolean,
): "present" | "empty" | "unknown" {
  const scoped = useMaybeOpenEpicHandle();
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? registry.subscribe(listener) : noSubscription(),
    [registry, enabled],
  );
  const registered = useSyncExternalStore(subscribe, () =>
    enabled ? registry.peek(epicId) : null,
  );
  const handle = enabled && scoped?.epicId === epicId ? scoped : registered;
  const subscribeTask = useCallback(
    (listener: () => void) =>
      handle?.store.subscribe(listener) ?? noSubscription(),
    [handle],
  );
  const membership = useSyncExternalStore(subscribeTask, () =>
    membershipOf(handle?.store.getState()),
  );
  const hostId = handle?.hostId ?? null;
  const supported = useHostMethodSupport(hostId, METHOD);
  const needsCount = membership === "list-empty";
  const counts = useArchivedChatCounts({
    epicId,
    hostId,
    viewerId: handle?.userId ?? null,
    groups: BOT_GROUPS,
    enabled: needsCount && supported === true,
  });
  if (membership === "present") return "present";
  if (membership === "unknown") return "unknown";
  // Older peers serve the whole inventory. Match the original snapshot
  // behavior even while their dedicated records poll has not answered.
  if (supported === false) return "empty";
  if (!needsCount || supported !== true) return "unknown";
  const botCount = readArchivedBotCount(epicId, counts);
  if (botCount === null) return "unknown";
  return botCount === 0 ? "empty" : "present";
}

function readArchivedBotCount(
  epicId: string,
  counts: SingleHostQueryResult<ArchivedChatPagesResponse>,
): number | null {
  const answer = counts.data;
  if (
    !counts.isEnabled ||
    !counts.isSuccess ||
    counts.fetchStatus !== "idle" ||
    answer?.kind !== "counts" ||
    !archivedChatPagesMatchRequest(
      { kind: "counts", epicId, hasDocReplica: false, groups: BOT_GROUPS },
      answer,
    )
  )
    return null;
  const bots = answer.counts.at(0);
  return bots?.kind === "count" ? bots.count : null;
}
