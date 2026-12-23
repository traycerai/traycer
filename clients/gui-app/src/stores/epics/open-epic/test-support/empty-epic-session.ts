import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneServedSession,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EMPTY_SESSION_TITLE = "Epic test";

/**
 * A live, loaded Epic session with an EMPTY tree - the projection a remote
 * deletion leaves behind once it has synced. No `chats` entry is ever seeded for the closed row.
 * `lanes` serves later rows on the records lane.
 */
export function newEmptyEpicSession(
  epicId: string,
  hostId: string,
): LaneServedSession {
  return openEmptyEpicSession(epicId, hostId, null);
}

/** A loaded empty session bound to a viewer, for tests that apply served rows. */
export function newEmptyEpicSessionForUser(
  epicId: string,
  hostId: string,
  userId: string,
): LaneServedSession {
  return openEmptyEpicSession(epicId, hostId, userId);
}

function openEmptyEpicSession(
  epicId: string,
  hostId: string,
  userId: string | null,
): LaneServedSession {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId,
        title: EMPTY_SESSION_TITLE,
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId,
    userId,
    factories: driver.factories,
    writeCommand: null,
  });
  driver.serve(
    laneTask({ title: EMPTY_SESSION_TITLE, permissionRole: "editor" }),
  );
  getOpenEpicRegistry().acquireMounted(epicId, () => handle);
  const sessionHandle = getOpenEpicRegistry().peek(epicId);
  if (sessionHandle === null) throw new Error("expected a mounted session");
  // The record gate judges same-host-ness against the
  // SESSION's own stamped host, not the app-wide effective one.
  handleHostIds.set(sessionHandle, hostId);
  return { handle, lanes: driver };
}
