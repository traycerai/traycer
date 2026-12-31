import { TEAM_MEMBER_REMOVED_FATAL_CODE } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type {
  ChatSessionStoreHandle,
  ChatSessionState,
} from "./chat-session-store";

// Repeated refusals, focus events and remounts cannot spend the same
// snapshot twice. A new ready lease or replacement host can still admit it.
const retriedBaseline = new WeakMap<ChatSessionStoreHandle, number>();

export function hasReturningOwner(
  handle: ChatSessionStoreHandle,
  state: ChatSessionState,
): boolean {
  if (
    !state.snapshotLoaded ||
    state.subscriberMayAct !== true ||
    state.access?.ownerUserId !== handle.userId
  )
    return false;
  const fatal = state.fatalClose;
  if (
    fatal !== null &&
    (fatal.doorReason !== undefined ||
      (fatal.code !== TEAM_MEMBER_REMOVED_FATAL_CODE &&
        fatal.code !== "UNAUTHORIZED" &&
        fatal.code !== "EPIC_ACCESS_DENIED"))
  )
    return false;
  return true;
}

export function canRetryOwnerRead(
  handle: ChatSessionStoreHandle,
  state: ChatSessionState,
): boolean {
  return (
    hasReturningOwner(handle, state) &&
    (state.connectionStatus !== "closed" ||
      retriedBaseline.get(handle) !== state.transcriptBaselineEpoch)
  );
}

// A new read may recover access to the task. A denied write must already
// have returned its text, including while the published copy is selected.
export function computerReturnPossible(
  handle: ChatSessionStoreHandle,
  state: ChatSessionState,
): boolean {
  return (
    state.fatalClose?.code !== "EPIC_ACCESS_DENIED" &&
    canRetryOwnerRead(handle, state)
  );
}

export function markOwnerReadRetried(
  handle: ChatSessionStoreHandle,
  state: ChatSessionState,
): void {
  retriedBaseline.set(handle, state.transcriptBaselineEpoch);
}
