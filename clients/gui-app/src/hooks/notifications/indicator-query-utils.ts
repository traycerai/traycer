import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
  type HostNotificationsIndicatorStateRequestV11,
  type HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import type { HostNotificationIndicatorsQuery } from "@/hooks/notifications/use-host-notification-indicators-query";

/** No answer yet: nothing held, and not known to be the whole origin. */
const EMPTY_INDICATOR_STATE: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: null,
};

/** {@link HostNotificationIndicatorsQuery} minus the field this hook adds
 * around `useHostQueries`, whose `combine` only sees the query results. */
export type CombinedIndicatorResults = Omit<
  HostNotificationIndicatorsQuery,
  "hostId" | "refetch"
> & {
  readonly responses: ReadonlyArray<
    HostNotificationsIndicatorStateResponse | undefined
  >;
  readonly refetches: ReadonlyArray<
    UseQueryResult<
      HostNotificationsIndicatorStateResponse,
      HostRpcError
    >["refetch"]
  >;
};

export type IndicatorResult = Pick<
  UseQueryResult<HostNotificationsIndicatorStateResponse, HostRpcError>,
  "data" | "error" | "isFetching" | "isPending" | "isStale" | "refetch"
>;
export function combineIndicatorResults(
  results: Array<IndicatorResult>,
): CombinedIndicatorResults {
  const responses = results.map((result) => result.data);
  return {
    data: mergeIndicatorResponses(responses),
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
    responses,
    refetches: results.map((result) => result.refetch),
  };
}

export function indicatorRequests(
  epicIds: ReadonlyArray<string>,
  chatIds: ReadonlyArray<string>,
  chatEpicIds: Readonly<Record<string, string>>,
  home: "local" | undefined,
): ReadonlyArray<HostNotificationsIndicatorStateRequestV11> {
  const epicChunks = chunkIds(epicIds);
  const chatChunks = chunkIds(chatIds);
  const request = (
    epicChunk: ReadonlyArray<string> | undefined,
    chatChunk: ReadonlyArray<string> | undefined,
  ): HostNotificationsIndicatorStateRequestV11 => {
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

interface ResponseCacheNode {
  readonly children: WeakMap<object, ResponseCacheNode>;
  readonly values: Map<string, HostNotificationsIndicatorStateResponse>;
}

const responseCache: ResponseCacheNode = {
  children: new WeakMap(),
  values: new Map(),
};

export function mergeIndicatorResponses(
  responses: ReadonlyArray<HostNotificationsIndicatorStateResponse | undefined>,
): HostNotificationsIndicatorStateResponse {
  if (responses.every((response) => response === undefined)) {
    return EMPTY_INDICATOR_STATE;
  }
  // Fetch status can change while every chunk still holds the same answer.
  // Keep the merged rows keyed by the ordered answers and missing positions.
  let node = responseCache;
  for (const response of responses) {
    if (response === undefined) continue;
    let child = node.children.get(response);
    if (child === undefined) {
      child = { children: new WeakMap(), values: new Map() };
      node.children.set(response, child);
    }
    node = child;
  }
  const positions = responses
    .map((response) => (response === undefined ? "0" : "1"))
    .join("");
  const cached = node.values.get(positions);
  if (cached !== undefined) return cached;
  const value = foldIndicatorResponses(responses);
  node.values.set(positions, value);
  return value;
}

function foldIndicatorResponses(
  responses: ReadonlyArray<HostNotificationsIndicatorStateResponse | undefined>,
): HostNotificationsIndicatorStateResponse {
  const answered = responses.filter((response) => response !== undefined);
  if (answered.length === 0) return EMPTY_INDICATOR_STATE;
  return {
    epics: answered.reduce(
      (combined, response) =>
        mergeEntityIndicatorStates(combined, response.epics),
      EMPTY_INDICATOR_STATE.epics,
    ),
    chats: answered.reduce(
      (combined, response) =>
        mergeEntityIndicatorStates(combined, response.chats),
      EMPTY_INDICATOR_STATE.chats,
    ),
    complete: combinedCompleteness(responses),
  };
}

/** The chunks together are the whole origin only when every chunk has
 * answered and says so: a chunk with no answer yet would make its ids read as
 * known zeros. A partition among them makes them a partition, and otherwise
 * it is unknown. */
function combinedCompleteness(
  responses: ReadonlyArray<HostNotificationsIndicatorStateResponse | undefined>,
): boolean | null {
  if (responses.some((response) => response?.complete === false)) return false;
  if (responses.every((response) => response?.complete === true)) return true;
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
  results: ReadonlyArray<IndicatorResult>,
): HostRpcError | null {
  const error = results
    .map((result) => result.error)
    .find(
      (candidate) =>
        candidate !== null && candidate.code !== "E_HOST_UNSUPPORTED",
    );
  return error ?? null;
}
