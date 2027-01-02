import { useCallback, useSyncExternalStore } from "react";
import {
  archivedChatPagesMatchRequest,
  type ArchivedChatGroup,
  type ArchivedChatPagesResponse,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import type { HostRpcRegistry } from "@/lib/host";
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
  const client = useHostClientForHostId(args.hostId);
  const requestUserId = useRequestContextUserId(client);
  const supported = useHostMethodSupport(args.hostId, METHOD);
  return useHostQuery<HostRpcRegistry, typeof METHOD>({
    client: args.hostId === null ? null : client,
    cacheKeyIdentity: [args.viewerId],
    method: METHOD,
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
      retry: false,
    },
  });
}

function membershipOf(state: OpenEpicState | undefined) {
  if (!state?.snapshotLoaded || state.accessLost || state.epicDeleted)
    return "unknown";
  const { allIds, byId } = state.chats;
  if (allIds.some((id) => byId[id]?.archivedAt === null)) return "unarchived";
  if (
    !state.chatRecordListAuthoritative ||
    state.chatRecordListFailed ||
    state.chatRecordListCycle !== state.statusCycle
  )
    return "unknown";
  return allIds.length > 0 ? "archived" : "none";
}

/** Presence for display. An empty result can omit archived artifact chats. */
export function useTaskChatPresence(
  epicId: string,
  enabled: boolean,
): "present" | "empty" | "unknown" {
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled ? registry.subscribe(listener) : noSubscription(),
    [registry, enabled],
  );
  const handle = useSyncExternalStore(subscribe, () =>
    enabled ? registry.peek(epicId) : null,
  );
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
  const needsCount = membership === "archived" || membership === "none";
  const counts = useArchivedChatCounts({
    epicId,
    hostId,
    viewerId: handle?.userId ?? null,
    groups: BOT_GROUPS,
    enabled: needsCount && supported === true,
  });
  if (membership === "unarchived") return "present";
  if (!needsCount) return "unknown";
  if (supported === false)
    return membership === "archived" ? "present" : "empty";

  if (supported !== true) return "unknown";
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
