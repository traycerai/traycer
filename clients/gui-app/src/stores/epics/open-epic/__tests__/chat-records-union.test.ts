/**
 * The store-backed chat RECORD channel.
 *
 * Since the single-write pivot the epic Y.Doc is no longer where a chat's
 * existence is recorded: creation writes only the chat database, and the upgrade
 * sweep DELETES a doc entry once its chat is proven published. These tests drive
 * the session through both halves - `epic.listChatRecords` rows in through
 * `applyChatRecords`, doc entries in through the epic stream - and assert what
 * the renderer's record table is in each combination.
 *
 * The ablation each of these is written against: with the union removed
 * (`chats` = the doc projection), the first test's chat is in no slice at all -
 * no record, no tree row, nothing to rename.
 *
 * The second describe block drives the PUSH half (`applyChatRecordDelta`,
 * multi-host-chats record layer) into the SAME table, with its own ablations
 * named on each test.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  ChatOldHistory,
  ChatRecordHeadStamp,
  ChatRecordSummaryV110,
  ChatRecordSummaryV111,
  ChatRecordSummaryV17,
  ChatRecordSummaryStreamV16,
} from "@traycer/protocol/host/epic/chat-records";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { createTypedMap } from "@traycer/protocol/utils/yjs-utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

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

/** A doc chat entry, exactly as a pre-pivot build projected one. */
function docChatEntry(args: {
  readonly id: string;
  readonly title: string;
  readonly parentId: string | null;
  readonly hostId: string | null;
  readonly userId?: string;
  readonly settings?: ChatRunSettings;
}): Y.Map<unknown> {
  const chat = new Y.Map<unknown>();
  chat.set("id", args.id);
  chat.set("title", args.title);
  chat.set("parentId", args.parentId);
  chat.set("createdAt", 1);
  chat.set("updatedAt", 1);
  chat.set("isTitleEditedByUser", false);
  if (args.hostId !== null) chat.set("hostId", args.hostId);
  if (args.userId !== undefined) chat.set("userId", args.userId);
  if (args.settings !== undefined) {
    chat.set("settings", createTypedMap(args.settings));
  }
  return chat;
}

/**
 * An `epic.listChatRecords@1.7` row. `docResident: false` by default because
 * that is what this builder models - a row the host's chat REGISTRY answered
 * with. Doc-resident cases override it explicitly, so a fixture never inherits
 * a home it did not mean to claim.
 */
function record(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
  return {
    chatId: "chat-1",
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: "A chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    ...overrides,
  };
}

/**
 * The same row as a `host.chatRecords.subscribe` upsert carries it: the stream
 * shape, which states neither `docResident` nor `evicted` (both are the list's).
 */
function streamRecord(
  overrides: Partial<ChatRecordSummaryStreamV16>,
): ChatRecordSummaryStreamV16 {
  const { docResident: _docResident, evicted: _evicted, ...row } = record({});
  return { ...row, ...overrides };
}

interface LegacySession {
  readonly handle: OpenedStoreForTest;
  readonly callbacks: EpicStreamCallbacks;
  /** Applies a doc mutation the way the host's replicated update would. */
  readonly mutateDoc: (mutate: (chats: Y.Map<unknown>) => void) => void;
}

interface LaneSession {
  readonly handle: OpenedStoreForTest;
}

/** An editor's task served empty over the lanes; its chats come from listed rows. */
function newLaneSession(): LaneSession {
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-test",
        title: "",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: null,
    factories: lanes.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "" }));
  return { handle };
}

