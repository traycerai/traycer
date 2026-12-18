/** Projection and reference identity through served records-lane rows. */
import { describe, expect, it } from "vitest";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  listChatRecords,
  listedChatRecord,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  EpicArtifactRecord,
  EpicDeletedArtifactRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicDeletedArtifactRecordSchema } from "@traycer/protocol/host/epic/state-subscribe";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
const LANE_EPIC_ID = "epic-test";

interface LaneSession {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
}

/** An editor's task served empty, over the records lane. */
function newLaneSession(
  artifactRecords: readonly EpicArtifactRecord[],
): LaneSession {
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: LANE_EPIC_ID,
        title: "",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: LANE_EPIC_ID,
    userId: null,
    factories: lanes.factories,
    // A write is enqueued as an optimistic overlay and delivered to the host,
    // which accepts it; the records lane's echo is not delivered here.
    writeCommand: () => Promise.resolve({ hostId: "host-1" }),
  });
  lanes.serve(laneTask({ title: "", artifactRecords }));
  return { handle, lanes };
}

/**
 * One records-lane commit that serves `records` again, as the host echoes an
 * authoritative edit: each at a higher revision than the row it replaces.
 */
async function commitRows(
  session: LaneSession,
  records: readonly EpicArtifactRecord[],
): Promise<void> {
  session.lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: records,
  });
  await session.handle.flush();
}

function specRow(id: string, parentId: string | null): EpicArtifactRecord {
  return laneArtifactRecord({
    id,
    kind: "spec",
    title: "New spec",
    parentId,
    revision: 1,
  });
}

function ticketRow(id: string, parentId: string | null): EpicArtifactRecord {
  return laneArtifactRecord({
    id,
    kind: "ticket",
    title: "New ticket",
    parentId,
    revision: 1,
    status: 0,
  });
}

function chatRow(chatId: string, parentChatId: string | null) {
  return listedChatRecord({
    chatId,
    title: "New agent",
    parentChatId,
    ownerUserId: "user-a",
    originHostId: "host-1",
    docResident: true,
  });
}

function tombstoneRecord(id: string, title: string): EpicDeletedArtifactRecord {
  return epicDeletedArtifactRecordSchema.parse({
    kind: "spec",
    id,
    title,
    deletedAt: "2026-06-10T00:00:00Z",
    revision: 1,
  });
}

