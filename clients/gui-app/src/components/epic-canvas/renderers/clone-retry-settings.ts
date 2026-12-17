import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@/lib/host";
import { readBeforeDeadline } from "@/lib/commands/actions/clone-settings-read";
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
 * The tuple a session of the chat on its own computer holds. Always stale for
 * a clone: an open transport can still be showing the snapshot from before the
 * computer went away, and the registry can serve that key from a published
 * copy.
 */
export function sessionRunSettings(
  source: CloneSourceChat,
): ChatRunSettings | null {
  for (const handle of getChatSessionRegistry().listHandlesForHost(
    source.epicId,
    source.sourceHostId,
  )) {
    if (handle.chatId !== source.chatId) continue;
    const settings = handle.store.getState().chat?.settings ?? null;
    if (settings !== null) return settings;
  }
  return null;
}

interface CachedTuple {
  /** When the answer holding it arrived. */
  readonly at: number;
  readonly settings: ChatRunSettings;
}

/**
 * The newest tuple the chat's computer has answered to this viewer through
 * `epic.getChatRunSettings` or its batch form, at any age and whatever the
 * slot's state: a refresh that failed keeps the tuple it had, and a stale
 * tuple still beats none. Always stale: the retry does not carry its
 * permission mode. An answer of `{ settings: null }` is not one - it says the
 * computer holds no tuple for this viewer.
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
 * Answers of `method` on the source for this viewer and task, in any state.
 * Both reads key as `[...methodScope, params, viewer]` (`useChatRunSettings`,
 * `useChatRunSettingsBatch`), so the viewer and the params sit at fixed slots.
 */
function answeredFor(
  method: string,
  source: CloneSourceChat,
  viewerUserId: string,
) {
  return {
    queryKey: hostQueryKeys.methodScope(source.sourceHostId, method),
    predicate: (query: { readonly queryKey: QueryKey }) => {
      const params = query.queryKey[3];
      return (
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
 * source deadline; `null` when it answers none, fails, or is late. The only
 * LIVE tuple a clone has, because it is this clone's own request: never joined
 * to a read already in flight, never retried. Its answer is then written into
 * the slot a tile's `useChatRunSettings` read of the same chat uses for the
 * same viewer, as a stale tuple for whoever reads next. No viewer means no
 * request.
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
  const answer = input.client
    .request("epic.getChatRunSettings", params)
    .then((response) => {
      input.queryClient.setQueryData(
        [
          ...hostQueryKeys.method<HostRpcRegistry, "epic.getChatRunSettings">(
            input.source.sourceHostId,
            "epic.getChatRunSettings",
            params,
          ),
          input.viewerUserId,
        ],
        response,
      );
      return response.settings;
    });
  return readBeforeDeadline(answer, input.deadline).then(
    (settings) => settings ?? null,
  );
}
