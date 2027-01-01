/**
 * Writes made while a shown task loads again. A replacement snapshot
 * cannot prove that a retained row still represents the same artifact life.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneTask,
  type LaneServedSession,
} from "../test-support/lane-session-fixture";
import { openStoreForTest } from "../test-support/open-store-for-test";
import {
  announceAuthorityEpoch,
  reloadSpec,
  replaceRows,
  settleSession,
} from "../test-support/task-reload-rig";

const ARTIFACT_ID = "artifact";
const PARENT_ID = "parent";
const ROWS = [
  reloadSpec(ARTIFACT_ID, "Old title"),
  reloadSpec(PARENT_ID, "Parent"),
];

/** What the screen says about the artifact; `undefined` once it is gone. */
interface Shown {
  readonly title: string;
  readonly parentId: string | null;
}

const WRITES: readonly {
  readonly write: string;
  readonly intent: EpicWriteCommandIntent;
  /** The artifact on screen while the host answer is outstanding. */
  readonly shows: Shown;
}[] = [
  {
    write: "a rename",
    intent: {
      kind: "rename-artifact",
      artifactId: ARTIFACT_ID,
      title: "New title",
    },
    shows: { title: "New title", parentId: null },
  },
  {
    write: "a move",
    intent: {
      kind: "reparent-artifact",
      artifactId: ARTIFACT_ID,
      parentId: PARENT_ID,
    },
    shows: { title: "Old title", parentId: PARENT_ID },
  },
];

let opened: LaneServedSession | null = null;

afterEach(() => {
  opened?.handle.dispose();
  opened = null;
});

/** A served task, in the gap after a new authority epoch. */
async function openReloadingTask(
  sent: EpicWriteCommandIntent[],
): Promise<LaneServedSession> {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-task-reload-writes",
    userId: null,
    factories: lanes.factories,
    writeCommand: (_commandId, intent) => {
      sent.push(intent);
      return Promise.resolve({ hostId: "test-host" });
    },
  });
  const session = { handle, lanes };
  opened = session;
  lanes.serve(laneTask({ artifactRecords: ROWS }));
  await settleSession(session);
  announceAuthorityEpoch(session, "epoch-2", "editor");
  await settleSession(session);
  expect(handle.store.getState().snapshotLoaded).toBe(false);
  return session;
}

function shown(session: LaneServedSession): Shown | undefined {
  const { artifacts } = session.handle.store.getState();
  if (!artifacts.allIds.includes(ARTIFACT_ID)) return undefined;
  const { title, parentId } = artifacts.byId[ARTIFACT_ID];
  return { title, parentId };
}

async function write(
  session: LaneServedSession,
  intent: EpicWriteCommandIntent,
): Promise<void> {
  const commandId = session.handle.store.getState().enqueueWriteCommand(intent);
  await settleSession(session);
  expect(await commandId).not.toBeNull();
}

async function land(
  session: LaneServedSession,
  rows: typeof ROWS,
): Promise<void> {
  replaceRows(session, {
    authorityEpoch: "epoch-2",
    basis: "authorityEpochChanged",
    rows,
  });
  await settleSession(session);
}

describe("a write made while a shown task loads again", () => {
  it.each(WRITES)(
    "projects the row during $write and sends the write once after the records",
    async ({ intent, shows }) => {
      const sent: EpicWriteCommandIntent[] = [];
      const session = await openReloadingTask(sent);

      await write(session, intent);
      expect(shown(session)).toEqual(shows);
      expect(sent).toEqual([]);

      await land(session, ROWS);
      expect(sent).toEqual([intent]);
      expect(shown(session)).toEqual(shows);
    },
  );

  it("refuses a delete pressed on retained rows before the replacement snapshot", async () => {
    const sent: EpicWriteCommandIntent[] = [];
    const session = await openReloadingTask(sent);
    const row = { title: "Old title", parentId: null };

    const press = session.handle.store.getState().enqueueWriteCommand({
      kind: "delete-artifact",
      artifactId: ARTIFACT_ID,
    });
    await settleSession(session);
    expect(await press).toBeNull();
    expect(shown(session)).toEqual(row);
    expect(sent).toEqual([]);

    await land(session, ROWS);
    expect(sent).toEqual([]);
    expect(shown(session)).toEqual(row);
  });
});
