import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  EpicStreamCallbacks,
  EpicStreamClient,
} from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { buildEpicNodeTree } from "@/lib/artifacts/node-display";
import type { EpicNodeRecord } from "@/lib/artifacts/node-display";
import {
  projectArtifactsSliceForTests as projectArtifacts,
  projectChatsSliceForTests as projectChats,
} from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { EpicTreeNodeType } from "@/stores/epics/open-epic/types";

interface BuildTreeRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: EpicTreeNodeType;
}

function buildTreeRecords(
  doc: Y.Doc,
  currentUserId: string | null,
): ReadonlyArray<BuildTreeRow> {
  const artifacts = projectArtifacts(doc);
  const chats = projectChats(doc, currentUserId);
  const tree = projectTreeSlice(artifacts, chats);
  return Object.values(tree.nodeById).map((node) => ({
    id: node.id,
    parentId: node.parentId,
    name: node.title,
    type: node.type,
  }));
}

interface FakeStream {
  callbacks: EpicStreamCallbacks;
}

function fakeFactory(): {
  factory: EpicStreamClientFactory;
  handle: () => FakeStream;
} {
  let current: FakeStream | null = null;
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    current = { callbacks };
    const client: Pick<
      EpicStreamClient,
      | "applyUpdate"
      | "awareness"
      | "applyArtifactRoomUpdate"
      | "artifactRoomAwareness"
      | "retryMigration"
      | "close"
    > = {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
    return client;
  };
  return {
    factory,
    handle: () => {
      if (current === null) throw new Error("not invoked");
      return current;
    },
  };
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: "epic-x",
      title: "Epic X",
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
    hostStateVectorBase64: "AA==",
  };
}

