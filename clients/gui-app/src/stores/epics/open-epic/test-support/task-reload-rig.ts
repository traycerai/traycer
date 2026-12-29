/**
 * A served lane-arm task, moved through the two ways its host has it loaded
 * again in place: the status lane naming a new authority epoch ahead of the
 * records, and the records lane replacing its rows after `resumeTooOld`.
 */
import {
  laneArtifactRecord,
  laneStateSnapshot,
  laneStatusSnapshot,
  laneTask,
  createLaneSessionDriver,
  LIVE_TASK,
  type LaneServedSession,
  type LaneTask,
} from "./lane-session-fixture";
import { absentLaneUnaries } from "./absent-lane-unaries";
import { openStoreForTest } from "./open-store-for-test";
import type { EpicArtifactRecord } from "@traycer/protocol/host/epic/state-subscribe";

/** A spec row titled `title`, at the root of the task. */
export function reloadSpec(id: string, title: string): EpicArtifactRecord {
  return laneArtifactRecord({
    kind: "spec",
    id,
    title,
    parentId: null,
    revision: 1,
  });
}

/** A session on a task holding `rows`, served and settled. */
export async function openServedSession(
  epicId: string,
  rows: readonly EpicArtifactRecord[],
): Promise<LaneServedSession> {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  const session = { handle, lanes };
  lanes.serve(laneTask({ artifactRecords: rows }));
  await settleSession(session);
  return session;
}

export async function settleSession(session: LaneServedSession): Promise<void> {
  await session.handle.flush();
  await session.handle.flush();
  await session.handle.flush();
}

/** The status lane names a new authority epoch; no records have arrived. */
export function announceAuthorityEpoch(
  session: Pick<LaneServedSession, "lanes">,
  authorityEpoch: string,
  permissionRole: LaneTask["permissionRole"],
): void {
  session.lanes.statusCallbacks().onSnapshot(
    {
      ...laneStatusSnapshot({
        authorityEpoch,
        permissionRole,
        deletion: LIVE_TASK,
        chatMigrationGeneration: null,
      }),
      artifactPair: "state1",
    },
    true,
  );
}

/** The records lane replaces every row. */
export function replaceRows(
  session: Pick<LaneServedSession, "lanes">,
  input: {
    readonly authorityEpoch: string;
    readonly basis: "authorityEpochChanged" | "resumeTooOld";
    readonly rows: readonly EpicArtifactRecord[];
  },
): void {
  const records = session.lanes.stateCallbacks();
  records.onConnectionStatus("open", null, null, null);
  records.onSnapshot(
    laneStateSnapshot({
      authorityEpoch: input.authorityEpoch,
      basis: input.basis,
      position: 1,
      title: "Lane task",
      artifactRecords: input.rows,
      deletedArtifacts: [],
      commentThreads: [],
    }),
  );
}
