import { useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostNotificationsCopyDeltaV19,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateRequestV13,
  HostNotificationsIndicatorStateResponse,
  HostNotificationsIndicatorStateResponseV13,
} from "@traycer/protocol/host/notifications/contracts";
import {
  HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
  HOST_NOTIFICATIONS_INDICATOR_COPY_DELTA_MINOR,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useHostNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { useNotificationsServingHostId } from "@/hooks/host/use-notifications-serving-host-entry";
import { useNotificationResolveHostId } from "@/hooks/notifications/use-notification-host";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR } from "@/lib/notifications/notification-feed-mode";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";

/** No answer yet: nothing held, and not known to be the whole origin. */
const EMPTY_INDICATOR_STATE: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: null,
};

export type IndicatorFreshnessMode = "base" | "activity";

export interface UseHostNotificationIndicatorsArgs {
  readonly freshnessMode: IndicatorFreshnessMode;
  /**
   * The host to ASK. Required, and required to be explicit: this RPC is
   * computed over ONE host's SQLite rows, so an answer is only about the
   * entities that host owns. A caller that reaches for the app-wide active
   * host because it is the easy one to get is exactly how a chat bound to
   * another host ends up asking a machine that has never heard of it - and how
   * a host-minted id that two hosts happen to share lights the wrong surface.
   *
   * `null` means the NOTIFICATION host - the machine whose feed the
   * notification centre renders - which is the right answer only for a caller
   * whose ids are EPIC ids: an Epic is a shared cloud entity rather than a
   * host-owned record, so the question is "what does the centre's machine
   * hold about it". Only when no local host exists does resolution fall back
   * to the app-wide active client.
   *
   * Resolution stays INSIDE this hook rather than being hoisted to the caller,
   * because this module is the seam every consuming surface's test already
   * replaces. A caller that resolved its own client would reach the host
   * runtime around that seam, and every suite rendering such a surface would
   * have to start providing one.
   */
  readonly hostId: string | null;
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  /** Chat ids do not encode durable home; callers that select a home provide
   * their owning epic for exact partitioning. */
  readonly chatEpicIds?: Readonly<Record<string, string>>;
  readonly home?: "local";
  readonly enabled: boolean;
}

/**
 * How a host's answer stands against this client's cloud copy
 * (`indicatorState@1.3`; `other-host-copy-delta.ts`):
 *
 * - `released`: the request named no copy - the copy is served, this is the
 *   notification host (its feed stream carries the delta), the host is below
 *   `@1.3`, or the surface is not mixed. The answer folds as released.
 * - `awaiting`: the request named the copy's version and not every request
 *   has answered with the delta for it yet. None of this host's rows count
 *   until it has; its answer gives `pendingFork` alone.
 * - `delta`: every request answered with the delta for that version, merged.
 */
export type HostCopyDeltaReading =
  | { readonly kind: "released" }
  | { readonly kind: "awaiting" }
  | { readonly kind: "delta"; readonly delta: HostNotificationsCopyDeltaV19 };

const COPY_RELEASED: HostCopyDeltaReading = { kind: "released" };
const COPY_AWAITING: HostCopyDeltaReading = { kind: "awaiting" };

export interface HostNotificationIndicatorsQuery {
  readonly data: HostNotificationsIndicatorStateResponse;
  readonly copy: HostCopyDeltaReading;
  /** Every requested chunk has returned an answer in the current query. */
  readonly hasAnswer: boolean;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly error: HostRpcError | null;
  readonly refetch: () => Promise<void>;
  /**
   * The host that ANSWERED, so consumers can file the rows under it without
   * repeating the lookup - and, more to the point, without a second lookup
   * that could name a different machine than the one this request went to.
   * `null` when there is no notification host to ask.
   */
  readonly hostId: string | null;
}

/** {@link HostNotificationIndicatorsQuery} minus the field this hook adds
 * around `useHostQueries`, whose `combine` only sees the query results, plus
 * whether every request has its own answer (`useHeldForks`). */
type CombinedIndicatorResults = Omit<
  HostNotificationIndicatorsQuery,
  "hostId"
> & {
  readonly answered: boolean;
};

/**
 * One surface-level indicator observer. The visible ids are canonicalized and
 * split into cap-sized requests, so normal surfaces issue one RPC and very
 * large surfaces grow by bounded pages rather than one observer per row.
 * Epic chunks are crossed with chat chunks because every task aggregate must
 * receive the complete live-chat whitelist.
 */