describe("open-epic-store doc projection", () => {
  beforeEach(() => {
    if (typeof window !== "undefined") {
      window.localStorage.clear();
    }
  });

  it("doc receives seeded artifacts after snapshot", () => {
    const { factory, handle } = fakeFactory();
    const opened = openStoreForTest({
      epicId: "epic-x",
      userId: null,
      // The factories go to the COMPOSITION now, not the store:
      // `createOpenEpicStore` stopped constructing a runtime, so a
      // suite that used to hand it a `streamClientFactory` has nothing
      // to hand it. `handle.doc` still resolves because this harness
      // builds the runtime in THIS thread.
      factories: {
        streamClientFactory: factory,
        laneSelection: null,
      },
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    });

    const donor = new Y.Doc();
    const epic = donor.getMap("epic");
    const artifacts = new Y.Map<unknown>();
    const entry = new Y.Map<unknown>();
    entry.set("id", "spec-1");
    entry.set("kind", "spec");
    entry.set("title", "Spec 1");
    entry.set("parentId", null);
    entry.set("artifactRoomId", "artifact-room-0");
    artifacts.set("spec-1", entry);
    epic.set("artifacts", artifacts);

    const snapshotBytes = Y.encodeStateAsUpdate(donor);
    handle().callbacks.onSnapshot(makeMeta(), snapshotBytes);

    const liveArtifacts = opened.doc.getMap("epic").get("artifacts");
    expect(liveArtifacts).toBeInstanceOf(Y.Map);
    const liveEntry = (liveArtifacts as Y.Map<unknown>).get("spec-1");
    expect(liveEntry).toBeInstanceOf(Y.Map);
    expect((liveEntry as Y.Map<unknown>).get("title")).toBe("Spec 1");
    expect(
      opened.store.getState().artifacts.byId["spec-1"].artifactRoomId,
    ).toBe("artifact-room-0");
    opened.dispose();
  });

  it("surfaces review artifacts in buildTreeRecords", () => {
    const doc = new Y.Doc();
    const epic = doc.getMap("epic");
    const artifacts = new Y.Map<unknown>();
    const review = new Y.Map<unknown>();
    review.set("id", "review-1");
    review.set("kind", "review");
    review.set("title", "Code review");
    review.set("parentId", null);
    review.set("createdAt", 0);
    review.set("updatedAt", 0);
    review.set("content", new Y.XmlFragment());
    artifacts.set("review-1", review);
    epic.set("artifacts", artifacts);

    const records = buildTreeRecords(doc, null);
    const match = records.find((r) => r.id === "review-1");
    expect(match).toBeDefined();
    expect(match?.type).toBe("review");
    expect(match?.name).toBe("Code review");
  });

  it("rejects chat settings without agentMode", () => {
    const doc = new Y.Doc();
    const epic = doc.getMap("epic");
    const chats = new Y.Map<unknown>();
    const chat = new Y.Map<unknown>();
    chat.set("id", "chat-1");
    chat.set("title", "Chat");
    chat.set("parentId", null);
    chat.set("createdAt", 0);
    chat.set("updatedAt", 0);
    chat.set("userId", "user-1");
    chat.set("hostId", "host-1");
    chat.set("isTitleEditedByUser", false);
    chat.set("settings", {
      harnessId: "codex",
      model: null,
      permissionMode: "supervised",
      reasoningEffort: null,
    });
    chats.set("chat-1", chat);
    epic.set("chats", chats);

    const projected = projectChats(doc, null);

    expect(projected.byId["chat-1"].settings).toBeNull();
  });

  it("projects chat settings persisted as a nested Y.Map (host shape)", () => {
    const doc = new Y.Doc();
    const epic = doc.getMap("epic");
    const chats = new Y.Map<unknown>();
    const chat = new Y.Map<unknown>();
    chat.set("id", "chat-1");
    chat.set("title", "Chat");
    chat.set("parentId", null);
    chat.set("createdAt", 0);
    chat.set("updatedAt", 0);
    chat.set("userId", "user-1");
    chat.set("hostId", "host-1");
    chat.set("isTitleEditedByUser", false);
    // The host persists settings via `createTypedMap`, i.e. a nested Y.Map -
    // not a plain object. The projector must serialize before validating.
    const settings = new Y.Map<unknown>();
    settings.set("harnessId", "codex");
    settings.set("model", "gpt-5.6-terra");
    settings.set("permissionMode", "supervised");
    settings.set("reasoningEffort", null);
    settings.set("serviceTier", null);
    settings.set("agentMode", "regular");
    settings.set("profileId", "profile-uuid");
    chat.set("settings", settings);
    chats.set("chat-1", chat);
    epic.set("chats", chats);

    const projected = projectChats(doc, null);

    expect(projected.byId["chat-1"].settings).toEqual({
      ultracode: false,
      harnessId: "codex",
      model: "gpt-5.6-terra",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: "profile-uuid",
    });
  });

  it("filters foreign-owner chats out of shim-built tree records", () => {
    const doc = new Y.Doc();
    const epic = doc.getMap("epic");
    const chats = new Y.Map<unknown>();

    const mine = new Y.Map<unknown>();
    mine.set("id", "mine");
    mine.set("title", "Mine");
    mine.set("parentId", null);
    mine.set("createdAt", 0);
    mine.set("updatedAt", 0);
    mine.set("userId", "user-a");
    chats.set("mine", mine);

    const theirs = new Y.Map<unknown>();
    theirs.set("id", "theirs");
    theirs.set("title", "Theirs");
    theirs.set("parentId", null);
    theirs.set("createdAt", 1);
    theirs.set("updatedAt", 1);
    theirs.set("userId", "user-b");
    chats.set("theirs", theirs);

    epic.set("chats", chats);

    const records = buildTreeRecords(doc, "user-a");

    expect(records.map((record) => record.id)).toEqual(["mine"]);
  });

  it("preserves child-of-review parent links in buildEpicNodeTree", () => {
    const doc = new Y.Doc();
    const epic = doc.getMap("epic");
    const artifacts = new Y.Map<unknown>();

    const review = new Y.Map<unknown>();
    review.set("id", "review-1");
    review.set("kind", "review");
    review.set("title", "Review root");
    review.set("parentId", null);
    review.set("content", new Y.XmlFragment());
    artifacts.set("review-1", review);

    const story = new Y.Map<unknown>();
    story.set("id", "story-1");
    story.set("kind", "story");
    story.set("title", "Child story");
    story.set("parentId", "review-1");
    story.set("content", new Y.XmlFragment());
    artifacts.set("story-1", story);

    epic.set("artifacts", artifacts);

    const records: ReadonlyArray<EpicNodeRecord> = buildTreeRecords(
      doc,
      null,
    ).map((r) => ({
      id: r.id,
      parentId: r.parentId,
      name: r.name,
      type: r.type,
      hostId: "test-host",
    }));

    const tree = buildEpicNodeTree(records);
    expect(tree.length).toBe(1);
    expect(tree[0].id).toBe("review-1");
    const children = tree[0].children ?? [];
    expect(children.length).toBe(1);
    expect(children[0].id).toBe("story-1");
  });
});
