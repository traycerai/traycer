import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS } from "@traycer/protocol/host/epic/chat-records";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  hostClientUnavailableError,
  useHostQuery,
} from "@/hooks/host/use-host-query";
import {
  hostQueryOptions,
  useHostQueries,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useReactiveHostsReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { hostQueryKeys } from "@/lib/query-keys";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

type GetChatRunSettingsResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.getChatRunSettings"
>;
type GetChatRunSettingsBatchResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.getChatRunSettingsBatch"
>;

export type ChatRunSettingsBatchRead = {
  readonly data: GetChatRunSettingsResponse | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
};

const RUN_SETTINGS_QUERY_OPTIONS = {
  staleTime: 60_000,
  refetchOnWindowFocus: false,
  retry: (failureCount: number, error: HostRpcError) =>
    !isUnservedMethodCode(error.code) && failureCount < 2,
} as const;

/**
 * One chat's persisted run-settings tuple, read from the host that OWNS it.
 *
 * ## Why a host read at all
 *
 * The renderer's chat record table used to carry `settings` because the epic
 * Y.Doc's chat entry did. Since the single-write pivot nothing writes that
 * entry - `chatProjectionFromRecord` honestly reports `settings: null`, because
 * the registry row it projects carries only a harness-id summary - so every
 * surface rendering resolved settings for a chat it has not opened has no local
 * source left. This is that source.
 *
 * ## Passive, and gated by the caller's MOUNT
 *
 * No polling and no focus refetch. Run settings change only when the user
 * changes them, and settings mutations explicitly invalidate this cache. The
 * `staleTime` keeps passive consumers from re-asking the host on every mount.
 *
 * ## `client` decides WHICH host, and it is not the tab's
 *
 * Callers pass a client pinned to the chat's own `originHostId`
 * (`useHostClientForHostId`), never the tab-bound or app-active one. A chat
 * living on another of the viewer's hosts is served by that host, which is the
 * only machine holding its chat store - asking the tab's host would get a
 * truthful `null` for a chat whose settings exist perfectly well elsewhere.
 * When that host is not in the directory there is no client to pin, the query
 * never runs, and the caller renders what the record row already gave it.
 *
 * ## VIEWER-scoped, because the RESPONSE is
 *
 * The resolver answers from the calling identity's own registry entry and hands
 * back `{ settings: null }` for a chat the caller does not own, so the reply is
 * a fact about one viewer and must not be cached as a fact about the host/chat
 * pair. The viewer rides the cache key for the same reason spelled out in
 * `use-chat-replica-read.ts`: an auth transition invalidates host queries but
 * does not EVICT their data, so an unscoped slot could hand the next account
 * the previous account's model, permission mode and profile. No viewer resolved
 * means no request, rather than an unattributed one.
 */
export function useChatRunSettings(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly enabled: boolean;
}): UseQueryResult<GetChatRunSettingsResponse, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const params = useMemo(
    () => ({ epicId: args.epicId, chatId: args.chatId }),
    [args.epicId, args.chatId],
  );
  return useHostQuery<HostRpcRegistry, "epic.getChatRunSettings">({
    cacheKeyIdentity: [viewerUserId],
    client: args.client,
    method: "epic.getChatRunSettings",
    params,
    options: {
      enabled: args.enabled && viewerUserId.length > 0,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
      // A host predating this method answers the declared `E_HOST_UNSUPPORTED`,
      // which is PERMANENT - retrying it just doubles a doomed request and its
      // warning log on every hover, and an errored query refetches on the next
      // mount no matter what `staleTime` says. Same predicate as every other
      // optional chat read here. Note this cannot be left to the poll table:
      // `epic.getChatRunSettings` is a `poll: null` method, so `useHostQuery`
      // injects no `retry: false` of its own (only the branded poller of a
      // `kind: "condition"` method gets that), and the production default
      // retry would otherwise apply.
      retry: (failureCount, error) =>
        !isUnservedMethodCode(error.code) && failureCount < 2,
    },
  });
}

/**
 * Persisted run-settings tuples for a set of chats owned by one host.
 *
 * The caller must establish the ownership boundary before passing `chatIds`:
 * one requester cannot resolve records owned by another host.
 *
 * On a host that advertised `epic.getChatRunSettingsBatch`, this is one RPC
 * per 50 ids. On an older host it falls back to one `epic.getChatRunSettings`
 * per chat, the same singles {@link useChatRunSettings} uses.
 */