function newLegacySession(seedDoc: (doc: Y.Doc) => void): LegacySession {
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
  const handle = openStoreForTest({
    epicId: "epic-test",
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
  if (captured.value === null) throw new Error("factory not invoked");
  const seed = new Y.Doc();
  seedDoc(seed);
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(seed));
  return {
    handle,
    callbacks: captured.value,
    mutateDoc: (mutate) => {
      const chats = handle.doc.getMap("epic").get("chats");
      if (!(chats instanceof Y.Map)) throw new Error("no chats map");
      mutate(chats as Y.Map<unknown>);
    },
  };
}

/**
 * Keyed explicitly rather than read back off each entry: a `Y.Map` that has not
 * been integrated into a doc yet answers `undefined` to `get`, so the id has to
 * travel beside it.
 */
function seedChats(
  entries: ReadonlyArray<readonly [string, Y.Map<unknown>]>,
): (doc: Y.Doc) => void {
  return (doc) => {
    const chats = new Y.Map<unknown>();
    for (const [id, entry] of entries) chats.set(id, entry);
    doc.getMap("epic").set("chats", chats);
  };
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

// The auth store is module-global, so a test that signs in must not leak that
// identity into the next one. Owned here at the suite level rather than by
// per-test `finally` blocks.
afterEach(() => {
  useAuthStore.getState().setSignedOut();
});

describe("chats.byId unions the host's records with the doc projection", () => {
  it("gives a swept chat back its record, its tree row and its parent", () => {
    const session = newLaneSession();
    session.handle.store.getState().applyChatRecords(
      [
        record({ chatId: "parent", title: "Parent" }),
        record({
          chatId: "swept",
          title: "Swept chat",
          parentChatId: "parent",
          isTitleEditedByUser: true,
        }),
      ],
      null,
    );

    const state = session.handle.store.getState();
    // The doc knows about neither - that is the post-sweep steady state.
    expect(state.docChats.allIds).toEqual([]);
    expect(state.chats.allIds.slice().sort()).toEqual(["parent", "swept"]);
    expect(state.chats.byId.swept).toEqual({
      id: "swept",
      title: "Swept chat",
      parentId: "parent",
      createdAt: 1,
      updatedAt: 2,
      userId: "user-a",
      ownedByViewer: true,
      hostId: "host-1",
      isTitleEditedByUser: true,
      // The registry answered for this row, so the home it states is the one
      // that reaches the projection - the post-sweep steady state is exactly
      // "the store holds it and the doc does not".
      docResident: false,
      pendingMove: false,
      settings: null,
      runSettingsSummary: "claude",
      archivedAt: null,
      appearance: undefined,
      threadOf: undefined,
      external: undefined,
      anchorMessageId: undefined,
      anchorAt: undefined,
      chatKind: undefined,
      oldHistory: undefined,
      description: undefined,
    });
    // Tree position, which is what a store-only chat lost entirely.
    expect(state.tree.nodeById.swept.parentId).toBe("parent");
    expect(state.tree.childrenByParent.parent).toEqual(["swept"]);
    expect(state.tree.rootIds).toEqual(["parent"]);
    session.handle.dispose();
  });

  it("keeps a doc-only legacy chat, by the same reference, in doc-only mode", () => {
    const session = newLegacySession(
      seedChats([
        [
          "legacy",
          docChatEntry({
            id: "legacy",
            title: "Legacy chat",
            parentId: null,
            hostId: null,
          }),
        ],
      ]),
    );
    const state = session.handle.store.getState();
    expect(state.chats.allIds).toEqual(["legacy"]);
    expect(state.chats.byId.legacy.title).toBe("Legacy chat");
    // Legacy `null` hostId semantics survive: nothing invented a host for a
    // record no registry answered for.
    expect(state.chats.byId.legacy.hostId).toBeNull();
    // Doc-only mode hands the doc slice through by reference, so nothing
    // downstream of `chats` sees a change it has to re-render for.
    expect(state.chats).toBe(state.docChats);
    session.handle.dispose();
  });

  it("degrades to doc-only when the host lacks the method", () => {
    // `E_HOST_UNSUPPORTED` means the sync hook never calls `applyChatRecords`,
    // so this session is exactly the doc-only one.
    const session = newLegacySession(
      seedChats([
        [
          "legacy",
          docChatEntry({
            id: "legacy",
            title: "Legacy chat",
            parentId: null,
            hostId: "host-1",
          }),
        ],
      ]),
    );
    const state = session.handle.store.getState();
    expect(state.chatRecords.allIds).toEqual([]);
    expect(state.chats.allIds).toEqual(["legacy"]);
    expect(state.tree.rootIds).toEqual(["legacy"]);
    session.handle.dispose();
  });

  it("does not duplicate a chat present in both, and lets the row win", () => {
    const session = newLegacySession(
      seedChats([
        [
          "both",
          docChatEntry({
            id: "both",
            title: "Frozen doc title",
            parentId: null,
            hostId: "host-1",
          }),
        ],
      ]),
    );
    session.handle.store.getState().applyChatRecords(
      [
        record({
          chatId: "both",
          title: "Renamed since",
          isTitleEditedByUser: true,
          parentChatId: null,
          archived: true,
          archivedAt: 5_000,
        }),
      ],
      null,
    );

    const state = session.handle.store.getState();
    expect(state.chats.allIds).toEqual(["both"]);
    // Every field the row carries: the doc's copy froze at whatever an earlier
    // build last projected.
    expect(state.chats.byId.both.title).toBe("Renamed since");
    expect(state.chats.byId.both.isTitleEditedByUser).toBe(true);
    expect(state.chats.byId.both.archivedAt).toBe(5_000);
    expect(state.tree.nodeById.both.title).toBe("Renamed since");
    session.handle.dispose();
  });

  it("publishes a doc-backed chat update when only its profile binding changes", () => {
    signedInAs("user-a");
    const firstSettings: ChatRunSettings = {
      harnessId: "claude",
      model: "sonnet-4.5",
      permissionMode: "full_access",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: "work",
      ultracode: false,
      profileBinding: {
        kind: "key",
        key: {
          providerId: "claude-code",
          accountId: "first-synthetic-key",
          organizationId: null,
        },
      },
    };
    const nextBinding: NonNullable<ChatRunSettings["profileBinding"]> = {
      kind: "key",
      key: {
        providerId: "claude-code",
        accountId: "second-synthetic-key",
        organizationId: null,
      },
    };
    const session = newLegacySession(
      seedChats([
        [
          "bound",
          docChatEntry({
            id: "bound",
            title: "Bound chat",
            parentId: null,
            hostId: "host-1",
            userId: "user-a",
            settings: firstSettings,
          }),
        ],
      ]),
    );
    const store = session.handle.store;
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "bound", revision: 1 }),
    });
    const before = store.getState().chats.byId.bound;
    expect(before.settings?.profileBinding).toEqual(
      firstSettings.profileBinding,
    );

    session.mutateDoc((chats) => {
      const chat = chats.get("bound");
      if (!(chat instanceof Y.Map)) throw new Error("no doc entry");
      chat.set(
        "settings",
        createTypedMap({ ...firstSettings, profileBinding: nextBinding }),
      );
    });

    const after = store.getState().chats.byId.bound;
    expect(after).not.toBe(before);
    expect(after.settings?.profileBinding).toEqual(nextBinding);
    session.handle.dispose();
  });

  it("keeps the published chats identity across a doc patch the union masks", () => {
    // A chat present in BOTH sources holds a fresh MERGED object in the union
    // on every recompute (the row wins each field, the doc supplies settings),
    // so a per-entry REFERENCE gate can never say "unchanged" for it.
    // Ablation: gate `unionInto`'s publish on reference equality instead of
    // `chatSlicesEq` and the doc mutation below - masked field-for-field by
    // the row - hands every chat consumer a new `chats` identity carrying the
    // same content.
    const session = newLegacySession(
      seedChats([
        [
          "both",
          docChatEntry({
            id: "both",
            title: "Frozen doc title",
            parentId: null,
            hostId: "host-1",
          }),
        ],
      ]),
    );
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([record({ chatId: "both", title: "Row title" })], null);
    const before = store.getState().chats;
    expect(before.byId.both.title).toBe("Row title");

    // A doc-side write to a field the row overrides anyway: the DOC slice
    // changes, the union's content does not.
    session.mutateDoc((chats) => {
      const entry = chats.get("both");
      if (!(entry instanceof Y.Map)) throw new Error("no doc entry");
      (entry as Y.Map<unknown>).set("title", "Doc renamed underneath");
    });

    expect(store.getState().docChats.byId.both.title).toBe(
      "Doc renamed underneath",
    );
    expect(store.getState().chats).toBe(before);
    session.handle.dispose();
  });

  it("un-aliases `chats` from `docChats` the moment a record answers, even when the projected content is byte-for-byte identical", () => {
    // The reverse of the alias-preserving test above: doc-only mode publishes
    // `chats` AS `docChats` (same object), and `chats === docChats` is what a
    // consumer reads as "no record layer here". If the FIRST record answer
    // for a row projects to content structurally equal to what the doc
    // already held, a naive splice of both sides independently would hand
    // back the same shared `prev` object for both - `chats` would still ===
    // `docChats` after the record layer arrived, silently lying about it.
    const session = newLegacySession(
      seedChats([
        [
          "both",
          (() => {
            const chat = docChatEntry({
              id: "both",
              title: "Same content",
              parentId: null,
              hostId: "host-1",
            });
            // Match every field `chatProjectionFromRecord` will produce below,
            // so the two projections compare EQUAL field-for-field.
            chat.set("userId", "user-a");
            chat.set("updatedAt", 2);
            chat.set("archivedAt", null);
            return chat;
          })(),
        ],
      ]),
    );
    const store = session.handle.store;
    expect(store.getState().chats).toBe(store.getState().docChats);
    const beforeRow = store.getState().chats.byId.both;

    store.getState().applyChatRecords(
      [
        record({
          chatId: "both",
          title: "Same content",
          ownerUserId: "user-a",
          originHostId: "host-1",
          updatedAt: 2,
          archived: false,
          archivedAt: null,
        }),
      ],
      null,
    );

    // Un-aliased even though nothing about the content changed.
    expect(store.getState().chats).not.toBe(store.getState().docChats);
    expect(store.getState().chats.byId.both.title).toBe("Same content");
    // The row reference DOES move on this first answer, and only on it: the
    // doc entry claims `docResident: true` (the doc is where that row lives)
    // and the record STATES the home, so the first record answer for a chat
    // present in both sources genuinely changes a projected field. Asserting
    // reference identity across that transition would be asserting that a
    // change did not happen.
    expect(beforeRow.docResident).toBe(true);
    expect(store.getState().chats.byId.both.docResident).toBe(false);
    const afterFirstAnswer = store.getState().chats.byId.both;

    // What this test is actually for: the churn is ONE-TIME, not per poll. A
    // second identical answer must re-hand the same row object, or every 20s
    // refresh would re-render every chat consumer in the epic.
    store.getState().applyChatRecords(
      [
        record({
          chatId: "both",
          title: "Same content",
          ownerUserId: "user-a",
          originHostId: "host-1",
          updatedAt: 2,
          archived: false,
          archivedAt: null,
        }),
      ],
      null,
    );
    expect(store.getState().chats.byId.both).toBe(afterFirstAnswer);
    session.handle.dispose();
  });

  it("keeps the doc entry's settings, which the registry row does not carry", () => {
    const withSettings = docChatEntry({
      id: "both",
      title: "Doc",
      parentId: null,
      hostId: "host-1",
    });
    const settings = new Y.Map<unknown>();
    settings.set("harnessId", "claude");
    settings.set("model", "opus");
    settings.set("permissionMode", "full_access");
    settings.set("reasoningEffort", null);
    settings.set("serviceTier", null);
    settings.set("agentMode", "regular");
    settings.set("profileId", null);
    withSettings.set("settings", settings);

    const session = newLegacySession(seedChats([["both", withSettings]]));
    expect(session.handle.store.getState().chats.byId.both.settings).not.toBe(
      null,
    );
    session.handle.store
      .getState()
      .applyChatRecords([record({ chatId: "both", title: "Renamed" })], null);

    const state = session.handle.store.getState();
    expect(state.chats.byId.both.title).toBe("Renamed");
    expect(state.chats.byId.both.settings?.model).toBe("opus");
    session.handle.dispose();
  });

  it("survives the sweep deleting the doc entry of a chat it still holds", () => {
    const session = newLegacySession(
      seedChats([
        [
          "swept",
          docChatEntry({
            id: "swept",
            title: "Doc title",
            parentId: null,
            hostId: "host-1",
          }),
        ],
      ]),
    );
    session.handle.store
      .getState()
      .applyChatRecords(
        [record({ chatId: "swept", title: "Live title" })],
        null,
      );
    // What `ChatDocEntrySweep` does once publication is proven.
    session.mutateDoc((chats) => chats.delete("swept"));

    const state = session.handle.store.getState();
    expect(state.docChats.allIds).toEqual([]);
    // The doc removal reconciles against the DOC slice; the record survives it.
    expect(state.chats.allIds).toEqual(["swept"]);
    expect(state.chats.byId.swept.title).toBe("Live title");
    expect(state.tree.rootIds).toEqual(["swept"]);
    session.handle.dispose();
  });

  it("keeps another user's foreign rows out of the record table", () => {
    // A replica of a chat another user owns: the union applies the same
    // display filter the doc projection does. An `own` row is the serving
    // host's word and is admitted whatever its owner (a team host's
    // environment-owned chat), so the stranger here is a FOREIGN row.
    signedInAs("user-a");
    const session = newLaneSession();
    session.handle.store.getState().applyChatRecords(
      [
        record({ chatId: "mine", ownerUserId: "user-a" }),
        record({
          chatId: "theirs",
          ownerUserId: "user-b",
          origin: "foreign",
        }),
      ],
      null,
    );

    const state = session.handle.store.getState();
    expect(state.chats.allIds).toEqual(["mine"]);
    expect(state.tree.nodeById.theirs).toBeUndefined();
    session.handle.dispose();
  });

  it("removes a chat the host stops serving, and is idempotent otherwise", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "a" }), record({ chatId: "b" })],
        null,
      );
    const afterFirst = store.getState().chats;

    // An identical answer writes nothing - the poll behind this must not
    // re-render an epic that has not changed.
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "a" }), record({ chatId: "b" })],
        null,
      );
    expect(store.getState().chats).toBe(afterFirst);

    // A deleted chat simply stops being served.
    store.getState().applyChatRecords([record({ chatId: "a" })], null);
    expect(store.getState().chats.allIds).toEqual(["a"]);
    expect(store.getState().tree.nodeById.b).toBeUndefined();
    session.handle.dispose();
  });

  it("rejects a STALE poll answer for a row a later poll already advanced past", () => {
    // The same `revision <= held.revision` guard `applyChatRecordDelta`
    // applies to a push, now on the poll's OWN merge path: a delayed
    // `epic.listChatRecords` answer serving an OLDER revision of a row must
    // not regress it, or a healthy pending rename's overlay chain would read
    // the regression as a peer overwrite and get terminally swept.
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Current", revision: 2 })],
        null,
      );
    expect(store.getState().chats.byId.c.title).toBe("Current");

    // A stale answer, fenced `null` (the caller had no ingest-seq to capture).
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Stale", revision: 1 })],
        null,
      );
    expect(store.getState().chats.byId.c.title).toBe("Current");

    // Equal is stale too, same as the delta path's guard.
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Also stale", revision: 2 })],
        null,
      );
    expect(store.getState().chats.byId.c.title).toBe("Current");

    // A genuinely newer revision still applies normally.
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Newer", revision: 3 })],
        null,
      );
    expect(store.getState().chats.byId.c.title).toBe("Newer");
    session.handle.dispose();
  });
});

