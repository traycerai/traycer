/**
 * Direct projector parity + identity tests. The lane cases drive the
 * projector through records-lane rows and listed chats; the `@1` cases mutate a
 * Y.Doc through the public store API and assert the projected slices match a
 * reference projection of the live doc.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createArtifactInDocForTests } from "./projection-helpers-test-shims";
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
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import {
  DOC_IS_THE_ONLY_RECORD_SOURCE,
  ensureMap,
  getEpicMap,
  projectFullState,
} from "@/stores/epics/open-epic/projection-helpers";
import { EMPTY_PENDING_OVERLAY } from "@/stores/epics/open-epic/pending-metadata-overlay";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-test",
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

function newLegacySession(): {
  handle: OpenedStoreForTest;
  callbacks: EpicStreamCallbacks;
} {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  // The blessed harness: real host, real core, real composition, real bridge.
  // `handle.doc` still works because this builds the runtime in THIS thread.
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: {
      streamClientFactory: factory,
      // No lane stream clients in this suite - the legacy @1 arm, which is
      // what these tests drive.
      laneSelection: null,
    },
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  // Send an empty snapshot with editor role so mutation actions run.
  const seed = Y.encodeStateAsUpdate(new Y.Doc());
  captured.value.onSnapshot(makeMeta(), seed);
  return { handle, callbacks: captured.value };
}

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

function makeChatEntry(
  id: string,
  userId: string | null,
  title: string,
): Y.Map<unknown> {
  const chat = new Y.Map<unknown>();
  chat.set("id", id);
  chat.set("title", title);
  chat.set("parentId", null);
  chat.set("createdAt", 1);
  chat.set("updatedAt", 1);
  if (userId !== null) chat.set("userId", userId);
  return chat;
}

function makeTerminalAgentEntry(
  id: string,
  userId: string | null,
  title: string,
): Y.Map<unknown> {
  const agent = new Y.Map<unknown>();
  agent.set("id", id);
  agent.set("harnessId", "codex");
  agent.set("title", title);
  agent.set("parentId", null);
  agent.set("createdAt", 1);
  agent.set("updatedAt", 1);
  if (userId !== null) agent.set("userId", userId);
  agent.set("hostId", "host-1");
  agent.set("workspaceFolders", ["/repo"]);
  agent.set("model", null);
  agent.set("reasoningEffort", null);
  agent.set("agentMode", "regular");
  agent.set("harnessSessionId", null);
  agent.set("terminalShellCommand", null);
  agent.set("terminalShellArgs", null);
  return agent;
}

/**
 * Build a deleted-artifact tombstone entry exactly as the host writes it into
 * `epic.deletedArtifacts`. `status` is only set for ticket/story (spec/review
 * pass null), mirroring `projectDeletedArtifact`.
 */
