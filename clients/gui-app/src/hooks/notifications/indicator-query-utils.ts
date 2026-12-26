import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { joinUnreadWorthReading } from "@/stores/notifications/notification-indicator-state";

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
    epics: mergeEntityIndicatorStates(
      answered.map((response) => response.epics),
    ),
    chats: mergeEntityIndicatorStates(
      answered.map((response) => response.chats),
    ),
    complete: combinedCompleteness(responses),
    ...(answered.some((answer) => answer.archivedChatIds !== undefined)
      ? {
          archivedChatIds: answered.flatMap(
            (answer) => answer.archivedChatIds ?? [],
          ),
        }
      : {}),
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

/** One record filled across every chunk: a copy per chunk would copy the
 * chunks before it again each time. */
function mergeEntityIndicatorStates(
  chunks: ReadonlyArray<HostNotificationsIndicatorStateResponse["epics"]>,
): HostNotificationsIndicatorStateResponse["epics"] {
  const merged: HostNotificationsIndicatorStateResponse["epics"] = {};
  for (const chunk of chunks) {
    for (const entityId of Object.keys(chunk)) {
      const state = chunk[entityId];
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
        unreadWorthReading: joinUnreadWorthReading(prior, state),
      };
    }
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