describe("applyChatRecordDelta pushes into the same table the poll fills", () => {
  it("lands a brand-new chat, tree row included, with no poll in between", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecords([record({ chatId: "existing" })], null);

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "pushed",
        title: "Pushed chat",
        parentChatId: "existing",
        revision: 1,
      }),
    });

    const state = store.getState();
    expect(state.chats.allIds.slice().sort()).toEqual(["existing", "pushed"]);
    expect(state.chats.byId.pushed.title).toBe("Pushed chat");
    // The record channel's whole point: a store-only chat with a tree row.
    expect(state.tree.nodeById.pushed.parentId).toBe("existing");
    expect(state.tree.childrenByParent.existing).toEqual(["pushed"]);
    session.handle.dispose();
  });

  it("never lets a collaborator's SAME-ID row evict the viewer's own chat", () => {
    // Record identity is `(epicId, ownerUserId, chatId)`: the id is host-minted,
    // so two users can hold the same one inside one task. Ablation: key
    // `chatRecordRows` on `chatId` alone and the second delta below overwrites
    // the first - the viewer's own chat vanishes from their own sidebar because
    // somebody else created a chat whose id happened to collide.
    //
    // The collaborator's row carries a HIGHER revision, which is the realistic
    // case and the one that matters: revisions are monotonic PER RECORD, so two
    // owners' revisions for the same id are incomparable. Under id-only keying
    // the staleness guard would compare them anyway - and the bigger number
    // wins, whoever it belongs to.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "c",
        title: "Mine",
        ownerUserId: "user-a",
        revision: 2,
      }),
    });
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "c",
        title: "Theirs",
        ownerUserId: "user-b",
        originHostId: "host-2",
        origin: "foreign",
        visibility: "task",
        revision: 99,
      }),
    });

    expect(store.getState().chats.allIds).toEqual(["c"]);
    expect(store.getState().chats.byId.c.title).toBe("Mine");
    expect(store.getState().chats.byId.c.userId).toBe("user-a");
    session.handle.dispose();
  });

  it("retains a held-back row and re-derives the table when the signed-in user changes", () => {
    // The reason selecting one owner AT INGEST is safe: the raw rows are all
    // retained, so a user switch rebuilds the table rather than re-filtering a
    // selection that was already frozen. Ablation: drop the
    // `republishChatRecordsForCurrentUser` call from the auth subscription and
    // user-b signs in to user-a's chat list.
    //
    // The host's `own` word is trusted only for the identity its snapshot
    // answered: user-a's stamp does not carry over to user-b, so A's `mine`
    // and an environment-owned `own` row both stay hidden after the switch
    // until user-b's own snapshot applies.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecords(
      [
        record({ chatId: "mine", ownerUserId: "user-a" }),
        record({ chatId: "env", ownerUserId: "env_team" }),
        record({
          chatId: "theirs",
          ownerUserId: "user-b",
          origin: "foreign",
        }),
      ],
      null,
    );
    store.getState().markChatRecordListAuthoritative();
    expect(store.getState().chats.allIds.slice().sort()).toEqual([
      "env",
      "mine",
    ]);
    expect(store.getState().chatRecordListAuthoritative).toBe(true);

    signedInAs("user-b");
    expect(store.getState().chats.allIds).toEqual(["theirs"]);
    // User A's answered list cannot authorize deleting rows for user B. The
    // viewer-keyed query marks the new answer authoritative when it arrives.
    expect(store.getState().chatRecordListAuthoritative).toBe(false);

    // User B's own answer re-stamps the table, and the environment's row is
    // B's chat from then on. The host does not list A's `mine` to B.
    store.getState().applyChatRecords(
      [
        record({ chatId: "env", ownerUserId: "env_team" }),
        record({
          chatId: "theirs",
          ownerUserId: "user-b",
          origin: "foreign",
        }),
      ],
      null,
    );
    expect(store.getState().chats.allIds.slice().sort()).toEqual([
      "env",
      "theirs",
    ]);
    session.handle.dispose();
  });

  it("takes a FOREIGN row - another host's replica - into chats.byId", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "elsewhere",
        title: "On my other machine",
        originHostId: "host-2",
        origin: "foreign",
        visibility: "task",
        revision: 4,
      }),
    });

    const state = store.getState();
    expect(state.chats.allIds).toEqual(["elsewhere"]);
    // The MINTING host, carried through - a chat is bound to its host for life,
    // so a tab opened from this row must dial host-2 and not this one.
    expect(state.chats.byId.elsewhere.hostId).toBe("host-2");
    // A replica carries no settings tuple; the row only ever held a summary.
    expect(state.chats.byId.elsewhere.settings).toBeNull();
    expect(state.tree.rootIds).toEqual(["elsewhere"]);
    session.handle.dispose();
  });

  it("reads a foreign ARCHIVED row as archived, though it carries no timestamp", () => {
    // The two planes disagree about the TYPE of this fact: the host registry
    // stores a timestamp, the cloud row (which a foreign row replicates) stores
    // a boolean. Ablation: copy `archivedAt` straight through in
    // `chatProjectionFromRecord` and this row renders as an ACTIVE chat.
    const session = newLaneSession();
    session.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "foreign-archived",
        origin: "foreign",
        archived: true,
        archivedAt: null,
        updatedAt: 900,
        revision: 2,
      }),
    });

    const projection =
      session.handle.store.getState().chats.byId["foreign-archived"];
    // Exactly the row's `updatedAt`: the derivation's documented fallback for
    // an archived row with no timestamp, not just "some non-null time".
    expect(projection.archivedAt).toBe(900);
    // An own row still reports its real timestamp - the derivation adds a
    // floor, it does not overwrite what the registry knows.
    session.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "own-archived",
        archived: true,
        archivedAt: 5_000,
        revision: 2,
      }),
    });
    expect(
      session.handle.store.getState().chats.byId["own-archived"].archivedAt,
    ).toBe(5_000);
    session.handle.dispose();
  });

  it("rejects a STALE-revision upsert and accepts the next fresh one", () => {
    // Ablation: drop the `record.revision <= held.revision` guard and the
    // replayed frame below reinstates "Old title" - a rename that undoes itself
    // whenever the transport redelivers, reorders or duplicates a delta.
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Current", revision: 5 })],
        null,
      );

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "c", title: "Old title", revision: 4 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("Current");

    // Equal is stale too: revisions are per-chat monotonic, so "not newer" is
    // the test, not "older".
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "c", title: "Same revision", revision: 5 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("Current");

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "c", title: "Newer", revision: 6 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("Newer");
    session.handle.dispose();
  });

  it("removes the row - the sidebar's tree row goes with it - and records why", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "a" }), record({ chatId: "gone" })],
        null,
      );
    expect(store.getState().tree.rootIds.slice().sort()).toEqual(["a", "gone"]);

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "gone",
      reason: "revoked",
    });

    const state = store.getState();
    expect(state.chats.allIds).toEqual(["a"]);
    // What makes the sidebar row disappear: nothing in the sidebar is asked to
    // do anything, the row simply stops being in the tree it renders from.
    expect(state.tree.rootIds).toEqual(["a"]);
    expect(state.tree.nodeById.gone).toBeUndefined();
    expect(state.chatRetractions).toEqual({ gone: "revoked" });
    session.handle.dispose();
  });

  it("keeps the retraction reason for a chat this session never held a record for", () => {
    // The cross-host case: the tab was opened from the unified sidebar, so the
    // record table never had the row, and the removal changes no slice at all.
    // Ablation: gate `publishChatRecords` on `chatSlicesEq` alone and the open
    // tab is never told - it keeps rendering a transcript it may no longer read.
    const session = newLaneSession();
    session.handle.store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "never-held",
      reason: "deleted",
    });
    expect(session.handle.store.getState().chatRetractions).toEqual({
      "never-held": "deleted",
    });
    session.handle.dispose();
  });

  it("is absorbing: neither a later upsert nor a stale poll resurrects the row", () => {
    // Ablation: drop the retraction check from `applyChatRecords` and the
    // in-flight poll below puts the chat straight back, seconds after its tab
    // announced it was gone.
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([record({ chatId: "gone", revision: 1 })], null);
    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "gone",
      reason: "deleted",
    });

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({ chatId: "gone", revision: 99 }),
    });
    expect(store.getState().chats.allIds).toEqual([]);

    // An `epic.listChatRecords` answer issued BEFORE the removal, landing after.
    store
      .getState()
      .applyChatRecords([record({ chatId: "gone", revision: 1 })], null);
    expect(store.getState().chats.allIds).toEqual([]);
    expect(store.getState().chatRetractions).toEqual({ gone: "deleted" });
    session.handle.dispose();
  });

  it("is idempotent on a redelivered removal", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([record({ chatId: "a", revision: 2 })], null);
    const before = store.getState().chats;

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "b",
      reason: "deleted",
    });
    // The FIRST removal re-projects even though it changed no row - that is the
    // deliberate gate bypass that lets a cross-host tab hear about its own
    // retraction. Same content, new identity.
    const afterFirstRemove = store.getState().chats;
    expect(afterFirstRemove).toEqual(before);

    // The redelivered one is a no-op end to end: same reason, row already gone.
    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "b",
      reason: "deleted",
    });
    expect(store.getState().chats).toBe(afterFirstRemove);

    // And an unchanged poll answer still writes nothing, as it always has.
    store
      .getState()
      .applyChatRecords([record({ chatId: "a", revision: 2 })], null);
    expect(store.getState().chats).toBe(afterFirstRemove);
    session.handle.dispose();
  });
});