export function useChatRunSettingsBatch(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatIds: ReadonlyArray<string>;
  readonly enabled: boolean;
}): ReadonlyArray<ChatRunSettingsBatchRead> {
  const viewerUserId = useCloudChatViewerId();
  const hostId = useRequesterHostId(args.client);
  const batchSupported = useHostMethodSupport(
    hostId,
    "epic.getChatRunSettingsBatch",
  );
  const canQuery = args.enabled && viewerUserId.length > 0;
  // `null` is "handshake not yet known". Firing N singles in that window, then
  // switching to the batch once the manifest lands, is a launch burst the
  // batch method exists to avoid. Wait. `false` is a completed handshake
  // without the method: those hosts stay on singles.
  const useBatch = batchSupported === true;
  const useSingles = batchSupported === false;
  const batchRequests = useMemo(
    () =>
      chunksOf(args.chatIds, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map(
        (chatIds) => ({
          method: "epic.getChatRunSettingsBatch" as const,
          params: { epicId: args.epicId, chatIds: [...chatIds] },
        }),
      ),
    [args.chatIds, args.epicId],
  );
  const singleRequests = useMemo(
    () =>
      useSingles
        ? args.chatIds.map((chatId) => ({
            method: "epic.getChatRunSettings" as const,
            params: { epicId: args.epicId, chatId },
          }))
        : [],
    [args.chatIds, args.epicId, useSingles],
  );
  const batchResults = useHostQueries<
    HostRpcRegistry,
    "epic.getChatRunSettingsBatch",
    BatchSettingsByChatId
  >({
    cacheKeyIdentity: viewerUserId,
    client: args.client,
    requests: batchRequests,
    options: {
      enabled: canQuery && useBatch,
      ...RUN_SETTINGS_QUERY_OPTIONS,
    },
    combine: combineBatchSettings,
  });
  const singleResults = useHostQueries<
    HostRpcRegistry,
    "epic.getChatRunSettings"
  >({
    cacheKeyIdentity: viewerUserId,
    client: args.client,
    requests: singleRequests,
    options: {
      enabled: canQuery && useSingles,
      ...RUN_SETTINGS_QUERY_OPTIONS,
    },
  });
  return useMemo(() => {
    if (useBatch) {
      const unresolved = batchResults.pending || batchResults.failed;
      return args.chatIds.map((chatId) => {
        const settings = batchResults.byChatId.get(chatId);
        return {
          data: unresolved ? undefined : { settings: settings ?? null },
          isPending: batchResults.pending,
          isError: batchResults.failed,
        };
      });
    }
    return singleResults.map((result) => ({
      data: result.data,
      isPending: result.isPending,
      isError: result.isError,
    }));
  }, [args.chatIds, batchResults, singleResults, useBatch]);
}

/** A chat whose run settings are read, with the harness its row lists. */
export interface ListedChatRead {
  readonly chatId: string;
  readonly listedHarnessId: string | null;
}

/** One host's chats for {@link useChatRunSettingsBatchByHost}, in asking order. */
export interface HostChatReads {
  readonly hostId: string;
  readonly chats: ReadonlyArray<ListedChatRead>;
}

/** Answered tuples by host id, then chat id. */
export type ChatRunSettingsByHost = ReadonlyMap<
  string,
  ReadonlyMap<string, GetChatRunSettingsResponse["settings"]>
>;

const BATCH_METHOD = "epic.getChatRunSettingsBatch";

/**
 * Persisted run-settings tuples for chats on several hosts, each asked of the
 * chat's own host with `epic.getChatRunSettingsBatch`.
 *
 * - **Chunks.** One request per {@link GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS}
 *   chats, in the order each host's `chats` give, so a host holding more
 *   than that is asked in several. A caller that appends new chats at the
 *   end moves only the last chunk's key when one arrives.
 * - **Freshness.** A chunk is re-asked whenever one of its chats is seen
 *   listed on another harness, including one it ran before: the answer the
 *   chunk holds is for the tuple the chat ran then.
 * - **Admission.** The shared host admission (`hostQueryOptions` over each
 *   host's reactive readiness), so a host enables when its directory row can
 *   be dialled and disables when it leaves. A host whose handshake has not
 *   happened is still asked: the request is the handshake. A host that
 *   negotiated without the batch is not asked, and there is no fallback to
 *   one read per chat.
 * - **Identity.** Asked only while the host's credentials are the viewer the
 *   key names; readiness wakes when they change. Checked again at dispatch:
 *   a refusal there sends nothing and leaves the chunk failed, and it is
 *   asked again once the credentials match.
 * - **Cost.** No retries, and no queries at all while `enabled` is off.
 *
 * A chat has an entry once its chunk has answered. A harness change discards
 * that answer until the chunk succeeds again. The key includes the viewer
 * and shares the method scope of {@link useChatRunSettingsBatch}, so
 * {@link invalidateChatRunSettings} refreshes these after a settings write.
 * The caller keeps `hosts` stable: its identity decides the request set.
 */
export function useChatRunSettingsBatchByHost(args: {
  readonly epicId: string;
  readonly hosts: ReadonlyArray<HostChatReads>;
  readonly enabled: boolean;
}): ChatRunSettingsByHost {
  const { epicId, hosts, enabled } = args;
  const queryClient = useQueryClient();
  const servedByCloud = useServedByCloud();
  const viewerUserId = useCloudChatViewerId();
  const binding = useHostBinding();
  const hostIds = useMemo(() => hosts.map((host) => host.hostId), [hosts]);
  const clients = useMemo(
    () => hostIds.map((hostId) => resolveNamedHostClient(binding, hostId)),
    [binding, hostIds],
  );
  const readiness = useReactiveHostsReadiness(clients);
  const batchVersions = useHostNegotiatedMethodVersions(hostIds, BATCH_METHOD);
  const chunks = useMemo(
    () =>
      hosts.flatMap((host, hostIndex) =>
        chunksOf(host.chats, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map(
          (chats) => ({
            hostIndex,
            hostId: host.hostId,
            chats,
            params: { epicId, chatIds: chats.map((chat) => chat.chatId) },
          }),
        ),
      ),
    [epicId, hosts],
  );
  useReaskOnHarnessChange(queryClient, epicId, chunks);
  useReaskWhenCredentialsMatch(
    queryClient,
    hostIds,
    clients,
    enabled ? viewerUserId : null,
  );
  const combine = useCallback(
    (
      results: ReadonlyArray<
        UseQueryResult<GetChatRunSettingsBatchResponse, HostRpcError>
      >,
    ): ChatRunSettingsByHost => {
      const byHost = new Map<
        string,
        Map<string, GetChatRunSettingsResponse["settings"]>
      >();
      results.forEach((result, index) => {
        if (!result.isSuccess) return;
        const { hostId } = chunks[index];
        const byChatId =
          byHost.get(hostId) ??
          new Map<string, GetChatRunSettingsResponse["settings"]>();
        for (const entry of result.data.entries) {
          byChatId.set(entry.chatId, entry.settings);
        }
        byHost.set(hostId, byChatId);
      });
      return byHost;
    },
    [chunks],
  );
  const queries = enabled
    ? chunks.map((chunk) => {
        const client = clients[chunk.hostIndex];
        const hostReadiness = readiness[chunk.hostIndex];
        const request: HostRequestSpec<HostRpcRegistry, typeof BATCH_METHOD> = {
          method: BATCH_METHOD,
          params: chunk.params,
        };
        return hostQueryOptions<
          HostRpcRegistry,
          typeof BATCH_METHOD,
          GetChatRunSettingsBatchResponse
        >(
          {
            client,
            requests: [request],
            cacheKeyIdentity: viewerUserId,
            options: {
              ...RUN_SETTINGS_QUERY_OPTIONS,
              retry: false,
              enabled:
                viewerUserId.length > 0 &&
                hostReadiness.requestContextUserId === viewerUserId &&
                batchVersions.get(chunk.hostId) !== false,
            },
            mapResponse: ({ response }) => response,
            preflight: () => {
              if (client?.getRequestContextUserId() !== viewerUserId) {
                throw hostClientUnavailableError(BATCH_METHOD);
              }
            },
          },
          request,
          { readiness: hostReadiness, servedByCloud },
          queryClient,
        );
      })
    : [];
  return useQueries({ queries, combine });
}

/**
 * Re-asks a host's failed chunks when its credentials become the viewer's
 * again: a dispatch-time refusal leaves its chunk failed, and a switch away
 * and back can land before any render that would flip the chunk's `enabled`.
 */
function useReaskWhenCredentialsMatch(
  queryClient: QueryClient,
  hostIds: ReadonlyArray<string>,
  clients: ReadonlyArray<HostClient<HostRpcRegistry> | null>,
  viewerUserId: string | null,
): void {
  useEffect(() => {
    if (viewerUserId === null) return;
    const offs = clients.map((client, index) =>
      client === null
        ? null
        : client.onChange((event) => {
            if (
              event.reason !== "auth-changed" ||
              client.getRequestContextUserId() !== viewerUserId
            ) {
              return;
            }
            void queryClient.invalidateQueries({
              queryKey: hostQueryKeys.methodScope(hostIds[index], BATCH_METHOD),
              predicate: (query) => query.state.status === "error",
            });
          }),
    );
    return () => {
      for (const off of offs) off?.();
    };
  }, [clients, hostIds, queryClient, viewerUserId]);
}

/**
 * Re-asks a chunk once any of its chats is listed on a harness other than the
 * one it was last seen with. Runs whether or not models are read, so a chunk
 * read before a switch is stale when the reads resume.
 */
function useReaskOnHarnessChange(
  queryClient: QueryClient,
  epicId: string,
  chunks: ReadonlyArray<{
    readonly hostId: string;
    readonly chats: ReadonlyArray<ListedChatRead>;
  }>,
): void {
  const seenHarness = useRef<ReadonlyMap<string, string | null>>(new Map());
  useLayoutEffect(() => {
    const seen = seenHarness.current;
    const next = new Map<string, string | null>();
    const changedByHost = new Map<string, Set<string>>();
    for (const chunk of chunks) {
      for (const chat of chunk.chats) {
        const key = JSON.stringify([epicId, chunk.hostId, chat.chatId]);
        next.set(key, chat.listedHarnessId);
        if (seen.has(key) && seen.get(key) !== chat.listedHarnessId) {
          const changed = changedByHost.get(chunk.hostId) ?? new Set<string>();
          changed.add(chat.chatId);
          changedByHost.set(chunk.hostId, changed);
        }
      }
    }
    seenHarness.current = next;
    for (const [hostId, changed] of changedByHost) {
      const scope = hostQueryKeys.methodScope(hostId, BATCH_METHOD);
      // Drop the tuple and cancel its fetch. An inactive chunk can become
      // current again when the set of listed chats changes.
      void queryClient.resetQueries({
        queryKey: [...scope, { epicId }],
        predicate: ({ queryKey }) => {
          const params = queryKey[scope.length];
          return (
            typeof params === "object" &&
            params !== null &&
            "chatIds" in params &&
            Array.isArray(params.chatIds) &&
            params.chatIds.some(
              (chatId: unknown) =>
                typeof chatId === "string" && changed.has(chatId),
            )
          );
        },
      });
    }
  }, [chunks, epicId, queryClient]);
}

type BatchSettingsByChatId = {
  readonly byChatId: ReadonlyMap<
    string,
    GetChatRunSettingsResponse["settings"]
  >;
  readonly pending: boolean;
  readonly failed: boolean;
};

function combineBatchSettings(
  results: Array<UseQueryResult<GetChatRunSettingsBatchResponse, HostRpcError>>,
): BatchSettingsByChatId {
  const byChatId = new Map<string, GetChatRunSettingsResponse["settings"]>();
  for (const result of results) {
    if (result.data === undefined) continue;
    for (const entry of result.data.entries) {
      byChatId.set(entry.chatId, entry.settings);
    }
  }
  return {
    byChatId,
    pending: results.some((result) => result.isPending),
    failed: results.some((result) => result.isError),
  };
}

function chunksOf<T>(
  items: ReadonlyArray<T>,
  maxPerChunk: number,
): ReadonlyArray<ReadonlyArray<T>> {
  if (items.length === 0) return [];
  return Array.from(
    { length: Math.ceil(items.length / maxPerChunk) },
    (_unused, index) =>
      items.slice(index * maxPerChunk, (index + 1) * maxPerChunk),
  );
}

/**
 * Drop this host's cached run-settings tuples after a write.
 *
 * The host store is the only thing a settings write updates - for a
 * registry-only chat the record row still summarises to a harness id, and for a
 * pre-pivot chat the doc entry is frozen - so nothing about a successful
 * `epic.updateChatRunSettings` / `epic.updateChatProfile` reaches this cache on
 * its own. Without this, changing a model or profile in the composer leaves
 * mounted consumers showing the old values because a fresh cached entry does
 * not refetch merely because an observer is present.
 *
 * Method-scoped rather than per chat: the key carries the params AND the viewer,
 * so a `chatId`-precise invalidation would have to reconstruct both, and the
 * entries this drops are single small tuples refetched only while a passive
 * consumer needs them.
 */
export function invalidateChatRunSettings(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.getChatRunSettings"),
  });
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(hostId, "epic.getChatRunSettingsBatch"),
  });
}
