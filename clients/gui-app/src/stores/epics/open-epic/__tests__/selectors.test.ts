import { expect, it, onTestFinished } from "vitest";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  listedChatRecord,
} from "../test-support/lane-session-fixture";
import { openStoreForTest } from "../test-support/open-store-for-test";
import { useAuthStore } from "@/stores/auth/auth-store";

it("projects review–story links and only the viewer’s listed chat", () => {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "user-a",
      userName: "Viewer",
      email: "viewer@example.com",
    },
    contextMetadata: { userId: "user-a", username: "Viewer" },
  });
  onTestFinished(() => useAuthStore.getState().setSignedOut());
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-review-tree",
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  onTestFinished(() => handle.dispose());
  lanes.serve(
    laneTask({
      artifactRecords: [
        laneArtifactRecord({
          id: "review",
          kind: "review",
          title: "Code review",
          parentId: null,
          revision: 0,
        }),
        laneArtifactRecord({
          id: "story",
          kind: "story",
          title: "Child story",
          parentId: "review",
          revision: 0,
          status: 0,
        }),
      ],
    }),
  );
  const chat = {
    title: "Chat",
    originHostId: "host-a",
    parentChatId: null,
    docResident: true,
  };
  handle.store.getState().applyChatRecords(
    [
      listedChatRecord({ ...chat, chatId: "mine", ownerUserId: "user-a" }),
      {
        ...listedChatRecord({
          ...chat,
          docResident: false,
          chatId: "theirs",
          ownerUserId: "user-b",
        }),
        origin: "foreign",
      },
    ],
    null,
  );

  const { tree } = handle.store.getState();
  expect(tree.rootIds.slice().sort()).toEqual(["mine", "review"]);
  expect(tree.nodeById.review).toMatchObject({
    type: "review",
    title: "Code review",
  });
  expect(tree.childrenByParent.review).toEqual(["story"]);
});