export function useHostNotificationIndicators(
  args: UseHostNotificationIndicatorsArgs,
): HostNotificationIndicatorsQuery {
  // The caller-named owner when present; otherwise the NOTIFICATION host,
  // never the app-wide active one. A `null` caller is asking about the feed
  // the notification centre renders (`home: local` is a partition question
  // ABOUT that machine), and that centre is pinned to the local host - asked
  // of a different host it describes that host's local partition instead, so
  // indicators light for rows the feed does not hold and stay dark for rows
  // it does. The id-half hook keeps this null-safe in provider-less trees;
  // only when no local host exists does the resolver fall back to the
  // app-wide client, which is the pre-local-room behaviour.
  const notificationHostId = useNotificationResolveHostId();
  const resolvedHostId = args.hostId ?? notificationHostId;
  const client = useHostClientForHostId(resolvedHostId);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const copyVersion = useReportedCopyVersion({
    client,
    resolvedHostId,
    home: args.home,
  });
  const requests = useMemo(
    () =>
      indicatorRequests({
        epicIds: args.epicIds,
        chatIds: args.chatIds,
        chatEpicIds: args.chatEpicIds ?? {},
        home: args.home,
        copyVersion,
      }),
    [args.epicIds, args.chatIds, args.chatEpicIds, args.home, copyVersion],
  );
  const forkScope = useMemo(
    () => forkScopeIdentity(resolvedHostId, userId, requests),
    [resolvedHostId, userId, requests],
  );
  const [lastForks, setLastForks] = useState<LastForks | null>(null);
  const held = useMemo(
    () => (lastForks?.scope === forkScope ? heldForksOf(lastForks) : null),
    [lastForks, forkScope],
  );
  const combined = useHostQueries<
    HostRpcRegistry,
    "host.notifications.indicatorState",
    CombinedIndicatorResults
  >({
    client,
    requests: requests.map((params) => ({
      method: "host.notifications.indicatorState",
      params,
    })),
    cacheKeyIdentity:
      userId === null
        ? undefined
        : notificationsQueryKeys.indicatorIdentity(userId),
    // Third member of the same class as `clearAll` and `markAllRead`:
    // `indicatorState` has an EMPTY `downgradePathsFromLatest`, so a peer that
    // came back below `@1.1` STRIPS `home` and answers 200 with flags computed
    // over the whole origin - the indicator then claims unread and attention
    // state for rows the partitioned feed does not show, and the query caches
    // that as truth.
    //
    // The floor rides only a SELECTED request, so a whole-origin indicator
    // read pays nothing. Refusing costs the refresh, not the data: TanStack
    // keeps the last good response and retries, so the visible failure is a
    // stale dot rather than a confidently wrong one.
    //
    // A request naming the copy's version is held to `@1.3` the same way: a
    // peer that came back below it would strip the version and answer for
    // the whole origin, upgraded to `copyDelta: null`, and that answer would
    // sit cached under the versioned request beside its siblings' deltas. The
    // handshake's version then moves the read to a request naming none.
    requiredHostMethodVersion: (request) =>
      indicatorVersionFloor(request.params, args.home),
    options: {
      enabled: args.enabled && userId !== null,
      ...(args.freshnessMode === "activity"
        ? { staleTime: Infinity, refetchOnMount: "always" as const }
        : {}),
    },
    combine: (
      results: Array<
        UseQueryResult<HostNotificationsIndicatorStateResponseV13, HostRpcError>
      >,
    ) => ({
      data: mergeIndicatorResponses(
        results.map(
          (result, index) =>
            result.data ?? heldForkAnswer(held, requests[index]),
        ),
      ),
      copy: combinedCopyReading(results, copyVersion),
      answered:
        results.length > 0 &&
        results.every((result) => result.data !== undefined),
      hasAnswer:
        results.length > 0 &&
        results.every(
          (result) =>
            result.data !== undefined &&
            result.error === null &&
            !result.isFetching &&
            !result.isStale,
        ),
      isPending: results.some((result) => result.isPending),
      isFetching: results.some((result) => result.isFetching),
      error: firstSupportedHostError(results),
      refetch: async (): Promise<void> => {
        await Promise.all(results.map((result) => result.refetch()));
      },
    }),
  });
  // Recorded while rendering, React's pattern for state that follows a
  // render's own values: it changes only when an answer's open forks do, and
  // the re-render it schedules reads no other request's answer than this one.
  const answeredForks = combined.answered
    ? openForksSignature(combined.data)
    : null;
  if (
    answeredForks !== null &&
    (lastForks?.scope !== forkScope || lastForks.signature !== answeredForks)
  ) {
    setLastForks({ scope: forkScope, signature: answeredForks });
  }
  return useMemo(
    () => ({
      data: combined.data,
      copy: combined.copy,
      hasAnswer: combined.hasAnswer,
      isPending: combined.isPending,
      isFetching: combined.isFetching,
      error: combined.error,
      refetch: combined.refetch,
      hostId: resolvedHostId,
    }),
    [combined, resolvedHostId],
  );
}

