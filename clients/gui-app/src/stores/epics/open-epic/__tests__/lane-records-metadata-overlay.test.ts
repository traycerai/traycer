import { expect, it, onTestFinished } from "vitest";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
} from "../test-support/lane-session-fixture";
import { openStoreForTest } from "../test-support/open-store-for-test";

it("updates an unrelated record without losing an optimistic title or rebuilding the bystander row", async () => {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-pending-overlay",
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  await handle.flush();

  const makeRecord = (id: string, title: string, revision: number) =>
    laneArtifactRecord({ id, kind: "spec", title, parentId: null, revision });
  lanes.serve(
    laneTask({
      artifactRecords: [
        makeRecord("renamed", "Authoritative title", 0),
        makeRecord("other", "Other title", 0),
        makeRecord("bystander", "Bystander", 0),
      ],
    }),
  );
  await handle.flush();
  const bystander = handle.store.getState().artifacts.byId.bystander;
  expect(bystander.title).toBe("Bystander");

  const rename = await handle.store
    .getState()
    .beginRenameMutation("renamed", "Optimistic title");
  if (rename === null) throw new Error("expected a rename stamp");

  lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [makeRecord("other", "Other renamed", 1)],
  });
  await handle.flush();

  const projected = handle.store.getState().artifacts.byId;
  expect(projected.other.title).toBe("Other renamed");
  expect(projected.renamed.title).toBe("Optimistic title");
  expect(projected.bystander).toBe(bystander);

  await handle.store.getState().retirePendingMutation(rename, "failed");
  expect(handle.store.getState().artifacts.byId.renamed.title).toBe(
    "Authoritative title",
  );
});
