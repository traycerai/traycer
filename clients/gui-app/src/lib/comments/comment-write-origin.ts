import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * The task session a comment write was pressed in: the account, the registered
 * session and the record authority. The write goes out only there, however long
 * it is queued or retried. A hold of the index within that authority ends none
 * of it.
 */
export interface CommentWriteOrigin {
  readonly epicId: string;
  readonly userId: string | null;
  readonly handle: OpenEpicStoreHandle | null;
  readonly recordsEpoch: string | null;
  readonly indexEpoch: string | null;
  readonly paged: boolean;
  /** The authority status had confirmed at the press. */
  readonly statusEpoch: string | null;
  /** Latched: nothing that happens later brings a lost session back. */
  lost: boolean;
}

function recordsEpochOf(handle: OpenEpicStoreHandle | null): string | null {
  return (
    handle?.store.getState().artifactRecordDisplayMode?.authorityEpoch ?? null
  );
}

function indexEpochOf(epicId: string): string | null {
  return (
    getEpicSessionController()
      .readArtifactIndexDisplaySession(epicId)
      ?.store.getState().authorityEpoch ?? null
  );
}

/**
 * The authority each pressed session's status last confirmed, which a lost
 * status lane does not take back. Watched for as long as its store lives.
 */
const confirmedAuthority = new WeakMap<
  OpenEpicStoreHandle,
  { epoch: string | null }
>();

function watchStatusAuthority(handle: OpenEpicStoreHandle): {
  epoch: string | null;
} {
  const watched = confirmedAuthority.get(handle);
  if (watched !== undefined) return watched;
  const confirmed = { epoch: handle.store.getState().statusAuthorityEpoch };
  confirmedAuthority.set(handle, confirmed);
  handle.store.subscribe(({ statusAuthorityEpoch }) => {
    if (statusAuthorityEpoch !== null) confirmed.epoch = statusAuthorityEpoch;
  });
  return confirmed;
}

export function captureCommentOrigin(
  handle: OpenEpicStoreHandle | null,
  epicId: string,
): CommentWriteOrigin {
  const drawn = handle?.store.getState().artifactRecordDisplayMode ?? null;
  if (handle !== null) watchStatusAuthority(handle);
  const status = handle?.store.getState().statusAuthorityEpoch ?? null;
  return {
    epicId,
    userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    handle,
    recordsEpoch: drawn?.authorityEpoch ?? null,
    indexEpoch: indexEpochOf(epicId),
    paged: taskArtifactModeUsesIndex(drawn),
    statusEpoch: status,
    // Rows drawn under an authority status has not confirmed take no write.
    lost: drawn !== null && status !== drawn.authorityEpoch,
  };
}

function replaced(pressed: string | null, now: string | null): boolean {
  return pressed !== null && now !== null && pressed !== now;
}

function hasLeft(origin: CommentWriteOrigin): boolean {
  const { epicId, handle } = origin;
  if (
    (useAuthStore.getState().contextMetadata?.userId ?? null) !== origin.userId
  )
    return true;
  if (handle === null) return false;
  const state = handle.store.getState();
  if (
    state.accessLost ||
    state.epicDeleted !== null ||
    state.poolTaskStatus === "replace"
  )
    return true;
  if (
    origin.paged &&
    getEpicSessionController().readMovedAwayFrom(epicId) === handle.hostId
  )
    return true;
  if (replaced(origin.statusEpoch, watchStatusAuthority(handle).epoch))
    return true;
  // A later session of the task ends this one, on the same computer and
  // authority too. With the last tab closed none is registered.
  const current = getOpenEpicRegistry().peek(epicId);
  if (current !== null && current !== handle) return true;
  return (
    replaced(origin.recordsEpoch, recordsEpochOf(handle)) ||
    replaced(origin.indexEpoch, indexEpochOf(epicId))
  );
}

/** Whether a write pressed in `origin` may still leave. */
export function commentOriginStands(origin: CommentWriteOrigin): boolean {
  origin.lost ||= hasLeft(origin);
  return !origin.lost;
}

const pressedWrites = new WeakMap<object, CommentWriteOrigin>();

/**
 * The origin of the write `variables` is the request of: the one already bound
 * to that object, which every send of it shares, or else the session now.
 */
export function commentOriginOf(
  variables: { readonly epicId: string },
  handle: OpenEpicStoreHandle | null,
): CommentWriteOrigin {
  const bound = pressedWrites.get(variables);
  if (bound !== undefined) return bound;
  const origin = captureCommentOrigin(handle, variables.epicId);
  pressedWrites.set(variables, origin);
  return origin;
}

/** Binds a request made after its press to the session of that press. */
export function bindCommentOrigin(
  variables: object,
  origin: CommentWriteOrigin,
): void {
  pressedWrites.set(variables, origin);
}
