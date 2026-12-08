import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";

/** No answer yet: nothing held, and not known to be the whole origin. */
const EMPTY_INDICATOR_STATE: HostNotificationsIndicatorStateResponse = {
  epics: {},
  chats: {},
  complete: null,
};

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
        candidate !== null && !isUnservedMethodCode(candidate.code),
    );
  return error ?? null;
}
