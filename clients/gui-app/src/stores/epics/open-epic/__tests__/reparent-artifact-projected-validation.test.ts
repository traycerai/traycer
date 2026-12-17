import { expect, it, onTestFinished } from "vitest";
import { openStoreForTest } from "../test-support/open-store-for-test";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  listedChatRecord,
} from "../test-support/lane-session-fixture";

it("only stamps legal moves in the projected tree", async () => {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-reparent",
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  const record = { kind: "spec" as const, revision: 0, title: "Spec" };
  lanes.serve(
    laneTask({
      artifactRecords: [
        laneArtifactRecord({ ...record, id: "artifact", parentId: "missing" }),
        laneArtifactRecord({ ...record, id: "parent", parentId: null }),
      ],
    }),
  );
  const chat = { title: "Chat", ownerUserId: "user-a", originHostId: "host-a" };
  handle.store.getState().applyChatRecords(
    [
      listedChatRecord({
        ...chat,
        chatId: "registry-chat",
        parentChatId: null,
        docResident: false,
      }),
      listedChatRecord({
        ...chat,
        chatId: "document-chat",
        parentChatId: "registry-chat",
        docResident: true,
      }),
    ],
    null,
  );

  const begin = handle.store.getState().beginReparentMutation;
  await expect(begin("ghost", "parent")).resolves.toBeNull();
  await expect(begin("artifact", "registry-chat")).resolves.toBeNull();
  await expect(begin("registry-chat", "document-chat")).resolves.toBeNull();
  expect(handle.store.getState().tree.nodeById.artifact.parentId).toBeNull();
  await expect(begin("artifact", null)).resolves.toBeNull();
  expect(handle.store.getState().artifacts.byId.artifact.parentId).toBe(
    "missing",
  );

  const mutation = await begin("artifact", "parent");
  expect(mutation).not.toBeNull();
  expect(handle.store.getState().tree.nodeById.artifact.parentId).toBe(
    "parent",
  );
});
