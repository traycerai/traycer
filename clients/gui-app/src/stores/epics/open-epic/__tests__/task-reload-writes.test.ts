/**
 * A rename and a delete made while a shown task loads again: each shows at
 * once and goes to the host once, after the new load has answered.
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
const ROWS = [reloadSpec(ARTIFACT_ID, "Old title")];

const WRITES: readonly {
  readonly write: string;
  readonly intent: EpicWriteCommandIntent;
  /** The artifact's title on screen once the write shows. */
  readonly shows: string | undefined;
}[] = [
  {
    write: "a rename",
    intent: {
      kind: "rename-artifact",
      artifactId: ARTIFACT_ID,
      title: "New title",
    },
    shows: "New title",
  },
  {
    write: "a delete",
    intent: { kind: "delete-artifact", artifactId: ARTIFACT_ID },
    shows: undefined,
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

function title(session: LaneServedSession): string | undefined {
  const { artifacts } = session.handle.store.getState();
  return artifacts.allIds.includes(ARTIFACT_ID)
    ? artifacts.byId[ARTIFACT_ID].title
    : undefined;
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
    "shows $write at once and sends it once, after the records",
    async ({ intent, shows }) => {
      const sent: EpicWriteCommandIntent[] = [];
      const session = await openReloadingTask(sent);

      await write(session, intent);
      expect(title(session)).toBe(shows);
      expect(sent).toEqual([]);

      await land(session, ROWS);
      expect(sent).toEqual([intent]);
      expect(title(session)).toBe(shows);
    },
  );
});
