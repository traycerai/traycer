import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryObserverRefetchErrorResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  toHostRpcError,
  type HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readCloudChat,
  type CloudChatRead,
} from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import {
  decodeCloudChatPayload,
  type CloudChatPayloadBytes,
} from "@/lib/chats/cloud-chat-payloads";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useHostQuery,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import { useEnvironmentArmChats } from "@/hooks/environment/use-environment-arms";
import {
  retainKnownCloudChatPublicIds,
  uniteTaskChats,
} from "@/lib/chats/compose-task-chat-list";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  cloudChatListCacheKeyIdentity,
  type CachedCloudChatList,
} from "@/lib/chats/cloud-chat-list-cache";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  cloudChatReadRefusedWithoutVerdict,
  createHostCloudChatReadPort,
} from "@/lib/chats/cloud-chat-read-port";
import { activeChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import { cloudChatQueryKeys } from "@/lib/query-keys/cloud-chat-query-keys";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  authorizesCloudCapability,
  type AuthState,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { newestIngestFenceIdentity } from "@/stores/epics/open-epic/ingest-fence-identity";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/**
 * The cloud-chat read hooks.
 *
 * Everything here is VIEWER-scoped, and that is a privacy requirement rather
 * than a caching nicety: these responses are the caller's ACL-filtered view and
 * include the caller's own private chats, so two viewers on one installation
 * have different correct answers. The signed-in user id therefore rides every
 * key (see `cloud-chat-query-keys.ts`), and every hook disables itself when no
 * viewer is resolved - there is no such thing as an unattributed cloud read.
 *
 * Every hook here also disables itself when the session holds no cloud verdict
 * (see {@link useCloudChatHasCloudAuthorization}). A resolved viewer is not an
 * authorization: `unverified` carries an identity read off this device's disk
 * precisely so the LOCAL plane stays readable, and these four methods are the
 * cloud one. The read gate has a destructive companion - see
 * {@link cloudChatListAuthorizesRecordSweep}, which must be handed the same
 * answer, and which is the reason gating the reads alone would have made things
 * worse rather than better.
 *
 * No hook here attaches a toast. Every consumer is an inline surface: a list
 * section that hides itself, a dialog that states its refusal in place. A toast
 * would announce an older host as an error, which is the one thing the
 * degrade-to-unsupported story exists to avoid.
 */

/**
 * The signed-in viewer's id, as the key component these reads must carry.
 *
 * `""` when no identity is resolved, which callers turn into a disabled query
 * rather than an unattributed request. Exported so anything invalidating these
 * slots derives the same value from the same place - a second spelling of "who
 * is viewing" would eventually disagree with this one.
 */
export function useCloudChatViewerId(): string {
  return useAuthStore(cloudChatViewerIdOf);
}

/** {@link useCloudChatViewerId} read once, outside a render. */
export function readCloudChatViewerId(): string {
  return cloudChatViewerIdOf(useAuthStore.getState());
}

function cloudChatViewerIdOf(state: AuthState): string {
  return state.contextMetadata?.userId ?? "";
}

/**
 * Whether this session may SPEND the account's cloud capability, which every
 * read in this module does.
 *
 * Deliberately NOT folded into {@link useCloudChatViewerId}. That helper answers
 * "who is viewing", and `unverified` has an answer to that - an identity read
 * off this device's credentials file - which the LOCAL chat-registry reads keyed
 * by the same viewer still need.
 *
 * The reads below are the other half: `epic.listCloudChats`,
 * `epic.resolveCloudChatHead`, `epic.listCloudChatPayloads` and
 * `epic.readCloudChatPayload` all reach the account's servers on a bearer the
 * cloud has stopped vouching for, so they take this test in addition to the
 * viewer one.
 *
 * Exported because {@link cloudChatListAuthorizesRecordSweep}'s callers must
 * hand it the SAME answer these queries were gated on - a second spelling at a
 * consumer would eventually disagree with this one, and the direction it would
 * disagree in is "authorize a sweep the list was never allowed to inform".
 */
export function useCloudChatHasCloudAuthorization(): boolean {
  return useAuthStore((state) => authorizesCloudCapability(state.status));
}

/** What {@link useCloudChatList} has of the list, for a reader it is handed to. */
export type CloudChatListAnswer = Pick<
  UseQueryResult<CachedCloudChatList, HostRpcError>,
  "data" | "errorUpdateCount" | "isFetching" | "refetch"
>;

export interface UseCloudChatListArgs {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly taskId: string;
  readonly enabled: boolean;
  /** A review dialog owns this inventory for the lifetime of its mounted view. */
  readonly dialogId?: string;
}

/**
 * A task's cloud chats: every `task`-visible chat plus the viewer's OWN private
 * ones, from every host they have ever used - and, for a member of a team
 * environment the task is attached to, the chats that environment owns
 * (`TASK_CHAT_LIST_COMPOSED_VIEW`), united by identity triple.
 *
 * Not polled after success. A published head changes only when its owning host
 * publishes again and this reader has no signal for that, so a success cadence
 * would spend requests on a list that is almost always identical. A generic
 * transient transport failure, however, retries on TanStack's capped
 * exponential backoff for as long as an observer needs the answer: record
 * absence cannot be classified without it, and otherwise a startup failure
 * remains stranded until the tab remounts. Host/auth transitions and transport
 * recovery also invalidate the host-scoped key and retry it immediately.
 */
export function useCloudChatList(
  args: UseCloudChatListArgs,
): UseQueryResult<CachedCloudChatList, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const params = useMemo(() => ({ taskId: args.taskId }), [args.taskId]);
  const deletions = useCloudChatDeletions();
  const armChats = useEnvironmentArmChats(args.enabled ? args.taskId : "");
  const select = useCallback(
    (data: CachedCloudChatList): CachedCloudChatList => {
      const viewer = retainKnownCloudChatPublicIds(data.chats, armChats);
      const united = uniteTaskChats<CloudChatSummaryV17>(viewer, armChats);
      const chats = filterDeletedCloudChats(united, deletions);
      return chats === data.chats ? data : { ...data, chats: [...chats] };
    },
    [armChats, deletions],
  );
  const viewerList = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "epic.listCloudChats",
    CachedCloudChatList,
    number
  >({
    // The one shared spelling of this key's viewer component -
    // `cloudChatListQueryKey` (the imperative reader's builder) appends the
    // same call to the same base, which is what keeps the two sides of that
    // seam from drifting.
    cacheKeyIdentity:
      args.dialogId === undefined
        ? cloudChatListCacheKeyIdentity(viewerUserId)
        : [
            ...cloudChatListCacheKeyIdentity(viewerUserId),
            "move-review",
            args.dialogId,
          ],
    client: args.client,
    method: "epic.listCloudChats",
    params,
    // The verdict is re-read at DISPATCH, as the head, part and payload reads
    // do (see `cloudVerdictPreflight`).
    preflight: cloudVerdictPreflight("epic.listCloudChats"),
    captureRequestContext: newestIngestFenceIdentity,
    mapResponse: ({ response, queryClient, queryKey, requestContext }) => {
      const held = queryClient.getQueryState<CachedCloudChatList>(queryKey);
      return {
        ...response,
        chats: [
          ...retainKnownCloudChatPublicIds(
            response.chats,
            held?.data?.chats ?? [],
          ),
        ],
        lastRead: {
          chats: response.chats,
          askedIn: requestContext ?? 0,
          failuresBefore: held?.errorUpdateCount ?? 0,
        },
      };
    },
    options: {
      select,
      enabled:
        args.enabled &&
        cloudAuthorized &&
        args.taskId.length > 0 &&
        viewerUserId.length > 0,
      staleTime: 30_000,
      ...(args.dialogId === undefined ? {} : { gcTime: 0 }),
      // Only transport failures (or fatal frames explicitly marked retryable)
      // can recover without a user decision. Authorization, compatibility and
      // semantic refusals are terminal; an older host's E_HOST_UNSUPPORTED is
      // also the authoritative doc-only answer. TanStack caps the delay at
      // 30s, so a prolonged outage costs a bounded request cadence and a
      // recovered list heals without a remount.
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
  // The arm is its own source: when the viewer's list failed (this host
  // cannot serve it, or it gave up), the team environments' chats still show.
  // The result stays an error, so nothing that waits on the viewer's own
  // answer - the record sweep above all - reads the arm rows as that answer.
  const armOnly = useMemo(
    () => filterDeletedCloudChats(armChats, deletions),
    [armChats, deletions],
  );
  return useMemo(() => {
    if (
      !viewerList.isError ||
      viewerList.data !== undefined ||
      armOnly.length === 0
    ) {
      return viewerList;
    }
    const withArm: QueryObserverRefetchErrorResult<
      CachedCloudChatList,
      HostRpcError
    > = {
      ...viewerList,
      data: { chats: [...armOnly] },
      isLoadingError: false,
      isRefetchError: true,
    };
    return withArm;
  }, [viewerList, armOnly]);
}

/**
 * Whether a cloud-chat list has ANSWERED - including the answer "nothing is
 * going to ask".
 *
 * Two surfaces make a decision that is only sound once this list is in hand: the
 * canvas's record-liveness sweep (an in-flight list reads every cloud row as
 * absent, so it would reap exactly the never-adopted chats the exemption exists
 * for) and the sidebar's "No agents yet." state (a task whose only agents are
 * remote is not empty).
 *
 * `isSuccess || isError` alone is NOT it: this query disables itself when there
 * is no client or no resolved viewer, and a disabled query never reaches either
 * flag - so a consumer gating on them waits forever for a response nobody will
 * send. A query that will not run has given its final answer.
 *
 * ## `cloudAuthorized`, and why it is required here too
 *
 * As in {@link cloudChatListAuthorizesRecordSweep}, `!query.isEnabled`
 * conflates two disabled states. Lack of a client or viewer means
 * "nothing will ever answer", which is a final answer. Disabled for
 * want of AUTHORIZATION is "the answer exists and this session may not ask for
 * it", which is not settled at all.
 *
 * Show unauthorized separately so remote-only tasks cannot appear empty.
 */
export function isCloudChatListSettled(
  query: Pick<
    UseQueryResult<unknown, HostRpcError>,
    "isEnabled" | "isSuccess" | "isError"
  >,
  cloudAuthorized: boolean,
): boolean {
  if (!cloudAuthorized) return false;
  return !query.isEnabled || query.isSuccess || query.isError;
}

/**
 * Whether the cloud-chat list's answer can authorize DESTROYING things -
 * specifically the canvas's record-liveness sweep, which closes tabs it
 * cannot prove alive and is not undone by a later, better answer.
 *
 * Stricter than {@link isCloudChatListSettled} in exactly one arm: a FAILED
 * list is a settled answer but not an authorizing one. A transient transport
 * failure that exhausted its retries has produced no evidence about any chat,
 * and treating its `data === undefined` as "no cloud rows" is what would reap
 * every restored same-host record-less tab the exemption exists to keep. The
 * one error that does authorize is `E_HOST_UNSUPPORTED`: an older host will
 * keep answering it forever, there are no cloud rows to consult through it,
 * and record policing on local records alone is that host's correct
 * pre-cloud-list behavior. A disabled query authorizes for the same reason it
 * settles - nothing will ever answer, and the sweep cannot wait forever.
 *
 * ## Why `cloudAuthorized` is a REQUIRED second argument
 *
 * The two disabled cases are genuinely different and cannot be told apart from
 * `isEnabled`: disabled for want of a viewer or a task id means nothing will
 * ever answer, so policing on local records is the whole truth available;
 * disabled for want of AUTHORIZATION means the cloud rows exist and this
 * session merely may not look at them, which is exactly the ignorance the
 * failed-list arm already refuses to destroy on. So this arm fails closed:
 * absent authorization, no sweep, and the never-adopted tabs stay open until a
 * verdict returns and the list can answer for them.
 *
 * Required, not defaulted: a permissive default is how the second consumer of a
 * predicate inherits an answer nobody made for it, and both consumers here
 * close things that a later, better answer does not reopen.
 */
export function cloudChatListAuthorizesRecordSweep(
  query: Pick<
    UseQueryResult<unknown, HostRpcError>,
    "isEnabled" | "isSuccess" | "isError" | "error"
  >,
  cloudAuthorized: boolean,
): boolean {
  if (!cloudAuthorized) return false;
  if (!query.isEnabled || query.isSuccess) return true;
  return (
    query.isError &&
    query.error !== null &&
    isUnservedMethodCode(query.error.code)
  );
}

export interface UseCloudChatReadArgs {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly retryId?: string | undefined;
  /**
   * The full identity TRIPLE, or `null` to disable. `chatId` alone is NOT an
   * identity - it is host-minted and two hosts can produce the same one under a
   * task - so this hook takes nothing narrower.
   */
  readonly identity: CloudChatIdentity | null;
  readonly expectedOwnerHostId?: string | undefined;
  readonly enabled: boolean;
  /**
   * The head digest the epic's RECORD row carries for this chat
   * (`useEpicChatRecordHead`), or `null` when it carries none. Joins the
   * query key - see "one read per HEAD" below.
   */
  readonly recordHeadSha256: string | null;
}

// Normal readers share one request. An explicit retry must make progress
// even when another observer keeps that request alive.
export function copyReadKey(
  key: readonly unknown[],
  retryId: string | undefined,
): readonly unknown[] {
  return retryId === undefined ? key : [...key, { retryId }];
}

/**
 * One published chat: resolved, gated, fetched, verified and assembled.
 *
 * ## Why this is a bare `useQuery` rather than `useHostQuery`
 *
 * `useHostQuery` models ONE method with ONE params object, which is the right
 * shape for every other host read. This is a pipeline: one `resolveHead`, then
 * a fan-out of `readCloudChatPart` whose size and membership are decided by a
 * document that arrives mid-flight. There is no single method to name, and
 * pretending otherwise would put a key on the cache that describes a request
 * nobody makes. Host scoping, the viewer component, and the null-client gate are
 * all still here - they are just spelled out instead of inherited.
 *
 * ## The interesting outcomes are DATA
 *
 * `unpublished`, `needs-newer-app`, `ambiguous-identity` and `corrupt` are
 * success values, because each has a different remedy and none of them is a
 * transport failure. Only a genuine RPC failure lands in `query.error`, which is
 * what keeps a chat that is one reconnect away from readable out of the cache as
 * a permanent refusal.
 *
 * ## One read per HEAD, and one per open
 *
 * The RECORD row's head digest is part of the key (`""` when the row has
 * none). The epic's record table learns of a new publication from the host's
 * record stream, at completed-turn granularity, so a new digest is a new key
 * and the read re-resolves - with no polling anywhere: `staleTime: Infinity`
 * still holds for each key, so a mounted observer never refetches the head it
 * is on. The tile applies the new read into its existing store in place; a
 * key change here is what drives that, and a superseded key's settled result
 * never reaches the tile because the observer has already moved on.
 *
 * `gcTime: 0` is what makes "picked up by reopening" true rather than merely
 * intended for the case the digest cannot cover - a record row that carries
 * no head (an older owner host, or a feed upsert that has not arrived). The
 * surface unmounts when it closes, so this query loses its last observer and
 * is dropped immediately; the next open finds no entry and resolves the head
 * again. WITHOUT it, `staleTime: Infinity` answers every reopen out of
 * memory - the reader opens H1, the owning device publishes H2, and the
 * reopen renders H1 having made zero requests. It also drops a superseded
 * key's entry the moment its observer leaves, so a burst of heads does not
 * accumulate assembled transcripts.
 *
 * Chosen over invalidating on the surface's open transition because it needs
 * no caller to remember: any surface that mounts this hook gets one read per
 * mount lifecycle by construction. It also avoids the double fetch an on-mount
 * invalidation causes on a COLD open, and the stale-then-fresh flash a
 * post-render invalidation causes on a warm one.
 *
 * Dropping the assembled chat costs nothing to re-derive but the head: the
 * PARTS are content-addressed and live in a store this query does not own, so a
 * new head after one turn fetches the head and one tail shard. That is
 * measured as a request count in `cloud-chat-head-keyed-read.test.tsx`, not
 * inferred.
 */
export function useCloudChatRead(
  args: UseCloudChatReadArgs,
): UseQueryResult<CloudChatRead, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { client, identity, expectedOwnerHostId } = args;
  const hostId = useRequesterHostId(client);

  // The second read depends on the first result, unavailable at key creation.
  const run = async ({
    signal,
  }: {
    readonly signal: AbortSignal;
  }): Promise<CloudChatRead> => {
    if (client === null || identity === null) {
      throw new Error("Cloud chat read ran without a client or an identity");
    }
    try {
      const port = createHostCloudChatReadPort(
        args.retryId === undefined
          ? client
          : {
              request: (method, params) =>
                client.requestWithOptions(method, params, {
                  copyReadRetryId: args.retryId,
                  idempotencyKey: null,
                  responseTimeoutMs: null,
                  requiredHostMethodVersion: null,
                  signal,
                }),
            },
        () =>
          !signal.aborted &&
          authorizesCloudCapability(useAuthStore.getState().status),
        signal,
      );
      const head =
        expectedOwnerHostId === undefined
          ? null
          : await port.resolveHead(identity);
      const row = head?.chat;
      if (
        row !== null &&
        row !== undefined &&
        (row.identity.taskId !== identity.taskId ||
          row.identity.chatId !== identity.chatId ||
          row.identity.ownerUserId !== identity.ownerUserId ||
          row.ownerHostId !== expectedOwnerHostId)
      ) {
        return {
          chat: null,
          outcome: { kind: "ambiguous-identity", resolvedOwnerUserId: null },
        };
      }
      return await readCloudChat({
        identity,
        // The verdict is re-read by the port before every head and part
        // request: `enabled` below stops the next read, not the fan-out of
        // part reads already running when a session is demoted. The read's
        // own signal goes with it: a reader that unmounts mid-read (its chat
        // set aside, its tab closed) cancels the query, and no later head or
        // part request is sent for it.
        port:
          head === null
            ? port
            : { ...port, resolveHead: () => Promise.resolve(head) },
        // Resolved per read, not captured at module load: sign-out DROPS the
        // store (an already-opened `Cache` handle survives its own deletion, and
        // the no-Cache-API fallback is not in `CacheStorage` at all), so a
        // module-level binding would go on serving the previous account's bytes.
        cache: activeChatPartCache(),
        sha256Hex: webCryptoSha256Hex,
      });
    } catch (error) {
      // The pipeline lets transport failures propagate unchanged so the two can
      // be told apart; this is where the renderer's error channel gets the
      // typed shape it declares.
      //
      // A genuine RPC failure arrives ALREADY typed and carrying its own
      // method, and `toHostRpcError` returns it untouched - so the label below
      // never mislabels a wire failure. It applies only to the residue: a bug
      // in the reader, or bytes that would not decode. Naming the pipeline's
      // first call is the closest honest answer for those, since by then
      // nothing knows which of the fan-out threw.
      throw toHostRpcError(error, "epic.resolveCloudChatHead");
    }
  };

  const readKey = cloudChatQueryKeys.read(
    hostId,
    viewerUserId,
    identity ?? { taskId: "", chatId: "", ownerUserId: "" },
    args.recordHeadSha256 ?? "",
  );
  return useQuery<CloudChatRead, HostRpcError>(
    queryOptions<CloudChatRead, HostRpcError>({
      queryKey: copyReadKey(
        expectedOwnerHostId === undefined
          ? readKey
          : [...readKey, expectedOwnerHostId],
        args.retryId,
      ),
      queryFn: run,
      enabled:
        args.enabled &&
        cloudAuthorized &&
        client !== null &&
        identity !== null &&
        viewerUserId.length > 0,
      staleTime: Infinity,
      // See the note above: this is the half that makes a reopen a new read.
      gcTime: 0,
      retry: (failureCount, error) =>
        !isUnservedMethodCode(error.code) && failureCount < 2,
    }),
  );
}

/**
 * Which of a chat's payloads this reader may fetch.
 *
 * Runs ALONGSIDE the read rather than after it, because the answer is needed
 * before presentation: the presenter's payload resolver is synchronous, so the
 * fetchable set has to be in hand while the transcript is built. Waiting for the
 * read would serialize two round trips for no gain - both need only the
 * identity.
 *
 * `staleTime: 0`, unlike the read beside it, and the asymmetry is the
 * publisher's ordering rather than a preference: the head is committed FIRST and
 * the heavy content follows, so a reader arriving inside that window gets a
 * truthful empty-or-partial list for a chat that never changes again. Cached
 * forever, that honest "not yet" would become a permanent one.
 *
 * Not retried, unlike its siblings: the transcript WAITS on this answer, so a
 * retry window is time the reader spends on a skeleton for a chat that is
 * already fully downloaded. Failing fast degrades to the markers this surface
 * rendered before the channel existed.
 *
 * ## The short list heals on REOPEN and on a HEAD EDGE, and on nothing else
 *
 * What `staleTime: 0` buys is exactly one thing: the next mount of this key
 * refetches rather than being served the short answer. It is not a heal for a
 * reader already sitting on the transcript. The app's QueryClient sets
 * `refetchOnWindowFocus: false` and `refetchOnReconnect: false` and this query
 * does not opt out, so nothing fires while a mounted reader stays put - a
 * payload that lands seconds after the head keeps its "stored on the
 * originating device" marker until the surface is reopened or the key is
 * explicitly invalidated.
 *
 * The one explicit invalidation is the record row's head digest CHANGING
 * under a mounted reader (`recordHeadSha256`, the same edge the head read
 * keys on): a new publication commits its head first and its payloads after,
 * so the list is re-asked once per edge and the markers for payloads
 * published with the new head heal along with the transcript. It does NOT
 * heal a late payload on its own. Another head change or remount can.
 *
 * HOST_METHOD_POLL_TABLE owns polling. This response gives no completion
 * signal. Missing payloads may be local-only, too large, unreadable or from
 * an older publisher. New turns can refresh publishedAt, and browser clock
 * skew makes server timestamps unreliable. The reader cannot infer the
 * publisher's retry and parking schedule.
 *
 * ## What the host would have to emit instead
 *
 * The publisher tracks outstanding payloads. A remote reader would need
 * that signal on the cloud row because local backup status describes the
 * host being queried. To preserve older contracts, use a new major with a
 * bridge or an optional method.
 *
 * The four refetch rules - one request per mount with no
 * interval behind it, a remount that refetches, a focus event that does not,
 * and one refetch per head edge - are pinned in
 * `__tests__/cloud-chat-payload-list-healing.test.tsx`.
 */
export function useCloudChatPayloadList(
  args: UseCloudChatReadArgs,
): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.listCloudChatPayloads">,
  HostRpcError
> {
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { identity, recordHeadSha256 } = args;
  // Memoize by field because callers can recreate identity on every render.
  const params = useMemo(
    () => ({
      taskId: identity?.taskId ?? "",
      chatId: identity?.chatId ?? "",
      ownerUserId: identity?.ownerUserId ?? "",
    }),
    [identity?.taskId, identity?.chatId, identity?.ownerUserId],
  );
  // The head-edge heal. The digest is deliberately NOT in this query's key:
  // the list is `staleTime: 0` already, so a key change would refetch just
  // the same while also dropping the served answer and holding the
  // transcript on a skeleton (presentation waits on this list settling)
  // for the length of the round trip. Invalidating the one key instead
  // keeps the previous answer in hand while the refetch runs, which is the
  // same "previous copy stays rendered" contract the tile keeps for the head
  // read. The host id comes from the SAME readiness source `useHostQuery`
  // keys on, so the invalidation and the key cannot name different hosts.
  //
  // The invalidation is preceded by an explicit CANCEL because of how a query
  // with no data yet dedupes: `invalidateQueries` only cancels-and-restarts an
  // in-flight fetch when the query already holds data, and otherwise joins
  // the request in flight. So a head edge arriving while the INITIAL list
  // request is still pending would be swallowed - the old response lands,
  // clears the invalidation, and the new head renders against an obsolete
  // list until another edge or a reopen. Cancelling first (reverting to the
  // pre-fetch state, so served data stays served) makes the refetch a fresh
  // request in both cases; an idle query makes the cancel a no-op.
  const queryClient = useQueryClient();
  const readiness = useReactiveHostReadiness(args.client);
  const invalidationHostId = readiness.hostId;
  const lastHeadRef = useRef(recordHeadSha256);
  useEffect(() => {
    if (lastHeadRef.current === recordHeadSha256) return;
    lastHeadRef.current = recordHeadSha256;
    const queryKey = hostQueryKeys.method<
      HostRpcRegistry,
      "epic.listCloudChatPayloads"
    >(invalidationHostId, "epic.listCloudChatPayloads", params);
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
  }, [invalidationHostId, params, queryClient, recordHeadSha256]);
  return useHostQuery<HostRpcRegistry, "epic.listCloudChatPayloads">({
    cacheKeyIdentity: copyReadKey([viewerUserId], args.retryId),
    copyReadRetryId: args.retryId,
    client: args.client,
    method: "epic.listCloudChatPayloads",
    params,
    options: {
      ...(args.retryId === undefined ? {} : { gcTime: 0 }),
      enabled:
        args.enabled &&
        cloudAuthorized &&
        identity !== null &&
        viewerUserId.length > 0,
      staleTime: 0,
      retry: false,
    },
  });
}

/**
 * One payload's bytes, fetched on demand and VERIFIED before anyone can render
 * them.
 *
 * `enabled` is the whole point of the on-demand part: a transcript can name many
 * payloads, and a chat with fifty file changes would otherwise spend a hundred
 * requests on content nobody looked at.
 *
 * ## Why the decode lives in the queryFn
 *
 * Fetch and verify in one operation so nothing
 * downstream of this hook can obtain payload bytes that have not been hashed
 * against the address they were requested by. That is the same shape the shard
 * path already has, where `assembleChat` owns fetch-and-verify together.
 *
 * A bare `useQuery` rather than `useHostQuery` for that reason alone - the
 * latter's job is to return a method's response, and the response is precisely
 * what must not escape.
 *
 * `staleTime: Infinity` is safe here in a way it rarely is: a payload is
 * content-addressed, so the ref in the key names immutable bytes. `gcTime` is
 * left at its default, unlike the head read - there is no newer version of
 * these bytes to discover, which is the whole difference between an address and
 * a pointer.
 */
export function useCloudChatPayload(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly identity: CloudChatIdentity | null;
  readonly ref: { readonly kind: string; readonly sha256: string } | null;
  readonly enabled: boolean;
}): UseQueryResult<CloudChatPayloadBytes, HostRpcError> {
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { client, identity, ref } = args;
  const hostId = useRequesterHostId(client);

  const run = async (): Promise<CloudChatPayloadBytes> => {
    if (client === null || identity === null || ref === null) {
      throw new Error("Cloud chat payload read ran without its inputs");
    }
    // The verdict is re-read at DISPATCH, not only in `enabled` below. A
    // `refetch()` is a caller override of `enabled` in TanStack v5, and the
    // published-chat surfaces expose exactly that as their Retry action for a
    // failed side - so a Retry still rendered after a demotion would otherwise
    // send this read on the retained host credential. Same refusal, same
    // shape, as the port `useCloudChatRead` reads through.
    if (!authorizesCloudCapability(useAuthStore.getState().status)) {
      throw cloudChatReadRefusedWithoutVerdict("epic.readCloudChatPayload");
    }
    // Same normalization boundary as `useCloudChatRead`: the decode's own
    // rejections (a digest mismatch, `crypto.subtle` unavailable) are plain
    // Errors, and this query's declared error type - which the `retry`
    // predicate below reads `.code` off - is `HostRpcError`. An RPC failure
    // arrives already typed and passes through untouched.
    try {
      const response = await client.request("epic.readCloudChatPayload", {
        ...identity,
        ref: { kind: ref.kind, sha256: ref.sha256 },
      });
      return await decodeCloudChatPayload(response, ref, webCryptoSha256Hex);
    } catch (error) {
      throw toHostRpcError(error, "epic.readCloudChatPayload");
    }
  };

  return useQuery<CloudChatPayloadBytes, HostRpcError>(
    queryOptions<CloudChatPayloadBytes, HostRpcError>({
      queryKey: cloudChatQueryKeys.payload(
        hostId,
        viewerUserId,
        identity ?? { taskId: "", chatId: "", ownerUserId: "" },
        ref ?? { kind: "", sha256: "" },
      ),
      queryFn: run,
      enabled:
        args.enabled &&
        cloudAuthorized &&
        client !== null &&
        identity !== null &&
        ref !== null &&
        viewerUserId.length > 0,
      staleTime: Infinity,
      retry: (failureCount, error) =>
        !isUnservedMethodCode(error.code) && failureCount < 2,
    }),
  );
}