/**
 * The open forks of the last answer every request gave, for the same host,
 * user and entities. A request that has no answer of its own yet - the copy's
 * version moved, or the lane began or stopped serving, so the request names
 * a different version - keeps showing them: fork truth is on that host's
 * notice board, not in the copy, and nothing else stands in for it while the
 * host is slow or unreachable. Only `pendingFork` is held; every other flag,
 * and any delta, waits for the new answer.
 */
interface LastForks {
  readonly scope: string;
  /** `openForksSignature` of that answer. */
  readonly signature: string;
}

interface HeldForks {
  readonly epicIds: ReadonlySet<string>;
  readonly chatIds: ReadonlySet<string>;
}

/** The host, user and requested entities, without the copy's version. */
function forkScopeIdentity(
  hostId: string | null,
  userId: string | null,
  requests: ReadonlyArray<HostNotificationsIndicatorStateRequestV13>,
): string {
  return JSON.stringify([
    hostId,
    userId,
    requests.map((request) => [
      request.epicIds,
      request.chatIds,
      request.home ?? null,
      request.chatEpicIds ?? null,
    ]),
  ]);
}

/** The ids an answer shows an open fork on, as a comparable string. */
function openForksSignature(
  data: HostNotificationsIndicatorStateResponse,
): string {
  return JSON.stringify([openForkIds(data.epics), openForkIds(data.chats)]);
}

function heldForksOf(last: LastForks): HeldForks {
  const [epicIds, chatIds] = JSON.parse(last.signature) as [
    ReadonlyArray<string>,
    ReadonlyArray<string>,
  ];
  return { epicIds: new Set(epicIds), chatIds: new Set(chatIds) };
}

function openForkIds(
  records: HostNotificationsIndicatorStateResponse["epics"],
): ReadonlyArray<string> {
  return Object.entries(records)
    .filter(([, state]) => state.pendingFork)
    .map(([id]) => id)
    .sort((left, right) => left.localeCompare(right));
}

const HELD_FORK_STATE: HostNotificationsIndicatorState = {
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: true,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: null,
};

/** One request's stand-in answer from `held`: its entities' open forks, and
 * not known to be the whole origin. */
function heldForkAnswer(
  held: HeldForks | null,
  request: HostNotificationsIndicatorStateRequestV13 | undefined,
): HostNotificationsIndicatorStateResponse | undefined {
  if (held === null || request === undefined) return undefined;
  return {
    epics: heldForkRecords(request.epicIds, held.epicIds),
    chats: heldForkRecords(request.chatIds, held.chatIds),
    complete: null,
  };
}

function heldForkRecords(
  ids: ReadonlyArray<string>,
  openForks: ReadonlySet<string>,
): HostNotificationsIndicatorStateResponse["epics"] {
  return Object.fromEntries(
    ids.filter((id) => openForks.has(id)).map((id) => [id, HELD_FORK_STATE]),
  );
}

/** `@1.1` for a selected request, `@1.3` for one naming the copy's version. */
function indicatorVersionFloor(
  params: HostNotificationsIndicatorStateRequestV13,
  home: "local" | undefined,
): RequiredHostMethodVersion | null {
  if (params.copyVersion !== null) {
    return {
      method: "host.notifications.indicatorState",
      version: {
        major: 1,
        minor: HOST_NOTIFICATIONS_INDICATOR_COPY_DELTA_MINOR,
      },
    };
  }
  if (home === undefined) return null;
  return {
    method: "host.notifications.indicatorState",
    version: {
      major: 1,
      minor: NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
    },
  };
}