/**
 * `beginPendingChatCreation` / `clearPendingChatCreation` (chat-sync-v2
 * ticket A5) - the registry that makes a just-created chat visible before its
 * record completes the round trip. These drive the SAME store the two
 * describe blocks above do, so a pending row and a record row are exercised
 * through the one seam (`publishChatRecords`) both the poll and the push path
 * share.
 */
describe("pending chat creations", () => {
  it("survives the poll's omission retraction when the answer does not include it yet", () => {
    signedInAs("user-a");
    // Ablation: this is the whole point of the test. Fold the union out of
    // `publishChatRecords` and the second `applyChatRecords` below - which
    // reconciles `chatRecordRows` against what the answer carries and knows
    // nothing about "just-created" - evicts it exactly like any other stale
    // entry would be.
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecords([record({ chatId: "existing" })], null);
    store.getState().beginPendingChatCreation({
      chatId: "just-created",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.allIds.slice().sort()).toEqual([
      "existing",
      "just-created",
    ]);

    // A poll answer issued before the create was even sent - it cannot know
    // about "just-created" - landing after.
    store.getState().applyChatRecords([record({ chatId: "existing" })], null);

    expect(store.getState().chats.allIds.slice().sort()).toEqual([
      "existing",
      "just-created",
    ]);
    expect(store.getState().chatRecords.allIds.slice().sort()).toEqual([
      "existing",
      "just-created",
    ]);
    expect(store.getState().tree.nodeById["just-created"]).toBeDefined();
    session.handle.dispose();
  });

  it("is replaced, not duplicated, when its own record arrives via the poll", () => {
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "just-created",
      hostId: "submit-host",
      parentChatId: "parent-x",
      title: "",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.byId["just-created"].hostId).toBe(
      "submit-host",
    );

    store.getState().applyChatRecords(
      [
        record({
          chatId: "just-created",
          title: "Served title",
          originHostId: "served-host",
          parentChatId: null,
        }),
      ],
      null,
    );

    const state = store.getState();
    expect(
      state.chats.allIds.filter((id) => id === "just-created"),
    ).toHaveLength(1);
    // The served row wins every field - the submit-time guess is gone, not
    // merged with it.
    expect(state.chats.byId["just-created"].title).toBe("Served title");
    expect(state.chats.byId["just-created"].hostId).toBe("served-host");
    expect(state.chats.byId["just-created"].parentId).toBeNull();
    session.handle.dispose();
  });

  it("is replaced, not duplicated, when its own record arrives via a push delta", () => {
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "just-created",
      hostId: "submit-host",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: record({
        chatId: "just-created",
        title: "Pushed title",
        originHostId: "served-host",
        revision: 1,
      }),
    });

    const state = store.getState();
    expect(
      state.chats.allIds.filter((id) => id === "just-created"),
    ).toHaveLength(1);
    expect(state.chats.byId["just-created"].title).toBe("Pushed title");
    expect(state.chats.byId["just-created"].hostId).toBe("served-host");
    session.handle.dispose();
  });

  it("does not poison the record revision guard when a real row hands the pending one over", () => {
    signedInAs("user-a");
    // Pins the reason the pending map is held separately from
    // `chatRecordRows` rather than seeded into it with a fabricated
    // `revision: 0`: that would make the real row's own first delta (also
    // revision 0) read as a replay of itself and be dropped, stranding the
    // stand-in permanently.
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "c",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: streamRecord({ chatId: "c", title: "First", revision: 0 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("First");

    // A re-delivery of that same first revision is still stale and dropped.
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: streamRecord({ chatId: "c", title: "Replayed", revision: 0 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("First");

    // A genuinely newer revision still applies normally.
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: streamRecord({ chatId: "c", title: "Second", revision: 1 }),
    });
    expect(store.getState().chats.byId.c.title).toBe("Second");
    session.handle.dispose();
  });

  it("clearPendingChatCreation drops the row and republishes; a no-op for an unknown chat", () => {
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "doomed",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.allIds).toEqual(["doomed"]);

    store.getState().clearPendingChatCreation("doomed");
    expect(store.getState().chats.allIds).toEqual([]);

    // Idempotent: clearing an id nothing is retained for writes nothing, so
    // it must not hand out a fresh `chats` identity either.
    const after = store.getState().chats;
    store.getState().clearPendingChatCreation("no-such-chat");
    expect(store.getState().chats).toBe(after);
    session.handle.dispose();
  });

  it("is retired by a retraction, and a later registration for the same chat is refused", () => {
    signedInAs("user-a");
    // Removal is absorbing and outranks a creation this session is still
    // holding open: a pending row is the weakest claim there is.
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "doomed",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.allIds).toEqual(["doomed"]);

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "doomed",
      reason: "deleted",
    });
    expect(store.getState().chats.allIds).toEqual([]);
    expect(store.getState().chatRetractions).toEqual({ doomed: "deleted" });

    store.getState().beginPendingChatCreation({
      chatId: "doomed",
      hostId: "host-1",
      parentChatId: null,
      title: "retry",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.allIds).toEqual([]);
    session.handle.dispose();
  });

  it("hides a pending creation from a different signed-in user, and restores it on switching back", () => {
    // Same display filter the record and doc slices apply, at the same
    // projection-time boundary - see the "keeps another signed-in user's rows
    // out" test above for the record-row equivalent.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "mine",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    expect(store.getState().chats.allIds).toEqual(["mine"]);

    signedInAs("user-b");
    expect(store.getState().chats.allIds).toEqual([]);

    signedInAs("user-a");
    expect(store.getState().chats.allIds).toEqual(["mine"]);
    session.handle.dispose();
  });

  it("is not retired by a COLLABORATOR's same-id record, through either path", () => {
    // The pending-side half of "never lets a collaborator's SAME-ID row evict
    // the viewer's own chat" above, and the reason retirement keys on
    // `(ownerUserId, chatId)` rather than the id: `chatId` is not globally
    // unique, so two owners can hold the same one inside one task.
    //
    // Ablation: retire on `chatId` alone and user-b's row - which is filtered
    // straight back out of the published table because it is not user-a's -
    // silently takes user-a's just-created chat down with it. The user watches
    // the agent they just made disappear because a collaborator's unrelated
    // chat happened to collide.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().beginPendingChatCreation({
      chatId: "c",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    const theirs = record({
      chatId: "c",
      ownerUserId: "user-b",
      originHostId: "host-2",
      title: "Theirs",
      origin: "foreign",
      visibility: "task",
      revision: 99,
    });

    // Push path.
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: theirs,
    });
    expect(store.getState().chats.allIds).toEqual(["c"]);
    expect(store.getState().chats.byId.c.userId).toBe("user-a");
    expect(store.getState().chats.byId.c.hostId).toBe("host-1");

    // Poll path.
    store.getState().applyChatRecords([theirs], null);
    expect(store.getState().chats.allIds).toEqual(["c"]);
    expect(store.getState().chats.byId.c.userId).toBe("user-a");

    // The viewer's OWN row still hands over normally - the narrowing is on
    // identity, not a blanket refusal to reconcile.
    store
      .getState()
      .applyChatRecords(
        [record({ chatId: "c", title: "Mine", revision: 3 })],
        null,
      );
    expect(store.getState().chats.byId.c.title).toBe("Mine");
    expect(store.getState().chats.byId.c.hostId).toBe("host-1");
    session.handle.dispose();
  });

  it("retains even when the record beat the create's answer, so a stale poll cannot leave nothing", () => {
    // An ordering the create cannot control: the owning host pushes its record
    // the moment it commits, so the delta can arrive BEFORE `epic.createChat`
    // answers.
    //
    // Ablation: refuse the registration in that case - "there is already a real
    // row, nothing to stand in for" - and the list answer below, issued after
    // the push was ingested yet legitimately omitting the row (cross-host, the
    // session host's own SQLite lags a foreign commit by the replication
    // path), retracts that row leaving NEITHER a record nor a stand-in. The
    // chat vanishes until another poll, which cross-host is minutes away.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;
    const served = record({ chatId: "c", title: "Served", revision: 4 });

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: served,
    });
    store.getState().beginPendingChatCreation({
      chatId: "c",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
    // Retained, but SHADOWED: while the real row is there it wins every field.
    expect(store.getState().chats.allIds).toEqual(["c"]);
    expect(store.getState().chats.byId.c.title).toBe("Served");

    // The omitting answer lands, fenced AFTER the push ingest - so the
    // omission is sanctioned to retract the served row (an answer whose fence
    // predated the ingest would hold it instead; that fence behavior is the
    // monotonic-merge contract's own test, in the applyChatRecords block).
    store.getState().applyChatRecords([], store.getState().peekChatIngestSeq());
    expect(store.getState().chats.allIds).toEqual(["c"]);
    expect(store.getState().chats.byId.c.title).toBe("");

    // The next answer that carries the row hands over and retires the stand-in
    // - proven by the answer after it, which now empties the table for real.
    store.getState().applyChatRecords([served], null);
    expect(store.getState().chats.byId.c.title).toBe("Served");
    store.getState().applyChatRecords([], null);
    expect(store.getState().chats.allIds).toEqual([]);
    session.handle.dispose();
  });

  it("files the stand-in under the CAPTURED owner, not whoever is signed in when it lands", () => {
    // The create was authorized as user-a; the profile changed while it was in
    // flight, and the host's answer arrives with user-b signed in. Reading the
    // profile here would file user-a's chat under user-b - visible to a user who
    // never made it, and unretirable by user-a's real record, which arrives
    // under its actual owner and so never matches the row.
    signedInAs("user-a");
    const session = newLaneSession();
    const store = session.handle.store;

    signedInAs("user-b");
    store.getState().beginPendingChatCreation({
      chatId: "created-as-a",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });

    // Invisible to the user now signed in...
    expect(store.getState().chats.allIds).toEqual([]);

    // ...and still user-a's when they come back, where its own record retires it.
    signedInAs("user-a");
    expect(store.getState().chats.allIds).toEqual(["created-as-a"]);
    store
      .getState()
      .applyChatRecords([record({ chatId: "created-as-a" })], null);
    expect(store.getState().chats.byId["created-as-a"].userId).toBe("user-a");
    session.handle.dispose();
  });

  it("refuses to retain a creation the caller could not attribute", () => {
    // A stand-in has to say whose it is: the registry keys on
    // `(ownerUserId, chatId)`, and an unattributed row could be retired by a
    // stranger's same-id record or rendered to whoever signs in next. Refusing
    // degrades to the behavior that existed before this registry - the chat
    // surfaces when its own record arrives - which is why every test above
    // names an owner.
    //
    // `null` is how the CALLER reports "nobody was signed in when the request
    // left". The store no longer reads the profile itself, so this is the whole
    // of the unattributed case rather than a stand-in for an empty auth store.
    const session = newLaneSession();
    const store = session.handle.store;

    store.getState().beginPendingChatCreation({
      chatId: "unattributed",
      hostId: "host-1",
      parentChatId: null,
      title: "",
      ownerUserId: null,
    });

    expect(store.getState().chats.allIds).toEqual([]);
    session.handle.dispose();
  });
});

