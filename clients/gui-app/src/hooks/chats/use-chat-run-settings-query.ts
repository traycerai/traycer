import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  hashKey,
  useQueries,
  useQueryClient,
  type QueryClient,
  type QueryKey,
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
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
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
  const requestUserId = useRequestContextUserId(args.client);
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
      enabled: canQuery && useBatch && requestUserId === viewerUserId,
      ...RUN_SETTINGS_QUERY_OPTIONS,
      retry: (failureCount, error) =>
        args.client?.getRequestContextUserId() === viewerUserId &&
        RUN_SETTINGS_QUERY_OPTIONS.retry(failureCount, error),
    },
    preflight: () => {
      if (args.client?.getRequestContextUserId() !== viewerUserId) {
        throw hostClientUnavailableError(BATCH_METHOD);
      }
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

/** A chat's answer, and the harness its row listed then. */
interface AnsweredChatRead extends ListedChatRead {
  readonly settings: GetChatRunSettingsResponse["settings"];
}

/** Answers by host id, then chat id. */
export type ChatRunSettingsByHost = ReadonlyMap<
  string,
  ReadonlyMap<string, AnsweredChatRead>
>;

const NO_ANSWERS: ChatRunSettingsByHost = new Map();

const BATCH_METHOD = "epic.getChatRunSettingsBatch";

interface ChatRunSettingsChunk {
  readonly hostIndex: number;
  readonly hostId: string;
  readonly chats: ReadonlyArray<ListedChatRead>;
  readonly params: HostRequestSpec<
    HostRpcRegistry,
    typeof BATCH_METHOD
  >["params"];
  readonly queryKey: QueryKey;
  readonly hash: string;
}

const NO_CHAT_RUN_SETTINGS_CHUNKS: ReadonlyArray<ChatRunSettingsChunk> = [];

/**
 * Persisted run-settings tuples for chats on several hosts, each asked of the
 * chat's own host with `epic.getChatRunSettingsBatch`.
 *
 * - **Chunks.** One request per {@link GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS}
 *   chats, in the order each host's `chats` give, so a host holding more
 *   than that is asked in several. A caller that appends new chats at the
 *   end moves only the last chunk's key when one arrives.
 * - **Answers.** A chat keeps its answer while it stays on its listed
 *   harness, whoever comes or goes beside it ({@link useHeldAnswers}).
 * - **Freshness.** A chunk is re-asked whenever one of its chats is seen
 *   listed on another harness or the chunk reattaches. An unobserved return
 *   to the same harness does not establish that its model stayed the same.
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
 * the chat's own until the chunk succeeds again. The Office-only cache identity
 * includes the viewer. It shares the method scope of {@link useChatRunSettingsBatch}, so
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
  const officeIdentity = useMemo(
    () => ["office", viewerUserId],
    [viewerUserId],
  );
  const chunks = useMemo<ReadonlyArray<ChatRunSettingsChunk>>(
    () =>
      hosts.flatMap((host, hostIndex) =>
        chunksOf(host.chats, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map(
          (chats) => {
            const params = {
              epicId,
              chatIds: chats.map((chat) => chat.chatId),
            };
            const queryKey = [
              ...hostQueryKeys.method<HostRpcRegistry, typeof BATCH_METHOD>(
                host.hostId,
                BATCH_METHOD,
                params,
              ),
              officeIdentity,
            ];
            return {
              hostIndex,
              hostId: host.hostId,
              chats,
              params,
              queryKey,
              hash: hashKey(queryKey),
            };
          },
        ),
      ),
    [epicId, hosts, officeIdentity],
  );
  const activeChunks = useMemo(
    () =>
      enabled
        ? chunks.filter((chunk) => {
            const requester = readiness[chunk.hostIndex];
            return (
              requester.hostId === chunk.hostId && requester.hasRpcEndpoint
            );
          })
        : NO_CHAT_RUN_SETTINGS_CHUNKS,
    [chunks, enabled, readiness],
  );
  const observations = useChunkObservations(queryClient, activeChunks);
  useReaskWhenCredentialsMatch(
    queryClient,
    activeChunks,
    clients,
    viewerUserId,
  );
  const combine = useCallback(
    (
      results: ReadonlyArray<
        UseQueryResult<GetChatRunSettingsBatchResponse, HostRpcError>
      >,
    ): ChatRunSettingsByHost => {
      const byHost = new Map<string, Map<string, AnsweredChatRead>>();
      results.forEach((result, index) => {
        const chunk = activeChunks[index];
        const data = result.data;
        if (
          data === undefined ||
          data === observations.get(chunk.hash)?.previousData
        ) {
          return;
        }
        const { hostId } = chunk;
        const byChatId =
          byHost.get(hostId) ?? new Map<string, AnsweredChatRead>();
        const settingsById = new Map(
          data.entries.map((entry) => [entry.chatId, entry.settings]),
        );
        for (const chat of chunk.chats) {
          const settings = settingsById.get(chat.chatId) ?? null;
          byChatId.set(chat.chatId, { ...chat, settings });
        }
        byHost.set(hostId, byChatId);
      });
      return byHost;
    },
    [activeChunks, observations],
  );
  const queries = activeChunks.map((chunk) => {
    const client = clients[chunk.hostIndex];
    const hostReadiness = readiness[chunk.hostIndex];
    const request: HostRequestSpec<HostRpcRegistry, typeof BATCH_METHOD> = {
      method: BATCH_METHOD,
      params: chunk.params,
      cacheKeyIdentity: officeIdentity,
    };
    return hostQueryOptions<
      HostRpcRegistry,
      typeof BATCH_METHOD,
      GetChatRunSettingsBatchResponse
    >(
      {
        client,
        requests: [request],
        cacheKeyIdentity: undefined,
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
  });
  const answered = useQueries({ queries, combine });
  return useHeldAnswers(activeChunks, answered, viewerUserId);
}

interface HeldAnswers {
  readonly viewerUserId: string;
  readonly chunks: ReadonlyArray<ChatRunSettingsChunk>;
  readonly answered: ChatRunSettingsByHost;
  readonly byHost: ChatRunSettingsByHost;
}

/**
 * What `chunks` have `answered`, and for a chat whose chunk is yet to answer
 * what it had before. A chunk is another one as soon as a chat comes or goes,
 * and has no answer then for the chats that stay.
 */
function useHeldAnswers(
  chunks: ReadonlyArray<ChatRunSettingsChunk>,
  answered: ChatRunSettingsByHost,
  viewerUserId: string,
): ChatRunSettingsByHost {
  const [held, setHeld] = useState<HeldAnswers>({
    viewerUserId,
    chunks: NO_CHAT_RUN_SETTINGS_CHUNKS,
    answered: NO_ANSWERS,
    byHost: NO_ANSWERS,
  });
  if (held.chunks === chunks && held.answered === answered) return held.byHost;
  const earlier = held.viewerUserId === viewerUserId ? held.byHost : NO_ANSWERS;
  const byHost = new Map<string, Map<string, AnsweredChatRead>>();
  for (const { hostId, chats } of chunks) {
    const byChatId = byHost.get(hostId) ?? new Map<string, AnsweredChatRead>();
    for (const { chatId, listedHarnessId } of chats) {
      const before = earlier.get(hostId)?.get(chatId);
      const answer =
        answered.get(hostId)?.get(chatId) ??
        (before?.listedHarnessId === listedHarnessId ? before : undefined);
      if (answer !== undefined) byChatId.set(chatId, answer);
    }
    byHost.set(hostId, byChatId);
  }
  setHeld({ viewerUserId, chunks, answered, byHost });
  return byHost;
}

/**
 * A credential round trip may cancel a cold chunk before its enabled flag
 * changes, or finish before a refused dispatch settles. Restart only this
 * observer's invalidated or unsettled chunks once the viewer returns. The
 * host has already cancelled outgoing work. Keep the viewer's settled answer
 * until another read succeeds, including an explicit absence of settings.
 */
function useReaskWhenCredentialsMatch(
  queryClient: QueryClient,
  chunks: ReadonlyArray<ChatRunSettingsChunk>,
  clients: ReadonlyArray<HostClient<HostRpcRegistry> | null>,
  viewerUserId: string,
): void {
  useEffect(() => {
    if (chunks.length === 0 || viewerUserId.length === 0) return;
    const offs = clients.map((client, index) =>
      client?.onChange((event) => {
        if (
          event.reason !== "auth-changed" ||
          client.getRequestContextUserId() !== viewerUserId
        ) {
          return;
        }
        for (const chunk of chunks) {
          if (chunk.hostIndex !== index) continue;
          void queryClient.invalidateQueries(
            {
              queryKey: chunk.queryKey,
              exact: true,
              predicate: ({ state }) =>
                state.isInvalidated || state.status !== "success",
            },
            // If readiness already started a read for the restored viewer,
            // let that read finish.
            { cancelRefetch: false },
          );
        }
      }),
    );
    return () => {
      for (const off of offs) off?.();
    };
  }, [chunks, clients, queryClient, viewerUserId]);
}

interface ChunkObservation {
  readonly chunk: ChatRunSettingsChunk;
  readonly previousData: GetChatRunSettingsBatchResponse | undefined;
  readonly reset: boolean;
}

interface ChunkObservations {
  readonly chunks: ReadonlyArray<ChatRunSettingsChunk>;
  readonly byHash: ReadonlyMap<string, ChunkObservation>;
}

/**
 * The query key tracks membership, not harness history. A new attachment must
 * re-read even when the cached tuple and listed harness agree. Keep the
 * superseded answer out of the join before the layout reset notifies observers.
 */
function useChunkObservations(
  queryClient: QueryClient,
  chunks: ReadonlyArray<ChatRunSettingsChunk>,
): ReadonlyMap<string, ChunkObservation> {
  const [held, setHeld] = useState<ChunkObservations>({
    chunks: NO_CHAT_RUN_SETTINGS_CHUNKS,
    byHash: new Map(),
  });
  let current = held;
  if (held.chunks !== chunks) {
    const byHash = new Map<string, ChunkObservation>();
    for (const chunk of chunks) {
      const previous = held.byHash.get(chunk.hash);
      if (
        previous !== undefined &&
        chunk.chats.every(
          (chat, index) =>
            chat.listedHarnessId ===
            previous.chunk.chats[index].listedHarnessId,
        )
      ) {
        byHash.set(chunk.hash, previous);
        continue;
      }
      const cached = queryClient.getQueryState<GetChatRunSettingsBatchResponse>(
        chunk.queryKey,
      );
      byHash.set(chunk.hash, {
        chunk,
        previousData: cached?.data,
        reset: cached !== undefined,
      });
    }
    current = { chunks, byHash };
    setHeld(current);
  }
  const { byHash } = current;
  const committed = useRef<ReadonlyMap<string, ChunkObservation>>(new Map());
  useLayoutEffect(() => {
    const previous = committed.current;
    committed.current = byHash;
    for (const [hash, observation] of byHash) {
      if (observation.reset && previous.get(hash) !== observation) {
        void queryClient.resetQueries({
          queryKey: observation.chunk.queryKey,
          exact: true,
        });
      }
    }
  }, [byHash, queryClient]);
  return byHash;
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
 * Refresh this host's run-settings tuples after a write.
 *
 * The host store is the only thing a settings write updates - for a
 * registry-only chat the record row still summarises to a harness id, and for a
 * pre-pivot chat the doc entry is frozen - so nothing about a successful
 * `epic.updateChatRunSettings` / `epic.updateChatProfile` reaches this cache on
 * its own. Without this, changing a model or profile in the composer leaves
 * mounted consumers showing the old values because a fresh cached entry does
 * not refetch merely because an observer is present.
 *
 * The method prefixes include both observer kinds across chat membership and
 * viewer keys. Cancel all matching reads before refetching active consumers.
 * A cold query would otherwise reuse its pre-write fetch, and cancelling
 * only one waiter could leave the old transport read alive.
 */
export function invalidateChatRunSettings(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  const readScopes: ReadonlyArray<QueryKey> = [
    hostQueryKeys.methodScope(hostId, "epic.getChatRunSettings"),
    hostQueryKeys.methodScope(hostId, BATCH_METHOD),
  ];
  void Promise.all(
    readScopes.map((queryKey) => queryClient.cancelQueries({ queryKey })),
  ).then(() =>
    Promise.all(
      readScopes.map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false }),
      ),
    ),
  );
}
