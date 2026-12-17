import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@/lib/host";
import { readBeforeDeadline } from "@/lib/commands/actions/clone-settings-read";
import type { CloneRetryTuple } from "@/lib/commands/actions/resolve-cloned-chat-settings";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { hostQueryKeys } from "@/lib/query-keys";

/**
 * Where a clone's settings-only retry finds the source chat's run settings in
 * this window, when the target has no copy of the chat to take them from.
 */
export interface CloneSourceChat {
  readonly epicId: string;
  readonly chatId: string;
  /** The chat's own computer: the host its session and its settings reads
   *  are keyed by. */
  readonly sourceHostId: string;
}

/**
 * The tuple a session of the chat on its own computer holds: live while that
 * session's stream is connected, stale once it is not (a snapshot kept from
 * before the computer went away). A connected session wins over a retained
 * one.
 */
export function sessionRunSettings(
  source: CloneSourceChat,
): CloneRetryTuple | null {
  let retained: CloneRetryTuple | null = null;
  for (const handle of getChatSessionRegistry().listHandlesForHost(
    source.epicId,
    source.sourceHostId,
  )) {
    if (handle.chatId !== source.chatId) continue;
    const state = handle.store.getState();
    const settings = state.chat?.settings ?? null;
    if (settings === null) continue;
    if (state.connectionStatus === "open") return { settings, live: true };
    retained ??= { settings, live: false };
  }
  return retained;
}

interface CachedTuple {
  /** When the answer holding it arrived. */
  readonly at: number;
  readonly settings: ChatRunSettings;
}

/**
 * The newest tuple the chat's computer has answered to this viewer through
 * `epic.getChatRunSettings` or its batch form, at any age: a stale tuple
 * still beats none, and the retry does not carry its permission mode. An
 * answer of `{ settings: null }` is not one - it says the computer holds no
 * tuple for this viewer.
 */
export function cachedRunSettings(
  queryClient: QueryClient,
  source: CloneSourceChat,
  viewerUserId: string,
): ChatRunSettings | null {
  if (viewerUserId.length === 0) return null;
  const tuples = [
    ...cachedSingleTuples(queryClient, source, viewerUserId),
    ...cachedBatchTuples(queryClient, source, viewerUserId),
  ];
  return (
    tuples.reduce<CachedTuple | null>(
      (newest, tuple) =>
        newest === null || tuple.at > newest.at ? tuple : newest,
      null,
    )?.settings ?? null
  );
}

/**
 * Settled answers of `method` on the source for this viewer and task. Both
 * reads key as `[...methodScope, params, viewer]` (`useChatRunSettings`,
 * `useChatRunSettingsBatch`), so the viewer and the params sit at fixed slots.
 */
function answeredFor(
  method: string,
  source: CloneSourceChat,
  viewerUserId: string,
) {
  return {
    queryKey: hostQueryKeys.methodScope(source.sourceHostId, method),
    predicate: (query: {
      readonly queryKey: QueryKey;
      readonly state: { readonly status: string };
    }) => {
      const params = query.queryKey[3];
      return (
        query.state.status === "success" &&
        query.queryKey[4] === viewerUserId &&
        isRecord(params) &&
        params.epicId === source.epicId
      );
    },
  };
}

function cachedSingleTuples(
  queryClient: QueryClient,
  source: CloneSourceChat,
  viewerUserId: string,
): CachedTuple[] {
  return queryClient
    .getQueriesData(
      answeredFor("epic.getChatRunSettings", source, viewerUserId),
    )
    .flatMap(([queryKey]) => {
      const params = queryKey[3];
      if (!isRecord(params) || params.chatId !== source.chatId) return [];
      const state =
        queryClient.getQueryState<
          ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettings">
        >(queryKey);
      const settings = state?.data?.settings ?? null;
      return state === undefined || settings === null
        ? []
        : [{ at: state.dataUpdatedAt, settings }];
    });
}

function cachedBatchTuples(
  queryClient: QueryClient,
  source: CloneSourceChat,
  viewerUserId: string,
): CachedTuple[] {
  return queryClient
    .getQueriesData(
      answeredFor("epic.getChatRunSettingsBatch", source, viewerUserId),
    )
    .flatMap(([queryKey]) => {
      const state =
        queryClient.getQueryState<
          ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettingsBatch">
        >(queryKey);
      const settings =
        state?.data?.entries.find((entry) => entry.chatId === source.chatId)
          ?.settings ?? null;
      return state === undefined || settings === null
        ? []
        : [{ at: state.dataUpdatedAt, settings }];
    });
}

/**
 * The chat's tuple as its own computer answers it now, before the clone's
 * source deadline; `null` when it answers none, fails, or is late.
 *
 * Read through the query cache, in the slot a tile's `useChatRunSettings` read
 * of the same chat fills for the same viewer, so a late answer still lands
 * where the next clone and the tiles look. No viewer means no request.
 */
export function askSourceComputerForRunSettings(input: {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly source: CloneSourceChat;
  readonly viewerUserId: string;
  readonly deadline: AbortSignal;
}): Promise<ChatRunSettings | null> {
  if (input.viewerUserId.length === 0) return Promise.resolve(null);
  const params = {
    epicId: input.source.epicId,
    chatId: input.source.chatId,
  };
  const request = () => input.client.request("epic.getChatRunSettings", params);
  return readBeforeDeadline(
    input.queryClient
      .fetchQuery({
        queryKey: [
          ...hostQueryKeys.method<HostRpcRegistry, "epic.getChatRunSettings">(
            input.source.sourceHostId,
            "epic.getChatRunSettings",
            params,
          ),
          input.viewerUserId,
        ],
        queryFn: request,
        // Asked because the computer may hold a newer tuple than any cached
        // answer; a cached one is the next tier down.
        staleTime: 0,
        // One ask inside one budget: a failure is dropped, not repeated.
        retry: false,
      })
      .then((response) => response.settings),
    input.deadline,
  ).then((settings) => settings ?? null);
}