/**
 * The publication HEAD plane, which rides beside the record table rather than
 * inside it (see `../chat-record-head`).
 *
 * These are the cases the record table's own `revision` guard cannot express,
 * which is the entire reason the head is a separate plane: its ordering fact
 * is the server-monotonic `publishedAt`, and it moves independently of the
 * metadata revision in BOTH directions.
 */
describe("chatRecordHeads merges on publishedAt, independently of revision", () => {
  const HEAD: ChatRecordHeadStamp = {
    headSha256: "a".repeat(64),
    throughRecordSeq: 3,
    publishedAt: 1_000,
  };

  /** A `@1.2` list row - `record()` plus whatever it says about a head. */
  function published(
    overrides: Partial<ChatRecordSummaryV17>,
  ): ChatRecordSummaryV17 {
    const { head, ...rest } = overrides;
    return { ...record(rest), head };
  }

  const keyOf = (ownerUserId: string, chatId: string): string =>
    `${ownerUserId}\u001f${chatId}`;

  it("keys a served head on the record identity, not the chat id alone", () => {
    const session = newLaneSession();
    const store = session.handle.store;

    store
      .getState()
      .applyChatRecords(
        [
          published({ chatId: "shared", ownerUserId: "user-a", head: HEAD }),
          published({ chatId: "shared", ownerUserId: "user-b", head: null }),
        ],
        null,
      );

    // `chatId` is host-minted and two owners can hold the same one, so keying
    // on it alone would let one collaborator's row answer for the other's.
    expect(store.getState().chatRecordHeads).toEqual({
      [keyOf("user-a", "shared")]: HEAD,
    });
    session.handle.dispose();
  });

  it("lands a head-only delta the record table's revision guard drops", () => {
    // THE case the plane exists for: a turn is published and nothing is
    // renamed, so the row arrives at an UNCHANGED revision. The record table
    // correctly rejects it - no metadata is newer - and the head must land
    // anyway.
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([record({ chatId: "c", revision: 4 })], null);
    const titleBefore = store.getState().chats.byId["c"].title;

    const next: ChatRecordHeadStamp = { ...HEAD, publishedAt: 2_000 };
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: published({
        chatId: "c",
        revision: 4,
        title: "ignored",
        head: next,
      }),
    });

    expect(store.getState().chatRecordHeads[keyOf("user-a", "c")]).toEqual(
      next,
    );
    // Ablation: the metadata half must still be governed by `revision`, so the
    // stale title on that same frame is still refused.
    expect(store.getState().chats.byId["c"].title).toBe(titleBefore);
    session.handle.dispose();
  });

  it("never clears a held head with a row that states none", () => {
    // Absent (an older peer's row) and `null` (a host's "no publication") are
    // both silence, not a retraction. A rename racing a publication would
    // otherwise send the tile back to an unkeyed read.
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([published({ chatId: "c", head: HEAD })], null);

    store
      .getState()
      .applyChatRecords(
        [published({ chatId: "c", revision: 2, head: null })],
        null,
      );
    store
      .getState()
      .applyChatRecords([record({ chatId: "c", revision: 3 })], null);

    expect(store.getState().chatRecordHeads[keyOf("user-a", "c")]).toEqual(
      HEAD,
    );
    session.handle.dispose();
  });

  it("refuses a head that does not advance publishedAt, and keeps identity", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([published({ chatId: "c", head: HEAD })], null);
    const held = store.getState().chatRecordHeads;

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: published({
        chatId: "c",
        revision: 9,
        head: { ...HEAD, headSha256: "b".repeat(64), publishedAt: 500 },
      }),
    });

    // Same TABLE object, so nothing keyed on a stamp re-renders - which is
    // what makes the 20s poll free while an epic is quiet.
    expect(store.getState().chatRecordHeads).toBe(held);
    session.handle.dispose();
  });

  it("drops the head on a remove, which is the only thing that retracts one", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store
      .getState()
      .applyChatRecords([published({ chatId: "c", head: HEAD })], null);

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "c",
      reason: "deleted",
    });

    expect(store.getState().chatRecordHeads).toEqual({});
    session.handle.dispose();
  });
});

