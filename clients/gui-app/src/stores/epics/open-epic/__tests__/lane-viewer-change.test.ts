import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicState } from "../store";
import { openStoreForTest } from "../test-support/open-store-for-test";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  listedChatRecord,
} from "../test-support/lane-session-fixture";

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
}

function openTask(epicId: string) {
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
  onTestFinished(() => handle.dispose());
  lanes.serve(
    laneTask({
      artifactRecords: [
        laneArtifactRecord({
          id: "art-1",
          title: "Note",
          kind: "spec",
          revision: 0,
          parentId: null,
        }),
      ],
    }),
  );
  return handle;
}

describe("viewer changes on a task session", () => {
  afterEach(() => useAuthStore.getState().setSignedOut());

  it("a user switch on a DETACHED handle does not blank the projected slices", () => {
    signedInAs("user-a");
    const opened = openTask("epic-detach-user-switch");
    opened.store.getState().applyChatRecords(
      [
        listedChatRecord({
          chatId: "chat-1",
          ownerUserId: "user-a",
          parentChatId: null,
          title: "Owned chat",
          originHostId: "test-host",
          docResident: true,
        }),
      ],
      null,
    );

    const before = opened.store.getState();
    // Empty fixtures would mask clearing on the switch.
    expect(before.artifacts.allIds.length).toBeGreaterThan(0);
    expect(before.chats.allIds.length).toBeGreaterThan(0);

    const epicBefore = before.epic;
    const artifactsBefore = before.artifacts;
    const chatsBefore = before.chats;
    const treeBefore = before.tree;

    opened.detachTransport();

    // Drive a real user switch through the auth store - the subscriber only
    // fires when `profile?.userId` actually changes.
    signedInAs("user-b");

    const after = opened.store.getState();
    // Deep equality would miss republishing identical content.
    expect(after.epic).toBe(epicBefore);
    expect(after.artifacts).toBe(artifactsBefore);
    expect(after.chats).toBe(chatsBefore);
    expect(after.tree).toBe(treeBefore);
    // Stable references alone would miss clearing in place.
    expect(after.artifacts.allIds.length).toBeGreaterThan(0);
    expect(after.chats.allIds.length).toBeGreaterThan(0);
  });

  it("chatRecordListAuthoritative round-trips through the sink across a user switch", () => {
    const read = (state: OpenEpicState): boolean =>
      state.chatRecordListAuthoritative;
    const mark = (state: OpenEpicState): void => {
      state.markChatRecordListAuthoritative();
    };
    signedInAs("user-a");
    const opened = openTask("epic-authoritative-roundtrip");

    mark(opened.store.getState());
    expect(read(opened.store.getState())).toBe(true);

    // The switch must clear the sink the setter reads.
    signedInAs("user-b");
    expect(read(opened.store.getState())).toBe(false);

    // Mark again to expose a stale true flag that would skip the write.
    mark(opened.store.getState());
    expect(read(opened.store.getState())).toBe(true);
  });

  it("forgets a failed chat list on a user switch, since the failure was the old viewer's", () => {
    signedInAs("user-a");
    const { store } = openTask("epic-list-failed-roundtrip");

    store.getState().setChatRecordListFailed(true);
    expect(store.getState().chatRecordListFailed).toBe(true);

    signedInAs("user-b");

    expect(store.getState().chatRecordListFailed).toBe(false);
  });
});
