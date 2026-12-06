import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
  type HostNotificationsIndicatorStateRequestV11,
  type HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";

/** No answer yet: nothing held, and not known to be the whole origin. */
const EMPTY_INDICATOR_STATE: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: null,
};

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

export function mergeIndicatorResponses(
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

export function firstSupportedHostError(
  results: ReadonlyArray<
    Pick<
      UseQueryResult<HostNotificationsIndicatorStateResponse, HostRpcError>,
      "error"
    >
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