describe("chatRecordStarters follows the served chat rows", () => {
  function starterRecord(input: {
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly revision: number;
    readonly starterUserId: string | null;
  }): ChatRecordSummaryV17 {
    const { starterUserId, ...overrides } = input;
    return {
      ...record(overrides),
      head: null,
      ...(starterUserId === null ? {} : { starterUserId }),
    };
  }

  function starterStreamRecord(input: {
    readonly chatId: string;
    readonly ownerUserId: string;
    readonly revision: number;
    readonly starterUserId: string;
  }): ChatRecordSummaryStreamV16 {
    return {
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
      originHostId: "host-1",
      title: "A chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: "claude",
      revision: input.revision,
      visibility: "private",
      origin: "own",
      head: null,
      starterUserId: input.starterUserId,
      pendingMove: false,
    };
  }

  const keyOf = (ownerUserId: string, chatId: string): string =>
    `${ownerUserId}\u001f${chatId}`;

  it("folds starter ids from both the list answer and a stream upsert", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecords(
      [
        starterRecord({
          chatId: "listed",
          ownerUserId: "owner-list",
          revision: 1,
          starterUserId: "u-priya",
        }),
      ],
      null,
    );

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: starterStreamRecord({
        chatId: "streamed",
        ownerUserId: "owner-stream",
        revision: 1,
        starterUserId: "u-kai",
      }),
    });

    expect(store.getState().chatRecordStarters).toEqual({
      [keyOf("owner-list", "listed")]: "u-priya",
      [keyOf("owner-stream", "streamed")]: "u-kai",
    });
    session.handle.dispose();
  });

  it("keeps a held starter when a later row omits it and reuses the table for the same starter", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    const first = starterRecord({
      chatId: "chat-1",
      ownerUserId: "owner-a",
      revision: 1,
      starterUserId: "u-priya",
    });
    store.getState().applyChatRecords([first], null);
    const held = store.getState().chatRecordStarters;

    store.getState().applyChatRecords(
      [
        starterRecord({
          chatId: "chat-1",
          ownerUserId: "owner-a",
          revision: 2,
          starterUserId: null,
        }),
      ],
      null,
    );
    expect(store.getState().chatRecordStarters).toBe(held);

    store.getState().applyChatRecords(
      [
        starterRecord({
          chatId: "chat-1",
          ownerUserId: "owner-a",
          revision: 3,
          starterUserId: "u-priya",
        }),
      ],
      null,
    );
    expect(store.getState().chatRecordStarters).toBe(held);
    session.handle.dispose();
  });

  it("drops every owner's starter for a chat when its stream removes that chat", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    store.getState().applyChatRecords(
      [
        starterRecord({
          chatId: "shared-chat-id",
          ownerUserId: "owner-a",
          revision: 1,
          starterUserId: "u-priya",
        }),
        starterRecord({
          chatId: "shared-chat-id",
          ownerUserId: "owner-b",
          revision: 1,
          starterUserId: "u-kai",
        }),
      ],
      null,
    );

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId: "shared-chat-id",
      reason: "deleted",
    });

    expect(store.getState().chatRecordStarters).toEqual({});
    session.handle.dispose();
  });
});