function makeTombstone(args: {
  id: string;
  kind: MarkdownArtifactKind;
  title: string;
  deletedAt: string;
  status: number | null;
}): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", args.id);
  entry.set("kind", args.kind);
  entry.set("title", args.title);
  entry.set("deletedAt", args.deletedAt);
  if (args.status !== null) entry.set("status", args.status);
  return entry;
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

  it("projects artifactRoomId metadata without changing tree display fields", () => {
    const { handle } = newLegacySession();
    const id = createArtifactInDocForTests(handle.doc, "spec", null);
    const artifactBefore = handle.store.getState().artifacts.byId[id];
    const treeBefore = handle.store.getState().tree;

    const artifacts = handle.doc.getMap("epic").get("artifacts");
    if (!(artifacts instanceof Y.Map)) {
      throw new Error("expected artifacts map");
    }
    const artifactsMap: Y.Map<unknown> = artifacts;
    const entry = artifactsMap.get(id);
    if (!(entry instanceof Y.Map)) {
      throw new Error("expected artifact entry");
    }
    const entryMap: Y.Map<unknown> = entry;
    entryMap.set("artifactRoomId", "artifact-room-0");

    const state = handle.store.getState();
    expect(state.artifacts.byId[id]).not.toBe(artifactBefore);
    expect(state.artifacts.byId[id].artifactRoomId).toBe("artifact-room-0");
    expect(state.tree).toBe(treeBefore);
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

  it("delete preserves artifact child parent links for host cascade", async () => {
    const { handle } = newLegacySession();
    const root = createArtifactInDocForTests(handle.doc, "spec", null);
    const mid = createArtifactInDocForTests(handle.doc, "spec", root);
    const leaf = createArtifactInDocForTests(handle.doc, "ticket", mid);
    const chat = createArtifactInDocForTests(handle.doc, "chat", mid);

    await handle.store.getState().deleteArtifact(mid);

    const state = handle.store.getState();
    expect(Object.hasOwn(state.artifacts.byId, mid)).toBe(false);
    expect(state.artifacts.byId[leaf].parentId).toBe(mid);
    expect(state.tree.rootIds).toContain(leaf);
    expect(state.tree.childrenByParent[root] ?? []).not.toContain(leaf);
    expect(state.chats.byId[chat].parentId).toBe(root);
    handle.dispose();
  });

  it("optimistic delete of a cancelled ticket writes its tombstone as complete", async () => {
    const { handle } = newLegacySession();
    const ticket = createArtifactInDocForTests(handle.doc, "ticket", null);
    const root = handle.doc.getMap("epic");
    const artifacts = root.get("artifacts");
    if (!(artifacts instanceof Y.Map)) throw new Error("artifact map missing");
    const entry: unknown = artifacts.get(ticket);
    if (!(entry instanceof Y.Map)) throw new Error("ticket missing");
    entry.set("status", 3);

    await handle.store.getState().deleteArtifact(ticket);

    const deleted = root.get("deletedArtifacts");
    if (!(deleted instanceof Y.Map)) throw new Error("tombstones missing");
    const tombstone: unknown = deleted.get(ticket);
    if (!(tombstone instanceof Y.Map)) throw new Error("tombstone missing");
    expect(tombstone.toJSON()).toMatchObject({ kind: "ticket", status: 2 });
    handle.dispose();
  });

  it("optimistic delete writes an enriched tombstone before removing the live key", async () => {
    const { handle } = newLegacySession();
    const ticket = createArtifactInDocForTests(handle.doc, "ticket", null);

    await handle.store.getState().deleteArtifact(ticket);

    const root = handle.doc.getMap("epic");
    const artifacts = root.get("artifacts");
    const deleted = root.get("deletedArtifacts");
    if (!(artifacts instanceof Y.Map) || !(deleted instanceof Y.Map)) {
      throw new Error("artifact maps missing");
    }
    const tombstone: unknown = deleted.get(ticket);
    if (!(tombstone instanceof Y.Map)) throw new Error("tombstone missing");
    expect(artifacts.has(ticket)).toBe(false);
    expect(tombstone.toJSON()).toMatchObject({
      id: ticket,
      kind: "ticket",
      title: "New ticket",
      parentId: null,
      artifactRoomId: null,
      assignee: "",
      status: 0,
    });
    expect([...tombstone.keys()]).toEqual(
      expect.arrayContaining([
        "folderName",
        "createdAt",
        "createdManually",
        "artifactRoomId",
        "assignee",
        "status",
        "deletedAt",
      ]),
    );
    const deletedAt: unknown = tombstone.get("deletedAt");
    expect(typeof deletedAt).toBe("string");
    expect(Number.isNaN(Date.parse(deletedAt as string))).toBe(false);
    handle.dispose();
  });

  const SHA = "a".repeat(64);
  const VALID_HEAD = {
    files: {
      "index.html": {
        sha256: SHA,
        byteLength: 10,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 1,
  };
  const VALID_OBJECT = {
    sha256: SHA,
    byteLength: 10,
    mediaType: "image/png",
    status: "published",
  };

  /**
   * `html`/`canvas`/`file` artifacts aren't in `AddableArtifactType`
   * (they're agent-produced, never user-created locally), so unlike
   * `createArtifactInDocForTests` this seeds the Y.Map entry directly with
   * the `head`/`object` field `epicArtifactSchema` now requires for these
   * kinds.
   */
  function seedArtifactObjectKindEntry(
    doc: Y.Doc,
    id: string,
    kind: "html" | "canvas" | "file",
  ): void {
    doc.transact(() => {
      const artifacts = ensureMap(getEpicMap(doc), "artifacts");
      const entry = new Y.Map<unknown>();
      entry.set("id", id);
      entry.set("kind", kind);
      entry.set("title", "Report");
      entry.set("folderName", "folder");
      entry.set("parentId", null);
      entry.set("createdAt", 1);
      entry.set("updatedAt", 2);
      entry.set("createdManually", true);
      entry.set("relativePath", "docs/report");
      if (kind === "canvas") entry.set("artifactRoomId", "artifact-room-1");
      if (kind === "file") {
        entry.set("object", VALID_OBJECT);
      } else {
        entry.set("head", VALID_HEAD);
      }
      artifacts.set(id, entry);
    });
  }

  it.each(["html", "canvas", "file"] as const)(
    "optimistic delete of a %s artifact tombstones with its own kind, content pointer and placement, not falling through to the markdown shape",
    async (kind) => {
      const { handle } = newLegacySession();
      const id = `artifact-${kind}`;
      seedArtifactObjectKindEntry(handle.doc, id, kind);

      // `writeDeletedArtifactTombstone` now parses the entry through the
      // complete `epicArtifactSchema` (head/object included) before handing
      // it to `buildDeletedEpicArtifact` - a kind this doesn't recognise
      // would throw inside the delete transaction instead of merely
      // dropping a field, so the delete succeeding at all is part of what
      // this pins.
      await handle.store.getState().deleteArtifact(id);

      const root = handle.doc.getMap("epic");
      const artifacts = root.get("artifacts");
      const deleted = root.get("deletedArtifacts");
      if (!(artifacts instanceof Y.Map) || !(deleted instanceof Y.Map)) {
        throw new Error("artifact maps missing");
      }
      expect(artifacts.has(id)).toBe(false);
      const tombstone: unknown = deleted.get(id);
      if (!(tombstone instanceof Y.Map)) throw new Error("tombstone missing");
      expect(tombstone.toJSON()).toMatchObject({
        id,
        kind,
        title: "Report",
        layout: kind === "file" ? "file" : "folder",
        relativePath: "docs/report",
      });
      expect(tombstone.toJSON()).toHaveProperty(
        kind === "file" ? "object" : "head",
        kind === "file" ? VALID_OBJECT : VALID_HEAD,
      );
      handle.dispose();
    },
  );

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

  it("projected slices match a fresh full projection of the live Y.Doc", async () => {
    const { handle } = newLegacySession();
    const a = createArtifactInDocForTests(handle.doc, "spec", null);
    const b = createArtifactInDocForTests(handle.doc, "ticket", a);
    const c = createArtifactInDocForTests(handle.doc, "chat", null);
    // Written to the DOC, not stamped as an overlay. This test asserts PARITY
    // between the store's projection and a fresh full projection of the doc,
    // and an optimistic overlay breaks that by construction - it is precisely
    // a value the store shows and the doc does not yet have. `setEpicTitle`
    // (which this replaced) was a doc write, so writing the doc is what keeps
    // the test asserting what it always asserted.
    handle.doc.getMap("epic").set("title", "Parity Check");
    await handle.store.getState().renameArtifact(b, "Ticket B");
    void a;
    void c;

    const live = projectFullState(handle.doc, null, {
      chatRecords: EMPTY_CHATS_SLICE,
      pendingOverlay: EMPTY_PENDING_OVERLAY,
      reportDeadMutations: null,
      docArm: DOC_IS_THE_ONLY_RECORD_SOURCE,
    });
    const state = handle.store.getState();

    expect(state.epic).toEqual(live.epic);
    expect(state.artifacts.allIds.slice().sort()).toEqual(
      live.artifacts.allIds.slice().sort(),
    );
    for (const id of live.artifacts.allIds) {
      expect(state.artifacts.byId[id]).toEqual(live.artifacts.byId[id]);
    }
    expect(state.chats.allIds).toEqual(live.chats.allIds);
    expect(state.tree.rootIds.slice().sort()).toEqual(
      live.tree.rootIds.slice().sort(),
    );
    handle.dispose();
  });

  it("hides chats owned by a different user across chats and tree", () => {
    const doc = new Y.Doc();
    const chats = new Y.Map<unknown>();
    chats.set("mine", makeChatEntry("mine", "user-a", "Mine"));
    chats.set("theirs", makeChatEntry("theirs", "user-b", "Theirs"));
    // No userId yet: the optimistic local create writes the chat before the
    // host backfills the owner. Must stay visible to its creator.
    chats.set("orphan", makeChatEntry("orphan", null, "Orphan"));
    doc.getMap("epic").set("chats", chats);

    // Signed in as user-a: their own chat + the unowned chat show; user-b's
    // chat is hidden from every derived slice.
    const mine = projectFullState(doc, "user-a", {
      chatRecords: EMPTY_CHATS_SLICE,
      pendingOverlay: EMPTY_PENDING_OVERLAY,
      reportDeadMutations: null,
      docArm: DOC_IS_THE_ONLY_RECORD_SOURCE,
    });
    expect(mine.chats.allIds.slice().sort()).toEqual(["mine", "orphan"]);
    expect(Object.keys(mine.chats.byId).sort()).toEqual(["mine", "orphan"]);
    expect(mine.tree.rootIds.slice().sort()).toEqual(["mine", "orphan"]);

    // Fail open when the signed-in user is unknown (hydrating): show everything.
    const anon = projectFullState(doc, null, {
      chatRecords: EMPTY_CHATS_SLICE,
      pendingOverlay: EMPTY_PENDING_OVERLAY,
      reportDeadMutations: null,
      docArm: DOC_IS_THE_ONLY_RECORD_SOURCE,
    });
    expect(anon.chats.allIds.slice().sort()).toEqual([
      "mine",
      "orphan",
      "theirs",
    ]);

    doc.destroy();
  });

  it("projects no agent rows from a doc tuiAgents map", () => {
    const doc = new Y.Doc();
    const tuiAgents = new Y.Map<unknown>();
    tuiAgents.set("mine", makeTerminalAgentEntry("mine", "user-a", "Mine"));
    tuiAgents.set(
      "theirs",
      makeTerminalAgentEntry("theirs", "user-b", "Theirs"),
    );
    tuiAgents.set("legacy", makeTerminalAgentEntry("legacy", null, "Legacy"));
    doc.getMap("epic").set("tuiAgents", tuiAgents);

    const projected = projectFullState(doc, "user-a", {
      chatRecords: EMPTY_CHATS_SLICE,
      pendingOverlay: EMPTY_PENDING_OVERLAY,
      reportDeadMutations: null,
      docArm: DOC_IS_THE_ONLY_RECORD_SOURCE,
    });
    expect(projected.chats.allIds).toEqual([]);
    expect(projected.tree.nodeById.mine).toBeUndefined();
    expect(projected.tree.nodeById.theirs).toBeUndefined();
    expect(projected.tree.nodeById.legacy).toBeUndefined();

    doc.destroy();
  });

  it("hides a foreign chat arriving via an incremental update", () => {
    // Drives the INCREMENTAL projector path (observeDeep -> applyPatches), not
    // the snapshot path, so it guards the ownership filter in applyPatches.
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-a", userName: "A", email: "a@example.com" },
        { userId: "user-a", username: "A" },
        [],
      );
    try {
      const { handle } = newLegacySession();
      // A collaborator (user-b) adds a chat with a message after the snapshot.
      // newSession seeds an empty doc, so the chats container is created fresh.
      handle.doc.transact(() => {
        const chats = new Y.Map<unknown>();
        const chat = new Y.Map<unknown>();
        chat.set("id", "theirs");
        chat.set("title", "Theirs");
        chat.set("parentId", null);
        chat.set("createdAt", 1);
        chat.set("updatedAt", 1);
        chat.set("userId", "user-b");
        chats.set("theirs", chat);
        handle.doc.getMap("epic").set("chats", chats);
      });

      const state = handle.store.getState();
      expect(state.chats.byId.theirs).toBeUndefined();
      expect(state.tree.nodeById.theirs).toBeUndefined();
      handle.dispose();
    } finally {
      useAuthStore.getState().setSignedOut();
    }
  });

  it("ignores legacy role updates without invalidating the projection", () => {
    const { handle } = newLegacySession();
    try {
      const before = handle.store.getState();
      handle.doc.getMap("epic").set("roleClaims", new Y.Map());
      expect(handle.store.getState().chats).toBe(before.chats);
      expect(handle.store.getState().tree).toBe(before.tree);
    } finally {
      handle.dispose();
    }
  });

  it("reprojects when auth user id hydrates after an initial fail-open projection", () => {
    useAuthStore.getState().setSignedOut();
    const { handle } = newLegacySession();
    try {
      handle.doc.transact(() => {
        const chats = new Y.Map<unknown>();
        chats.set("theirs", makeChatEntry("theirs", "user-b", "Theirs"));
        handle.doc.getMap("epic").set("chats", chats);
      });

      expect(handle.store.getState().chats.byId.theirs).toBeDefined();

      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-a", userName: "A", email: "a@example.com" },
          { userId: "user-a", username: "A" },
          [],
        );

      const state = handle.store.getState();
      expect(state.chats.byId.theirs).toBeUndefined();
      expect(state.tree.nodeById.theirs).toBeUndefined();
    } finally {
      handle.dispose();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("rebuilds the tree only when a chat userId change alters visible membership", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-a", userName: "A", email: "a@example.com" },
        { userId: "user-a", username: "A" },
        [],
      );
    const { handle } = newLegacySession();
    try {
      const chats = new Y.Map<unknown>();
      const mine = makeChatEntry("mine", null, "Mine");
      const theirs = makeChatEntry("theirs", "user-b", "Theirs");
      chats.set("mine", mine);
      chats.set("theirs", theirs);
      handle.doc.getMap("epic").set("chats", chats);

      const treeBeforeVisibleBackfill = handle.store.getState().tree;
      mine.set("userId", "user-a");
      expect(handle.store.getState().tree).toBe(treeBeforeVisibleBackfill);

      const treeBeforeMembershipChange = handle.store.getState().tree;
      theirs.set("userId", "user-a");
      const treeAfterMembershipChange = handle.store.getState().tree;
      expect(treeAfterMembershipChange).not.toBe(treeBeforeMembershipChange);
      expect(treeAfterMembershipChange.nodeById.theirs).toBeDefined();
    } finally {
      handle.dispose();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("hides a chat when a userId flip makes it foreign", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-a", userName: "A", email: "a@example.com" },
        { userId: "user-a", username: "A" },
        [],
      );
    const { handle } = newLegacySession();
    try {
      const ghost = makeChatEntry("ghost", null, "Ghost");
      handle.doc.transact(() => {
        const chats = new Y.Map<unknown>();
        chats.set("ghost", ghost);
        handle.doc.getMap("epic").set("chats", chats);
      });

      const before = handle.store.getState();
      expect(before.chats.byId.ghost).toBeDefined();

      // Owner is backfilled to a different user: visibility flips to hidden via
      // a metadata-only change.
      ghost.set("userId", "user-b");

      const after = handle.store.getState();
      expect(after.chats.byId.ghost).toBeUndefined();
      expect(after.tree.nodeById.ghost).toBeUndefined();
    } finally {
      handle.dispose();
      useAuthStore.getState().setSignedOut();
    }
  });

  it("projects tombstones into deletedArtifacts.byId and allIds with the projection shape", () => {
    const { handle } = newLegacySession();
    handle.doc.transact(() => {
      const tombstones = new Y.Map<unknown>();
      tombstones.set(
        "ticket-1",
        makeTombstone({
          id: "ticket-1",
          kind: "ticket",
          title: "Old ticket",
          deletedAt: "2026-06-10T00:00:00Z",
          status: 2,
        }),
      );
      tombstones.set(
        "spec-1",
        makeTombstone({
          id: "spec-1",
          kind: "spec",
          title: "Old spec",
          deletedAt: "2026-06-09T00:00:00Z",
          status: null,
        }),
      );
      handle.doc.getMap("epic").set("deletedArtifacts", tombstones);
    });

    const state = handle.store.getState();
    expect(state.deletedArtifacts.allIds.slice().sort()).toEqual([
      "spec-1",
      "ticket-1",
    ]);
    expect(state.deletedArtifacts.byId["ticket-1"]).toEqual({
      id: "ticket-1",
      kind: "ticket",
      title: "Old ticket",
      deletedAt: "2026-06-10T00:00:00Z",
      status: 2,
    });
    // spec/review tombstones carry a null status.
    expect(state.deletedArtifacts.byId["spec-1"].status).toBeNull();
    handle.dispose();
  });

  it("reflects a tombstone status update and removal in the slice", () => {
    const { handle } = newLegacySession();
    const tombstones = new Y.Map<unknown>();
    const entry = makeTombstone({
      id: "t1",
      kind: "ticket",
      title: "T",
      deletedAt: "2026-06-10T00:00:00Z",
      status: 0,
    });
    handle.doc.transact(() => {
      tombstones.set("t1", entry);
      handle.doc.getMap("epic").set("deletedArtifacts", tombstones);
    });

    const before = handle.store.getState().deletedArtifacts;
    expect(before.byId.t1.status).toBe(0);

    // In-place status update on the live tombstone entry.
    entry.set("status", 2);
    const afterUpdate = handle.store.getState().deletedArtifacts;
    expect(afterUpdate.byId.t1.status).toBe(2);
    expect(afterUpdate.byId.t1).not.toBe(before.byId.t1);

    // Removing the entry drops it from byId and allIds.
    tombstones.delete("t1");
    const afterRemove = handle.store.getState().deletedArtifacts;
    expect(Object.hasOwn(afterRemove.byId, "t1")).toBe(false);
    expect(afterRemove.allIds).not.toContain("t1");
    handle.dispose();
  });

  it("a tombstone-only change does not rebuild the live artifact tree or byId", () => {
    const { handle } = newLegacySession();
    const live = createArtifactInDocForTests(handle.doc, "spec", null);

    const treeBefore = handle.store.getState().tree;
    const artifactsBefore = handle.store.getState().artifacts;
    const byIdBefore = artifactsBefore.byId;

    handle.doc.transact(() => {
      const tombstones = new Y.Map<unknown>();
      tombstones.set(
        "gone",
        makeTombstone({
          id: "gone",
          kind: "ticket",
          title: "Gone",
          deletedAt: "2026-06-10T00:00:00Z",
          status: 1,
        }),
      );
      handle.doc.getMap("epic").set("deletedArtifacts", tombstones);
    });

    const after = handle.store.getState();
    // Tombstones are not tree nodes, so the change must not set
    // structuralTreeDirty: the tree slice and the live-artifact table keep
    // their refs (no rebuild), down to the individual artifact slot.
    expect(after.tree).toBe(treeBefore);
    expect(after.artifacts).toBe(artifactsBefore);
    expect(after.artifacts.byId).toBe(byIdBefore);
    expect(after.artifacts.byId[live]).toBe(byIdBefore[live]);
    // The tombstone still landed in its own slice.
    expect(after.deletedArtifacts.byId.gone.title).toBe("Gone");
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