describe("epic-projector", () => {
  it("starts with empty projected slices", () => {
    const { handle } = newLaneSession([]);
    const state = handle.store.getState();
    expect(state.artifacts.allIds).toEqual([]);
    expect(state.chats.allIds).toEqual([]);
    expect(state.tree.rootIds).toEqual([]);
    expect(state.epic.title).toBe("");
    handle.dispose();
  });

  it("a seeded artifact populates artifacts.byId, allIds and the tree", () => {
    const { handle } = newLaneSession([specRow("spec-1", null)]);
    const id = "spec-1";
    const state = handle.store.getState();
    expect(state.artifacts.allIds).toContain(id);
    expect(state.artifacts.byId[id].kind).toBe("spec");
    expect(state.artifacts.byId[id].title).toBe("New spec");
    expect(state.artifacts.byId[id].artifactRoomId).toBeNull();
    expect(state.tree.rootIds).toContain(id);
    expect(state.tree.nodeById[id].type).toBe("spec");
    handle.dispose();
  });

  it("rename only re-allocates the renamed slot; siblings keep ===", async () => {
    const session = newLaneSession([specRow("a", null), ticketRow("b", null)]);
    const { handle } = session;
    const a = "a";
    const b = "b";
    const beforeA = handle.store.getState().artifacts.byId[a];
    const beforeB = handle.store.getState().artifacts.byId[b];

    await commitRows(session, [
      { ...specRow(a, null), title: "Renamed A", revision: 2 },
    ]);

    const afterA = handle.store.getState().artifacts.byId[a];
    const afterB = handle.store.getState().artifacts.byId[b];
    expect(afterA).not.toBe(beforeA);
    expect(afterA.title).toBe("Renamed A");
    expect(afterB).toBe(beforeB);
    handle.dispose();
  });

  it("title edit does not invalidate tree rootIds when set is unchanged", async () => {
    const session = newLaneSession([specRow("a", null)]);
    const { handle } = session;
    const treeBefore = handle.store.getState().tree;

    await commitRows(session, [
      { ...specRow("a", null), title: "Renamed", revision: 2 },
    ]);

    expect(handle.store.getState().artifacts.byId.a.title).toBe("Renamed");
    const treeAfter = handle.store.getState().tree;
    // rootIds membership unchanged → reference preserved
    expect(treeAfter.rootIds).toBe(treeBefore.rootIds);
    handle.dispose();
  });

  it("structural change (parent move) updates childrenByParent buckets", async () => {
    const session = newLaneSession([
      specRow("parent", null),
      ticketRow("child", null),
    ]);
    const { handle } = session;
    const parent = "parent";
    const child = "child";

    await commitRows(session, [{ ...ticketRow(child, parent), revision: 2 }]);

    const tree = handle.store.getState().tree;
    expect(tree.rootIds).toContain(parent);
    expect(tree.rootIds).not.toContain(child);
    expect(tree.childrenByParent[parent]).toContain(child);
    handle.dispose();
  });

  it("a listed chat populates chats slice and tree as a chat node", () => {
    const { handle } = newLaneSession([]);
    const id = "chat-1";
    listChatRecords(handle, [chatRow(id, null)]);
    const state = handle.store.getState();
    expect(state.chats.allIds).toContain(id);
    expect(state.chats.byId[id].title).toBe("New agent");
    expect(state.tree.nodeById[id].type).toBe("chat");
    handle.dispose();
  });

  it("an epic-title mutation updates the epic.title slice only", async () => {
    const { handle } = newLaneSession([]);
    const before = handle.store.getState();
    const beforeArtifacts = before.artifacts;

    await handle.store.getState().beginEpicTitleMutation("New Title");
    await handle.flush();

    const after = handle.store.getState();
    expect(after.epic.title).toBe("New Title");
    // Unrelated slices stay reference-stable
    expect(after.artifacts).toBe(beforeArtifacts);
    handle.dispose();
  });

  it("projects a tombstone without changing the live artifact tree or rows", async () => {
    const { handle, lanes } = newLaneSession([specRow("live", null)]);
    const before = handle.store.getState();
    const deleted = epicDeletedArtifactRecordSchema.parse({
      kind: "ticket",
      id: "gone",
      title: "Gone",
      deletedAt: "2026-06-10T00:00:00Z",
      revision: 2,
      status: 2,
    });

    lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactTombstones: [deleted],
    });
    await handle.flush();

    const after = handle.store.getState();
    expect(after.tree).toBe(before.tree);
    expect(after.artifacts).toBe(before.artifacts);
    expect(after.deletedArtifacts.allIds).toEqual(["gone"]);
    expect(after.deletedArtifacts.byId.gone).toMatchObject({
      kind: "ticket",
      title: "Gone",
      deletedAt: "2026-06-10T00:00:00Z",
      status: 2,
    });

    lanes.serve(
      laneTask({ title: "", artifactRecords: [specRow("live", null)] }),
    );
    await handle.flush();
    expect(handle.store.getState().deletedArtifacts.allIds).toEqual([]);
    expect(handle.store.getState().deletedArtifacts.byId.gone).toBeUndefined();
    handle.dispose();
  });

  it("preserves live artifact rename identity semantics when tombstones exist", async () => {
    const session = newLaneSession([specRow("a", null), ticketRow("b", null)]);
    const { handle, lanes } = session;
    const a = "a";
    const b = "b";

    lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactTombstones: [tombstoneRecord("old", "Old")],
    });

    const beforeA = handle.store.getState().artifacts.byId[a];
    const beforeB = handle.store.getState().artifacts.byId[b];
    const deletedBefore = handle.store.getState().deletedArtifacts;

    await commitRows(session, [
      { ...specRow(a, null), title: "Renamed A", revision: 2 },
    ]);

    const after = handle.store.getState();
    // Rename still re-allocates only A's slot; B stays ===.
    expect(after.artifacts.byId[a]).not.toBe(beforeA);
    expect(after.artifacts.byId[a].title).toBe("Renamed A");
    expect(after.artifacts.byId[b]).toBe(beforeB);
    // A live-artifact rename leaves the tombstone slice ref untouched.
    expect(after.deletedArtifacts).toBe(deletedBefore);
    handle.dispose();
  });
});