describe("chatRecordInitialPermissionModes follows the served chat rows", () => {
  it("sets from a mode, clears on a null row, and drops on a stream removal", () => {
    const session = newLaneSession();
    const store = session.handle.store;
    const chatId = "settings-less-chat";
    const ownerUserId = "owner-a";
    const key = chatRecordKey(ownerUserId, chatId);

    store.getState().applyChatRecords(
      [
        record({
          chatId,
          ownerUserId,
          initialPermissionMode: "full_access",
        }),
      ],
      null,
    );
    expect(store.getState().chatRecordInitialPermissionModes).toEqual({
      [key]: "full_access",
    });

    store
      .getState()
      .applyChatRecords(
        [record({ chatId, ownerUserId, initialPermissionMode: null })],
        null,
      );
    expect(store.getState().chatRecordInitialPermissionModes).toEqual({});

    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: "epic-test",
      record: {
        chatId,
        ownerUserId,
        originHostId: "host-1",
        title: "A chat",
        isTitleEditedByUser: false,
        parentChatId: null,
        createdAt: 1,
        updatedAt: 2,
        archived: false,
        archivedAt: null,
        runSettingsSummary: null,
        revision: 2,
        visibility: "private",
        origin: "own",
        head: null,
        starterUserId: ownerUserId,
        pendingMove: false,
        initialPermissionMode: "full_access",
      },
    });
    expect(store.getState().chatRecordInitialPermissionModes).toEqual({
      [key]: "full_access",
    });

    store.getState().applyChatRecordDelta({
      kind: "remove",
      epicId: "epic-test",
      chatId,
      reason: "deleted",
    });
    expect(store.getState().chatRecordInitialPermissionModes).toEqual({});
    session.handle.dispose();
  });
});