/**
 * The copy version a read of `resolvedHostId` reports (`indicatorState@1.3`):
 * the cloud copy's feed version while that copy is not served
 * (`selectCloudLaneServing`), to a host other than the notification host
 * that negotiated `@1.3`, from a mixed-mode surface. `null` otherwise, and
 * the host answers as released.
 *
 * The notification host is left out because its feed stream already carries
 * the delta (`cloudLanePresence.copyVersion`), and its answer then gives
 * `pendingFork` alone. A host whose negotiation is not known yet is asked
 * without one, and is asked again with one once its handshake records
 * `@1.3`.
 */
function useReportedCopyVersion(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly resolvedHostId: string | null;
  readonly home: "local" | undefined;
}): number | null {
  const servingHostId = useNotificationsServingHostId();
  const negotiated = useHostNegotiatedMethodVersion(
    input.client,
    "host.notifications.indicatorState",
  );
  const staleCopyVersion = useCloudNotificationsStore((state) =>
    selectCloudLaneServing(state) ? null : state.copyVersion,
  );
  const reports =
    input.home === "local" &&
    input.resolvedHostId !== null &&
    input.resolvedHostId !== servingHostId &&
    offersCopyDelta(negotiated);
  return reports ? staleCopyVersion : null;
}

function offersCopyDelta(version: NegotiatedMethodVersion): boolean {
  if (version === null || version === false) return false;
  return (
    version.major === 1 &&
    version.minor >= HOST_NOTIFICATIONS_INDICATOR_COPY_DELTA_MINOR
  );
}

/**
 * Every request answered for `copyVersion`: their deltas, merged. The
 * requests cover the asked entities between them, and each answers its own
 * scope's keys, so the merge is their union: a key two crossed requests both
 * cover is classified alike in both.
 */
function combinedCopyReading(
  results: ReadonlyArray<
    UseQueryResult<HostNotificationsIndicatorStateResponseV13, HostRpcError>
  >,
  copyVersion: number | null,
): HostCopyDeltaReading {
  if (copyVersion === null || results.length === 0) return COPY_RELEASED;
  const deltas: HostNotificationsCopyDeltaV19[] = [];
  for (const result of results) {
    // No answer, or one without the delta for this version, is not an
    // answer for it. A request naming a version reaches only a `@1.3` peer
    // (`indicatorVersionFloor`), which always answers it with a delta.
    const delta = result.data?.copyDelta ?? null;
    if (delta === null || delta.copyVersion !== copyVersion) {
      return COPY_AWAITING;
    }
    deltas.push(delta);
  }
  return { kind: "delta", delta: mergeCopyDeltas(deltas, copyVersion) };
}

function mergeCopyDeltas(
  deltas: ReadonlyArray<HostNotificationsCopyDeltaV19>,
  copyVersion: number,
): HostNotificationsCopyDeltaV19 {
  if (deltas.length === 1) return deltas[0];
  const rows = new Map<string, HostNotificationsCopyDeltaV19["rows"][number]>();
  const patches = new Map<
    string,
    HostNotificationsCopyDeltaV19["patches"][number]
  >();
  const hiddenIds = new Set<string>();
  for (const delta of deltas) {
    for (const row of delta.rows) rows.set(row.id, row);
    for (const patch of delta.patches) patches.set(patch.entryId, patch);
    for (const id of delta.hiddenIds) hiddenIds.add(id);
  }
  return {
    rows: [...rows.values()],
    patches: [...patches.values()],
    hiddenIds: [...hiddenIds],
    copyVersion,
  };
}