describe("a chat's old-history state follows its record", () => {
  const FOLDED: ChatOldHistory = {
    version: 1,
    state: "folded",
    messageId: "her-first",
    at: 5_000,
  };

  function recordWith(
    overrides: Partial<ChatRecordSummaryV110>,
  ): ChatRecordSummaryV110 {
    return { ...record({}), publicId: null, ...overrides };
  }

  it("reaches the chat's projection from its record", () => {
    const session = newLaneSession();

    session.handle.store
      .getState()
      .applyChatRecords(
        [recordWith({ oldHistory: { version: 1, state: "unfolded" } })],
        null,
      );

    expect(
      session.handle.store.getState().chats.byId["chat-1"].oldHistory,
    ).toEqual({ version: 1, state: "unfolded" });
    session.handle.dispose();
  });

  it("is absent from the projection when the record states nothing", () => {
    const session = newLaneSession();

    session.handle.store.getState().applyChatRecords([recordWith({})], null);

    expect(
      session.handle.store.getState().chats.byId["chat-1"].oldHistory,
    ).toBeUndefined();
    session.handle.dispose();
  });

  it("republishes the chat when its record moves from unfolded to folded", () => {
    const session = newLaneSession();
    const { store } = session.handle;
    store.getState().applyChatRecords(
      [
        recordWith({
          revision: 1,
          oldHistory: { version: 1, state: "unfolded" },
        }),
      ],
      null,
    );
    const before = store.getState().chats.byId["chat-1"];

    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 2, oldHistory: FOLDED })],
        null,
      );

    const after = store.getState().chats.byId["chat-1"];
    expect(after).not.toBe(before);
    expect(after.oldHistory).toEqual(FOLDED);
    session.handle.dispose();
  });

  it("republishes the chat when only the folded message or its time changes", () => {
    const session = newLaneSession();
    const { store } = session.handle;
    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 1, oldHistory: FOLDED })],
        null,
      );
    const first = store.getState().chats.byId["chat-1"];

    store.getState().applyChatRecords(
      [
        recordWith({
          revision: 2,
          oldHistory: { ...FOLDED, at: 6_000 },
        }),
      ],
      null,
    );
    const second = store.getState().chats.byId["chat-1"];
    expect(second).not.toBe(first);

    store.getState().applyChatRecords(
      [
        recordWith({
          revision: 3,
          oldHistory: { ...FOLDED, at: 6_000, messageId: "her-other" },
        }),
      ],
      null,
    );
    const third = store.getState().chats.byId["chat-1"];
    expect(third).not.toBe(second);
    expect(third.oldHistory).toMatchObject({ messageId: "her-other" });
    session.handle.dispose();
  });

  it("keeps the chat's projection by reference when a later record states the same old history", () => {
    const session = newLaneSession();
    const { store } = session.handle;
    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 1, oldHistory: FOLDED })],
        null,
      );
    const before = store.getState().chats.byId["chat-1"];

    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 2, oldHistory: { ...FOLDED } })],
        null,
      );

    expect(store.getState().chats.byId["chat-1"]).toBe(before);
    session.handle.dispose();
  });
});

describe("a bot's description follows its record", () => {
  function recordWith(
    overrides: Partial<ChatRecordSummaryV111>,
  ): ChatRecordSummaryV111 {
    return { ...record({}), publicId: null, ...overrides };
  }

  it("reaches the chat's projection, and republishes it only when the text changes", () => {
    const session = newLaneSession();
    const { store } = session.handle;
    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 1, description: "Reviews pull requests" })],
        null,
      );
    const first = store.getState().chats.byId["chat-1"];
    expect(first.description).toBe("Reviews pull requests");

    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 2, description: "Reviews pull requests" })],
        null,
      );
    expect(store.getState().chats.byId["chat-1"]).toBe(first);

    store
      .getState()
      .applyChatRecords(
        [recordWith({ revision: 3, description: "Triages issues" })],
        null,
      );
    const changed = store.getState().chats.byId["chat-1"];
    expect(changed).not.toBe(first);
    expect(changed.description).toBe("Triages issues");
    session.handle.dispose();
  });
});