export function indicatorRequests({
  epicIds,
  chatIds,
  chatEpicIds,
  home,
  copyVersion,
}: {
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  readonly chatEpicIds: Readonly<Record<string, string>>;
  readonly home: "local" | undefined;
  readonly copyVersion: number | null;
}): ReadonlyArray<HostNotificationsIndicatorStateRequestV13> {
  const epicChunks = chunkIds(epicIds);
  const chatChunks = chunkIds(chatIds);
  const request = (
    epicChunk: ReadonlyArray<string> | undefined,
    chatChunk: ReadonlyArray<string> | undefined,
  ): HostNotificationsIndicatorStateRequestV13 => {
    const chatIdsForRequest = [...(chatChunk ?? [])];
    const chatEpicIdsForRequest = Object.fromEntries(
      chatIdsForRequest.flatMap((chatId) => {
        // `Object.hasOwn` rather than an `=== undefined` compare: the map is a
        // plain `Record`, which TypeScript treats as TOTAL, so the compare
        // reads as dead code while being the only thing that keeps a chat
        // with no known parent epic out of the request.
        if (!Object.hasOwn(chatEpicIds, chatId)) return [];
        const epicId = chatEpicIds[chatId];
        return [[chatId, epicId]];
      }),
    );
    return {
      epicIds: [...(epicChunk ?? [])],
      chatIds: chatIdsForRequest,
      copyVersion,
      ...(home === undefined ? {} : { home }),
      ...(Object.keys(chatEpicIdsForRequest).length === 0
        ? {}
        : { chatEpicIds: chatEpicIdsForRequest }),
    };
  };
  if (epicChunks.length === 0) {
    return chatChunks.map((chatChunk) => request(undefined, chatChunk));
  }
  if (chatChunks.length === 0) {
    return epicChunks.map((epicChunk) => request(epicChunk, undefined));
  }
  // Epic chunks are CROSSED with chat chunks rather than paired index-wise:
  // every task aggregate must receive the complete live-chat whitelist, and a
  // chat id landing in a request without its epic would silently narrow that
  // epic's aggregate to the chats that happened to share its page.
  return epicChunks.flatMap((epicChunk) =>
    chatChunks.map((chatChunk) => request(epicChunk, chatChunk)),
  );
}

function chunkIds(
  ids: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  const sorted = [...new Set(ids)].sort((left, right) =>
    left.localeCompare(right),
  );
  return Array.from(
    {
      length: Math.ceil(sorted.length / HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP),
    },
    (_value, index) =>
      sorted.slice(
        index * HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
        (index + 1) * HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
      ),
  );
}

function mergeIndicatorResponses(
  answers: ReadonlyArray<HostNotificationsIndicatorStateResponse | undefined>,
): HostNotificationsIndicatorStateResponse {
  const responses = answers.filter(
    (response): response is HostNotificationsIndicatorStateResponse =>
      response !== undefined,
  );
  if (responses.length === 0) return EMPTY_INDICATOR_STATE;
  return {
    epics: responses.reduce(
      (combined, response) =>
        mergeEntityIndicatorStates(combined, response.epics),
      EMPTY_INDICATOR_STATE.epics,
    ),
    chats: responses.reduce(
      (combined, response) =>
        mergeEntityIndicatorStates(combined, response.chats),
      EMPTY_INDICATOR_STATE.chats,
    ),
    complete: combinedCompleteness(answers),
  };
}

/** The chunks together are the whole origin only when every chunk has
 * answered and says so: a chunk with no answer yet would make its ids read as
 * known zeros. A partition among them makes them a partition, and otherwise
 * it is unknown. */
function combinedCompleteness(
  answers: ReadonlyArray<HostNotificationsIndicatorStateResponse | undefined>,
): boolean | null {
  if (answers.some((answer) => answer?.complete === false)) return false;
  if (answers.every((answer) => answer?.complete === true)) return true;
  return null;
}

function mergeEntityIndicatorStates(
  left: HostNotificationsIndicatorStateResponse["epics"],
  right: HostNotificationsIndicatorStateResponse["epics"],
): HostNotificationsIndicatorStateResponse["epics"] {
  const merged = { ...left };
  for (const [entityId, state] of Object.entries(right)) {
    if (!Object.hasOwn(merged, entityId)) {
      merged[entityId] = state;
      continue;
    }
    const prior = merged[entityId];
    merged[entityId] = {
      pendingApproval: prior.pendingApproval || state.pendingApproval,
      pendingInterview: prior.pendingInterview || state.pendingInterview,
      pendingFork: prior.pendingFork || state.pendingFork,
      unreadFailure: prior.unreadFailure || state.unreadFailure,
      unreadDone: prior.unreadDone || state.unreadDone,
      // Crossed chunks ask one host about one entity more than once: the
      // answers count the same rows, so they agree rather than add.
      unreadCount: sameRowsUnreadCount(prior.unreadCount, state.unreadCount),
    };
  }
  return merged;
}

function sameRowsUnreadCount(
  left: number | null,
  right: number | null,
): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.max(left, right);
}

function firstSupportedHostError(
  results: ReadonlyArray<
    UseQueryResult<HostNotificationsIndicatorStateResponse, HostRpcError>
  >,
): HostRpcError | null {
  const error = results
    .map((result) => result.error)
    .find(
      (candidate) =>
        candidate !== null && candidate.code !== "E_HOST_UNSUPPORTED",
    );
  return error ?? null;
}
