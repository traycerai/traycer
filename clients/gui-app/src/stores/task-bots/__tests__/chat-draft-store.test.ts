import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { createStore, set } from "idb-keyval";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { SETTINGS } from "@/lib/bots-in-tasks/__tests__/first-send-test-support";
import {
  epicCanvasWindowKey,
  persistKey,
  PERSIST_STORES,
} from "@/lib/persist/keys";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { ClosedHeaderTab } from "@/lib/tab-recovery/history";
import type { DesktopWindowsBridge } from "@/lib/windows/types";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";

// The database's name, not the module: each case loads its own module graph.
const CANVAS_BROWSER_DB_NAME = persistKey("epic-canvas");
const USER = "user-1";
const TARGET = {
  userId: USER,
  epicId: "task-1",
  hostId: "host-1",
  thread: null,
  fork: null,
  anchorTitle: null,
  anchorText: null,
  startMessage: null,
} as const;

async function loadStore(): Promise<
  typeof import("@/stores/task-bots/chat-draft-store")
> {
  vi.resetModules();
  return import("@/stores/task-bots/chat-draft-store");
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  // The staged folder picks persist here and would rehydrate the next case.
  window.localStorage.clear();
});

type Store = typeof import("@/stores/task-bots/chat-draft-store");
type Draft = import("@/stores/task-bots/chat-draft-store").ChatDraft;

function frozenSubmission(draft: Draft): NonNullable<Draft["submission"]> {
  return {
    revision: 0,
    files: [],
    request: {
      epicId: draft.epicId,
      hostId: draft.hostId,
      chatId: draft.chatId,
      title: "",
      parentId: null,
    },
  };
}

describe("a chat draft", () => {
  it("starts empty, with its own chat and message ids, and nothing sent", async () => {
    const { createChatDraft, readChatDraft } = await loadStore();

    const draft = await createChatDraft(TARGET, null);

    expect(draft).toMatchObject({
      ...TARGET,
      content: { type: "doc", content: [{ type: "paragraph" }] },
      revision: 0,
      submission: null,
      destination: null,
      issue: null,
      overrides: {},
      files: [],
      browserAnnotations: [],
    });
    expect(draft.id).toMatch(/^chat-draft:/);
    expect(
      new Set([draft.chatId, draft.messageId, draft.clientActionId]).size,
    ).toBe(3);
    expect(Object.values(draft.overrideMask).every((on) => !on)).toBe(true);
    expect(await readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("gives each draft ids of its own", async () => {
    const { createChatDraft } = await loadStore();

    const [a, b] = [
      await createChatDraft(TARGET, null),
      await createChatDraft(TARGET, null),
    ];

    expect(
      new Set([a.id, b.id, a.chatId, b.chatId, a.messageId, b.messageId]).size,
    ).toBe(6);
  });

  it("holds a begun paragraph with no empty one after it", async () => {
    const { createChatDraft } = await loadStore();
    const begun: JsonContent = {
      type: "paragraph",
      content: [{ type: "text", text: "Add a webhook: " }],
    };

    const draft = await createChatDraft(TARGET, begun);

    expect(draft.content.content).toEqual([begun]);
  });

  it("keeps its target, thread, fork and ids through a restart", async () => {
    const first = await loadStore();
    const thread = { botChatId: "bot-1", anchorMessageId: "m-1", anchorAt: 5 };
    const created = await first.createChatDraft({ ...TARGET, thread }, null);
    await first.editChatDraft(created, {
      overrides: { model: "claude-sonnet" },
      overrideMask: { ...created.overrideMask, model: true },
    });

    const second = await loadStore();
    const restored = await second.readChatDraft(USER, created.id);

    expect(restored).toMatchObject({
      id: created.id,
      chatId: created.chatId,
      messageId: created.messageId,
      clientActionId: created.clientActionId,
      thread,
      overrides: { model: "claude-sonnet" },
      revision: 1,
    });
    expect(restored?.overrideMask.model).toBe(true);
  });

  it("is kept apart per account: another user's id reads nothing", async () => {
    const { createChatDraft, readChatDraft } = await loadStore();
    const draft = await createChatDraft(TARGET, null);

    expect(await readChatDraft("user-2", draft.id)).toBeUndefined();
  });

  it("raises its revision on each edit and keeps what the patch leaves", async () => {
    const { createChatDraft, editChatDraft, readChatDraft } = await loadStore();
    const draft = await createChatDraft(TARGET, null);
    const content: JsonContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
    };

    await editChatDraft(draft, { content });
    await editChatDraft(draft, { selection: null });

    const read = await readChatDraft(USER, draft.id);
    expect(read?.revision).toBe(2);
    expect(read?.content).toEqual(content);
    expect(read?.chatId).toBe(draft.chatId);
  });

  it("publishes what it stores, for the tab that shows it", async () => {
    const { createChatDraft, editChatDraft, useChatDrafts } = await loadStore();
    const draft = await createChatDraft(TARGET, null);
    expect(useChatDrafts.getState().get(draft.id)).toEqual(draft);

    await editChatDraft(draft, { content: { type: "doc", content: [] } });

    expect(useChatDrafts.getState().get(draft.id)?.revision).toBe(1);
  });

  it("marks a post-destination edit unsent when destination is already recorded with no issue", async () => {
    const {
      createChatDraft,
      changeChatDraft,
      editChatDraft,
      keepClosedDraft,
      readChatDraft,
    } = await loadStore();
    const draft = await createChatDraft(TARGET, null);
    const confirmed = await changeChatDraft(draft, (current) => ({
      ...current,
      destination: current.chatId,
      issue: null,
    }));
    if (confirmed === undefined) throw new Error("expected draft");
    const lateContent: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "late edit" }] },
      ],
    };

    await editChatDraft(confirmed, { content: lateContent });

    const stored = await readChatDraft(USER, draft.id);
    if (stored === undefined) throw new Error("expected stored draft");
    expect(stored.revision).toBe(confirmed.revision + 1);
    expect(stored.content).toEqual(lateContent);
    expect(stored.issue).toEqual({
      code: "unsent",
      message: "Message sent. Your later edit is unsent.",
      retryable: false,
    });
    expect(keepClosedDraft(stored)).toBe(true);
  });

  it("applies two edits made together one after the other, never losing one", async () => {
    const { createChatDraft, changeChatDraft, readChatDraft } =
      await loadStore();
    const draft = await createChatDraft(TARGET, null);

    await Promise.all([
      changeChatDraft(draft, (current) => ({
        ...current,
        revision: current.revision + 1,
      })),
      changeChatDraft(draft, (current) => ({
        ...current,
        revision: current.revision + 1,
      })),
    ]);

    expect((await readChatDraft(USER, draft.id))?.revision).toBe(2);
  });

  it("changes nothing for a draft that is gone", async () => {
    const { changeChatDraft, readChatDraft } = await loadStore();
    const change = vi.fn(() => null);

    expect(
      await changeChatDraft({ userId: USER, id: "chat-draft:none" }, change),
    ).toBeUndefined();
    expect(change).not.toHaveBeenCalled();
    expect(await readChatDraft(USER, "chat-draft:none")).toBeUndefined();
  });
});

describe("closing a chat draft", () => {
  it("deletes one nothing was sent for, from storage and from the published map", async () => {
    const { createChatDraft, closeChatDraft, readChatDraft, useChatDrafts } =
      await loadStore();
    const draft = await createChatDraft(TARGET, null);

    await closeChatDraft(USER, draft.id);

    expect(useChatDrafts.getState().has(draft.id)).toBe(false);
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("keeps one whose send was frozen, so a retry still has its request", async () => {
    const { createChatDraft, changeChatDraft, closeChatDraft, readChatDraft } =
      await loadStore();
    const draft = await createChatDraft(TARGET, null);
    const submission = frozenSubmission(draft);
    await changeChatDraft(draft, (current) => ({
      ...current,
      submission,
    }));

    await closeChatDraft(USER, draft.id);

    expect((await readChatDraft(USER, draft.id))?.submission).toEqual(
      submission,
    );
  });
});

const BLOB = new File([new Uint8Array([1, 2, 3])], "notes.txt", {
  type: "text/plain",
});

/** A draft holding a local file, in the state `change` puts it in. */
async function inState(
  store: Store,
  userId: string,
  state: "unsent" | "unconfirmed" | "refused" | "refused-retryable" | "done",
): Promise<Draft> {
  const draft = await store.createChatDraft({ ...TARGET, userId }, null);
  if (state === "unsent") return draft;
  await store.changeChatDraft(draft, (current) => ({
    ...current,
    files: [
      { hash: "h", fileName: "notes.txt", mediaType: "text/plain", file: BLOB },
    ],
    submission: frozenSubmission(current),
    destination: state === "done" ? current.chatId : null,
    issue:
      state === "done"
        ? null
        : {
            message: "x",
            retryable: state !== "refused",
            ...(state === "unconfirmed"
              ? {}
              : { code: "local-store-unavailable" }),
          },
  }));
  return draft;
}

/**
 * The store and the two workspace stores it clears, from one module graph, so a
 * case reads the same instances that closing a draft writes.
 */
async function loadStoreWithWorkspace() {
  const store = await loadStore();
  const staging =
    await import("@/stores/worktree/worktree-intent-staging-store");
  const snapshots =
    await import("@/stores/worktree/seeded-workspace-snapshot-store");
  const keyOf = (draft: Draft, hostId: string): WorktreeStagingKey => ({
    surface: "owner",
    hostId,
    epicId: draft.epicId,
    ownerKind: "chat",
    ownerId: draft.id,
  });
  const stageIntent = (key: WorktreeStagingKey): void => {
    staging.useWorktreeIntentStagingStore.getState().setIntent(key, {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/app",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });
  };
  const stageSnapshot = (key: WorktreeStagingKey): void => {
    snapshots.useSeededWorkspaceSnapshotStore.getState().setSnapshot(key, {
      folders: ["/repo/app"],
      folderInfoByPath: {},
      primaryPath: "/repo/app",
    });
  };
  return { store, staging, snapshots, keyOf, stageIntent, stageSnapshot };
}

describe("closing a bot draft that has folders picked", () => {
  it("forgets them with the draft, on every computer it was pointed at", async () => {
    const { store, staging, snapshots, keyOf, stageIntent, stageSnapshot } =
      await loadStoreWithWorkspace();
    const draft = await store.createChatDraft(TARGET, null);
    const current = keyOf(draft, TARGET.hostId);
    const switchedAwayFrom = keyOf(draft, "host-2");
    stageIntent(current);
    stageSnapshot(current);
    // Leaving a computer drops its snapshot but keeps the pick staged there.
    stageIntent(switchedAwayFrom);

    await store.closeChatDraft(USER, draft.id);

    expect(staging.readStagedWorktreeIntent(current)).toBeNull();
    expect(staging.readStagedWorktreeIntent(switchedAwayFrom)).toBeNull();
    expect(snapshots.readSeededWorkspaceSnapshot(current)).toBeNull();
  });

  it("keeps them for a draft it keeps for a retry", async () => {
    const { store, staging, snapshots, keyOf, stageIntent, stageSnapshot } =
      await loadStoreWithWorkspace();
    const draft = await inState(store, USER, "unconfirmed");
    const current = keyOf(draft, TARGET.hostId);
    stageIntent(current);
    stageSnapshot(current);

    await store.closeChatDraft(USER, draft.id);

    expect(staging.readStagedWorktreeIntent(current)).not.toBeNull();
    expect(snapshots.readSeededWorkspaceSnapshot(current)).not.toBeNull();
  });
});

describe("who chose a bot draft's computer", () => {
  it("lets the rule and a hold move it, and a person's pick end both", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(
      { ...TARGET, hostChosenBy: "rule" },
      null,
    );

    await store.setChatDraftHost(draft, "host-2", "rule");
    await store.setChatDraftHost(draft, "host-3", "hold");
    const held = await store.readChatDraft(USER, draft.id);
    await store.setChatDraftHost(draft, "host-4", "rule");
    const letGo = await store.readChatDraft(USER, draft.id);

    expect(held).toMatchObject({ hostId: "host-3", hostChosenBy: "hold" });
    expect(letGo).toMatchObject({ hostId: "host-4", hostChosenBy: "rule" });
  });

  it("never lets an automatic host replace a person's", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(
      { ...TARGET, hostChosenBy: "rule" },
      null,
    );
    await store.setChatDraftHost(draft, "host-2", "person");

    await store.setChatDraftHost(draft, "host-3", "rule");
    await store.setChatDraftHost(draft, "host-4", "hold");

    expect(await store.readChatDraft(USER, draft.id)).toMatchObject({
      hostId: "host-2",
      hostChosenBy: "person",
    });
  });

  it("never moves a draft saved by an earlier app, which has no chooser, except by a person", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(TARGET, null);
    expect(draft.hostChosenBy).toBeUndefined();

    await store.setChatDraftHost(draft, "host-2", "rule");
    await store.setChatDraftHost(draft, "host-3", "hold");
    const unmoved = await store.readChatDraft(USER, draft.id);
    await store.setChatDraftHost(draft, "host-4", "person");

    expect(unmoved).toMatchObject({ hostId: TARGET.hostId });
    expect(unmoved?.hostChosenBy).toBeUndefined();
    expect(await store.readChatDraft(USER, draft.id)).toMatchObject({
      hostId: "host-4",
      hostChosenBy: "person",
    });
  });

  it("holds the host it already has without dropping what was chosen on it", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(
      { ...TARGET, hostChosenBy: "rule" },
      null,
    );
    await store.setChatDraftWorkspace(draft, TARGET.hostId, PICKED);

    await store.setChatDraftHost(draft, TARGET.hostId, "hold");

    expect(await store.readChatDraft(USER, draft.id)).toMatchObject({
      hostId: TARGET.hostId,
      hostChosenBy: "hold",
      workspace: PICKED,
    });
  });
});

describe("a bot draft's computer and settings", () => {
  it("can be picked again until its send is frozen, and not after", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(TARGET, null);
    await store.setChatDraftHost(draft, "host-2", "person");
    await store.recordDraftPick(draft, {}, SETTINGS, false);
    const picked = await store.readChatDraft(USER, draft.id);
    expect(picked).toMatchObject({ hostId: "host-2", settings: SETTINGS });
    await store.changeChatDraft(draft, (current) => ({
      ...current,
      submission: frozenSubmission(current),
    }));

    await store.setChatDraftHost(draft, "host-3", "person");
    await store.recordDraftPick(
      draft,
      {},
      { ...SETTINGS, model: "claude-opus" },
      false,
    );

    expect(await store.readChatDraft(USER, draft.id)).toMatchObject({
      hostId: "host-2",
      settings: SETTINGS,
      revision: 2,
    });
  });
});

const PICKED: LandingDraftWorkspaceSnapshot = {
  folders: ["/repo/app"],
  folderInfoByPath: {
    "/repo/app": {
      path: "/repo/app",
      name: "app",
      repoIdentifier: null,
      hostId: TARGET.hostId,
    },
  },
  primaryPath: "/repo/app",
};

describe("a draft's task folders", () => {
  it("are stored with the draft, an emptied pick included, and read back after a restart", async () => {
    const first = await loadStore();
    const draft = await first.createChatDraft(TARGET, null);
    await first.setChatDraftWorkspace(draft, TARGET.hostId, PICKED);

    const second = await loadStore();
    expect((await second.readChatDraft(USER, draft.id))?.workspace).toEqual(
      PICKED,
    );

    // An emptied pick is a choice of its own: `null` would seed folders again.
    const emptied = { folders: [], folderInfoByPath: {}, primaryPath: null };
    await second.setChatDraftWorkspace(draft, TARGET.hostId, emptied);

    const third = await loadStore();
    const stored = await third.readChatDraft(USER, draft.id);
    expect(stored?.workspace).toEqual(emptied);
    expect(stored?.revision).toBe(2);
  });

  it.each<{
    readonly draftIs: string;
    readonly arrange: (current: Draft) => Draft;
    readonly editedOn: string;
  }>([
    {
      draftIs: "on another computer than the edit",
      arrange: (current) => current,
      editedOn: "host-2",
    },
    {
      draftIs: "a fork",
      arrange: (current) => ({
        ...current,
        thread: { botChatId: "bot-1", anchorMessageId: null, anchorAt: null },
        fork: {
          forkSource: {
            boundary: "assistantMessage" as const,
            sourceChatId: "bot-1",
            assistantMessageId: "a-1",
            interviewBlockId: null,
            carriedInterviews: "settled" as const,
            sourceOwnerUserId: null,
          },
          worktreeIntent: null,
        },
      }),
      editedOn: TARGET.hostId,
    },
    {
      draftIs: "frozen for sending",
      arrange: (current) => ({
        ...current,
        submission: frozenSubmission(current),
      }),
      editedOn: TARGET.hostId,
    },
    {
      draftIs: "already delivered",
      arrange: (current) => ({ ...current, destination: current.chatId }),
      editedOn: TARGET.hostId,
    },
  ])(
    "are not written to a draft that is $draftIs",
    async ({ arrange, editedOn }) => {
      const store = await loadStore();
      const draft = await store.createChatDraft(TARGET, null);
      const arranged = await store.changeChatDraft(draft, arrange);

      await store.setChatDraftWorkspace(draft, editedOn, PICKED);

      expect(await store.readChatDraft(USER, draft.id)).toEqual(arranged);
    },
  );

  it("are dropped when the draft moves to another computer", async () => {
    const store = await loadStore();
    const draft = await store.createChatDraft(TARGET, null);
    const picked = await store.setChatDraftWorkspace(
      draft,
      TARGET.hostId,
      PICKED,
    );
    expect(picked?.workspace).toEqual(PICKED);

    await store.setChatDraftHost(draft, "host-2", "person");

    expect(await store.readChatDraft(USER, draft.id)).toMatchObject({
      hostId: "host-2",
      workspace: null,
    });
  });
});

describe("closing a chat draft the host refused for good", () => {
  it("deletes it with its local files, from storage and from the published map", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "refused");

    await store.closeChatDraft(USER, draft.id);

    expect(store.useChatDrafts.getState().has(draft.id)).toBe(false);
    expect(await store.readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("keeps one that was refused for a reason a retry may clear", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "refused-retryable");

    await store.closeChatDraft(USER, draft.id);

    expect((await store.readChatDraft(USER, draft.id))?.files).toHaveLength(1);
  });
});

/** Makes this a desktop window whose main answers `snapshot` for who holds which task. */
async function connectWindow(
  snapshot: DesktopWindowsBridge["ownership"]["snapshot"],
): Promise<typeof import("@/lib/windows/desktop-epic-ownership")> {
  const ownership = await import("@/lib/windows/desktop-epic-ownership");
  const { createDesktopWindowsBridgeForTests } =
    await import("@/lib/windows/test-support/desktop-windows-bridge");
  const bridge = createDesktopWindowsBridgeForTests(
    { claims: [], releases: [], focusRequests: [], perWindowUpdates: [] },
    { ok: true },
  );
  ownership.setDesktopEpicOwnershipBridge({
    ...bridge,
    ownership: { ...bridge.ownership, snapshot },
  });
  return ownership;
}

/** A closed task tab that holds `draft`. */
function taskTabWith(draft: Draft): ClosedHeaderTab {
  return {
    kind: "epic",
    tab: { tabId: `tab-of-${draft.id}`, epicId: draft.epicId, name: "A task" },
    canvas: {
      root: {
        kind: "pane",
        id: "pane-1",
        tabInstanceIds: ["tile-1"],
        activeTabId: "tile-1",
        previewTabId: null,
        activationHistory: ["tile-1"],
      },
      activePaneId: "pane-1",
      tilesByInstanceId: {
        "tile-1": {
          type: "chat-draft",
          id: draft.id,
          instanceId: "tile-1",
          name: "New chat",
          hostId: draft.hostId,
        },
      },
      sizesByGroupId: {},
    },
    index: 0,
  };
}

/** Closes a task tab holding `draft` in window `windowId`, as its history saves it. */
async function closeTaskTabIn(windowId: string, draft: Draft): Promise<void> {
  const history = await import("@/lib/tab-recovery/history");
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
  try {
    await history.configureTabRecoveryHistory(draft.userId);
    history.recordClosedHeaderTab(taskTabWith(draft));
    await history.flushTabRecoveryHistory();
  } finally {
    Reflect.deleteProperty(globalThis, "runnerHost");
  }
}

/** Lets nothing be read from or saved to the lists of closed tabs until the returned call. */
async function holdClosedTabLists(): Promise<() => void> {
  const lists = createStore(persistKey("tab-recovery"), "history");
  const taken = Promise.withResolvers<void>();
  let held = true;
  void lists("readwrite", (list) => {
    const hold = (): void => {
      taken.resolve();
      if (held) list.count().onsuccess = hold;
    };
    list.count().onsuccess = hold;
    return Promise.resolve();
  });
  await taken.promise;
  return () => {
    held = false;
  };
}

/** Runs `run` once a sweep has asked for the lists of closed tabs. */
function asClosedTabsAreRead(run: () => void): void {
  const spy = vi
    .spyOn(IDBObjectStore.prototype, "getAll")
    .mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      spy.mockRestore();
      const read = this.getAll(...args);
      if (this.transaction.db.name === persistKey("tab-recovery")) run();
      // Another part of the app read its own database first.
      else asClosedTabsAreRead(run);
      return read;
    });
}

describe("sweeping the drafts of closed tabs", () => {
  it("deletes closed drafts that were never sent, were refused for good, or were confirmed clean", async () => {
    const store = await loadStore();
    const drafts = [
      await inState(store, USER, "unsent"),
      await inState(store, USER, "refused"),
      await inState(store, USER, "done"),
    ];

    await store.sweepClosedChatDrafts(USER, new Set());

    for (const draft of drafts)
      expect(await store.readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it.each([
    ["keeps", "task-1", true],
    ["deletes", "another-task", false],
  ])(
    "on the website %s a closed draft when another browser tab has %s open",
    async (_verb, epicId, kept) => {
      const store = await loadStore();
      const { setWebApp } = await import("@/lib/mobile-app");
      setWebApp(true);
      const draft = await inState(store, USER, "unsent");
      const rows = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
      await set(
        epicCanvasWindowKey(USER, "other-tab"),
        JSON.stringify({
          state: {
            tabsById: { t: { tabId: "t", epicId, name: "A task" } },
            openTabOrder: ["t"],
          },
        }),
        rows,
      );
      await set(["windows", USER], new Map([["other-tab", Date.now()]]), rows);

      await store.sweepClosedChatDrafts(USER, new Set());

      expect((await store.readChatDraft(USER, draft.id)) !== undefined).toBe(
        kept,
      );
      setWebApp(false);
    },
  );

  it("on the website releases unsent text no tab shows, whoever had it, and removes only empty boxes", async () => {
    const store = await loadStore();
    const { setWebApp } = await import("@/lib/mobile-app");
    setWebApp(true);
    const typed = async () => {
      const draft = await store.createChatDraft(TARGET, null);
      await store.editChatDraft(draft, {
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "words" }] },
          ],
        },
      });
      return draft;
    };
    const [mine, gone, theirs, shownThere] = [
      await typed(),
      await typed(),
      await typed(),
      await typed(),
    ];
    const attached = await inState(store, USER, "refused");
    const empty = await inState(store, USER, "unsent");
    for (const [draft, windowId] of [
      [gone, "window-with-no-rows"],
      [theirs, "other-tab"],
    ] as const)
      await store.changeChatDraft(draft, (current) => ({
        ...current,
        windowId,
      }));
    const rows = createStore(CANVAS_BROWSER_DB_NAME, "canvases");
    await set(
      epicCanvasWindowKey(USER, "other-tab"),
      JSON.stringify({
        state: {
          tabsById: { t: { tabId: "t", epicId: "task-2", name: "A task" } },
          openTabOrder: ["t"],
          canvasByTabId: {
            t: {
              root: {
                kind: "pane",
                id: "p",
                tabInstanceIds: ["i"],
                activeTabId: "i",
                previewTabId: null,
                activationHistory: ["i"],
              },
              activePaneId: "p",
              tilesByInstanceId: {
                i: {
                  type: "chat-draft",
                  id: shownThere.id,
                  instanceId: "i",
                  hostId: "host-1",
                  name: "New bot",
                },
              },
              sizesByGroupId: {},
            },
          },
        },
      }),
      rows,
    );
    await set(["windows", USER], new Map([["other-tab", Date.now()]]), rows);

    void store.sweepClosedChatDrafts(USER, new Set());

    expect(
      new Set(
        (await store.readReleasedChatDrafts(USER, TARGET.epicId)).map(
          ({ id }) => id,
        ),
      ),
    ).toEqual(new Set([mine.id, gone.id, attached.id]));
    expect(await store.readChatDraft(USER, theirs.id)).toBeDefined();
    expect(await store.readChatDraft(USER, shownThere.id)).toBeDefined();
    expect(await store.readChatDraft(USER, empty.id)).toBeUndefined();
    setWebApp(false);
  });

  it("keeps drafts whose tab is open", async () => {
    const store = await loadStore();
    const open = await inState(store, USER, "unsent");
    const openRefused = await inState(store, USER, "refused");
    const closed = await inState(store, USER, "unsent");

    await store.sweepClosedChatDrafts(USER, new Set([open.id, openRefused.id]));

    expect(await store.readChatDraft(USER, open.id)).toBeDefined();
    expect(await store.readChatDraft(USER, openRefused.id)).toBeDefined();
    expect(await store.readChatDraft(USER, closed.id)).toBeUndefined();
  });

  it("keeps closed drafts whose send is unconfirmed or may be retried, files included", async () => {
    const store = await loadStore();
    const unconfirmed = await inState(store, USER, "unconfirmed");
    const retryable = await inState(store, USER, "refused-retryable");

    await store.sweepClosedChatDrafts(USER, new Set());

    for (const draft of [unconfirmed, retryable])
      expect((await store.readChatDraft(USER, draft.id))?.files).toHaveLength(
        1,
      );
  });

  it("touches only the drafts of the account that owns the window", async () => {
    const store = await loadStore();
    const mine = await inState(store, USER, "unsent");
    const theirs = await inState(store, "user-2", "unsent");

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, mine.id)).toBeUndefined();
    expect(await store.readChatDraft("user-2", theirs.id)).toBeDefined();
  });

  it("keeps every draft it has not judged once the layout read is no longer the account's", async () => {
    const store = await loadStore();
    const drafts = [
      await inState(store, USER, "unsent"),
      await inState(store, USER, "unsent"),
    ];
    const remove = vi.spyOn(IDBCursor.prototype, "delete");
    try {
      await store.sweepClosedChatDrafts(USER, () =>
        remove.mock.calls.length === 0 ? new Set() : null,
      );
    } finally {
      remove.mockRestore();
    }

    const kept = await Promise.all(
      drafts.map((draft) => store.readChatDraft(USER, draft.id)),
    );
    expect(kept.filter((draft) => draft !== undefined)).toHaveLength(1);
  });

  it("keeps a draft while any window can reopen the closed tab it is in, and deletes it after", async () => {
    const store = await loadStore();
    const reopenable = await inState(store, USER, "unsent");
    const closed = await inState(store, USER, "unsent");
    await closeTaskTabIn("window-2", reopenable);

    await store.sweepClosedChatDrafts(USER, new Set());
    expect(await store.readChatDraft(USER, reopenable.id)).toEqual(reopenable);
    expect(await store.readChatDraft(USER, closed.id)).toBeUndefined();

    const history = await import("@/lib/tab-recovery/history");
    for (const { id } of history.useTabRecoveryHistory.getState().entries)
      history.removeRecoveryEntry(id);
    await history.flushTabRecoveryHistory();
    await store.sweepClosedChatDrafts(USER, new Set());
    expect(await store.readChatDraft(USER, reopenable.id)).toBeUndefined();
  });

  it("keeps a draft whose tab was closed before the saved list of closed tabs has loaded", async () => {
    const store = await loadStore();
    const history = await import("@/lib/tab-recovery/history");
    const draft = await inState(store, USER, "unsent");
    const release = await holdClosedTabLists();
    const loaded = history.configureTabRecoveryHistory(USER);
    history.recordClosedHeaderTab(taskTabWith(draft));
    asClosedTabsAreRead(release);

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
    await loaded;
  });

  it("keeps a draft whose closed tab waits to be saved behind another one", async () => {
    const store = await loadStore();
    const history = await import("@/lib/tab-recovery/history");
    const before = await inState(store, USER, "unsent");
    const draft = await inState(store, USER, "unsent");
    await history.configureTabRecoveryHistory(USER);
    await history.flushTabRecoveryHistory();
    const release = await holdClosedTabLists();
    history.recordClosedHeaderTab(taskTabWith(before));
    history.recordClosedHeaderTab(taskTabWith(draft));
    asClosedTabsAreRead(release);

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
    await history.flushTabRecoveryHistory();
  });

  it("deletes nothing when the account signs out while the closed tabs are read", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "unsent");
    let openIds: ReadonlySet<string> | null = new Set();
    asClosedTabsAreRead(() => {
      openIds = null;
    });

    await store.sweepClosedChatDrafts(USER, () => openIds);

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("keeps a draft whose tab is reopened while the closed tabs are read", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "unsent");
    const openIds = new Set<string>();
    asClosedTabsAreRead(() => openIds.add(draft.id));

    await store.sweepClosedChatDrafts(USER, () => new Set(openIds));

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("keeps a draft whose tab is reopened and then moved to another window", async () => {
    const store = await loadStore();
    const openIds = new Set<string>();
    await connectWindow(() => {
      openIds.add(draft.id);
      return Promise.resolve([]);
    });
    const draft = await inState(store, USER, "unsent");
    asClosedTabsAreRead(() => openIds.clear());

    await store.sweepClosedChatDrafts(USER, () => new Set(openIds));

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("neither deletes nor hands over a draft another window takes over meanwhile", async () => {
    const store = await loadStore();
    await connectWindow(async () => {
      await sibling.sweepClosedChatDrafts(USER, new Set([unsent.id, sent.id]));
      return [];
    });
    const unsent = await inState(store, USER, "unsent");
    const sent = await inState(store, USER, "done");
    await store.saveChatDraftLater(sent, () => ({ type: "doc", content: [] }));
    const sibling = await loadStore();

    const owed = await store.sweepClosedChatDrafts(USER, new Set());

    expect(owed).toEqual([]);
    for (const { id } of [unsent, sent])
      expect(await store.readChatDraft(USER, id)).toBeDefined();
  });

  it("keeps a draft open in another window although main did not answer that window", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "unsent");
    const sibling = await loadStore();
    await connectWindow(() => Promise.resolve(null));

    await sibling.sweepClosedChatDrafts(USER, new Set([draft.id]));
    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, draft.id)).toBeDefined();
  });

  it("deletes nothing when the closed tabs cannot be read", async () => {
    const store = await loadStore();
    const draft = await inState(store, USER, "unsent");
    const unreadable = vi
      .spyOn(IDBObjectStore.prototype, "getAll")
      .mockImplementation(() => {
        throw new Error("unreadable");
      });
    try {
      await expect(
        store.sweepClosedChatDrafts(USER, new Set()),
      ).rejects.toThrow("unreadable");
    } finally {
      unreadable.mockRestore();
    }

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("deletes nothing when main does not answer for the window's account", async () => {
    const store = await loadStore();
    await connectWindow(() => Promise.resolve(null));
    const draft = await inState(store, USER, "unsent");

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("deletes nothing when the window's account changes before main answers", async () => {
    const store = await loadStore();
    let admission = 1;
    const ownership = await connectWindow(() => {
      admission = 2;
      return Promise.resolve([]);
    });
    ownership.setOwnershipAdmission(() => admission);
    const draft = await inState(store, USER, "unsent");

    await store.sweepClosedChatDrafts(USER, new Set());

    expect(await store.readChatDraft(USER, draft.id)).toEqual(draft);
  });

  it("keeps drafts opened or marked open while the ownership snapshot is in flight, and deletes pre-existing closed ones", async () => {
    const store = await loadStore();
    const snapshotStarted = Promise.withResolvers<void>();
    const snapshotAnswer = Promise.withResolvers<
      Array<{
        readonly tabId: string;
        readonly epicId: string;
        readonly windowId: string;
      }>
    >();
    const ownership = await connectWindow(() => {
      snapshotStarted.resolve();
      return snapshotAnswer.promise;
    });
    try {
      const closed = await inState(store, USER, "unsent");
      const markedOpenDuringSweep = await inState(store, USER, "unsent");
      const liveOpenIds = new Set<string>();

      const sweeping = store.sweepClosedChatDrafts(USER, () => liveOpenIds);
      await snapshotStarted.promise;

      const createdDuringSweep = await store.createChatDraft(TARGET, null);
      liveOpenIds.add(markedOpenDuringSweep.id);

      snapshotAnswer.resolve([]);
      await sweeping;

      expect(store.useChatDrafts.getState().has(closed.id)).toBe(false);
      expect(store.useChatDrafts.getState().has(createdDuringSweep.id)).toBe(
        true,
      );
      expect(store.useChatDrafts.getState().has(markedOpenDuringSweep.id)).toBe(
        true,
      );
      expect(await store.readChatDraft(USER, closed.id)).toBeUndefined();
      expect(await store.readChatDraft(USER, createdDuringSweep.id)).toEqual(
        createdDuringSweep,
      );
      expect(await store.readChatDraft(USER, markedOpenDuringSweep.id)).toEqual(
        markedOpenDuringSweep,
      );
    } finally {
      ownership.setDesktopEpicOwnershipBridge(null);
    }
  });
});

describe("a box two website tabs show", () => {
  /** A browser tab of its own, over the one database. */
  async function loadTab(web: boolean): Promise<Store> {
    vi.resetModules();
    const { setWebApp } = await import("@/lib/mobile-app");
    setWebApp(web);
    return import("@/stores/task-bots/chat-draft-store");
  }

  const destinationIn = (tab: Store, id: string) =>
    tab.useChatDrafts.getState().get(id)?.destination;

  it("is read again in the other tab once one of them sends it", async ({
    onTestFinished,
  }) => {
    const a = await loadTab(true);
    const b = await loadTab(true);
    const draft = await a.createChatDraft(TARGET, null);
    await b.readChatDraft(USER, draft.id);
    // Another account's draft, which this tab has nothing to do with.
    await set(
      ["user-2", draft.id],
      { ...draft, userId: "user-2" },
      createStore("traycer-chat-drafts", "drafts"),
    );
    const shown = new Set<string | undefined>();
    const sent = Promise.withResolvers<void>();
    onTestFinished(
      b.useChatDrafts.subscribe((drafts) => {
        const row = drafts.get(draft.id);
        shown.add(row?.userId);
        if (row?.destination === draft.chatId) sent.resolve();
      }),
    );
    const channel = PERSIST_STORES.find(
      (entry) => entry.leaf === "chat-draft-sent:v1",
    );
    if (channel?.kind !== "channel") throw new Error("Missing draft channel");
    const other = new BroadcastChannel(persistKey(channel.leaf));
    onTestFinished(() => other.close());
    other.postMessage({ userId: "user-2", id: draft.id });

    await a.changeChatDraft(draft, (current) => ({
      ...current,
      destination: draft.chatId,
    }));

    await sent.promise;
    expect([...shown]).toEqual([USER]);
  });

  const text = (words: string): JsonContent => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
  });

  it("tells the other tab what one of them typed", async ({
    onTestFinished,
  }) => {
    const a = await loadTab(true);
    const b = await loadTab(true);
    const draft = await a.createChatDraft(TARGET, null);
    await b.readChatDraft(USER, draft.id);

    const received = Promise.withResolvers<void>();
    onTestFinished(
      b.useChatDrafts.subscribe((drafts) => {
        if (!jsonValuesEqual(drafts.get(draft.id)?.content, draft.content))
          received.resolve();
      }),
    );
    await a.editChatDraft(draft, { content: text("a long plan") });
    await received.promise;
    expect(b.useChatDrafts.getState().get(draft.id)?.content).toEqual(
      text("a long plan"),
    );
  });

  it.each([
    { web: true, theirs: "a long plan", own: 1 },
    { web: false, theirs: "xyz", own: 0 },
  ])(
    "goes on in one draft of its own beside text it had not seen, only on the website (website: $web)",
    async ({ web, theirs, own }) => {
      const a = await loadTab(web);
      const draft = await a.createChatDraft(TARGET, null);
      const b = await loadTab(web);
      await a.editChatDraft(draft, {
        content: text("a long plan"),
        seen: draft.content,
      });

      let held = await b.editChatDraft(draft, {
        content: text("x"),
        seen: draft.content,
      });
      for (const [seen, next] of [
        ["x", "xy"],
        ["xy", "xyz"],
      ]) {
        if (held === undefined) throw new Error("the draft is gone");
        held = await b.editChatDraft(held, {
          content: text(next),
          seen: text(seen),
        });
      }

      expect(held?.content).toEqual(text("xyz"));
      expect((await a.readChatDraft(USER, draft.id))?.content).toEqual(
        text(theirs),
      );
      // One the tab does not show yet, so the task opens it.
      const others = await a.readReleasedChatDrafts(USER, TARGET.epicId);
      expect(others).toHaveLength(own);
      for (const other of others) {
        expect(other).toEqual(held);
        expect(other.chatId).not.toBe(draft.chatId);
      }
    },
  );

  /** `draft`, holding "theirs", and the draft "mine" split off to in this tab. */
  async function splitOff(tab: Store) {
    const draft = await tab.createChatDraft(TARGET, null);
    await tab.editChatDraft(draft, { content: text("theirs") });
    const split = await tab.editChatDraft(draft, {
      content: text("mine"),
      seen: draft.content,
    });
    if (split === undefined) throw new Error("the draft is gone");
    return { draft, split };
  }

  it("answers with no draft of its own when the browser takes back its save", async () => {
    const tab = await loadTab(true);
    const draft = await tab.createChatDraft(TARGET, null);
    await tab.editChatDraft(draft, { content: text("theirs") });
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(function (this: IDBObjectStore, value, key) {
        put.mockRestore();
        const request = this.put(value, key);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      });

    await expect(
      tab.editChatDraft(draft, { content: text("mine"), seen: draft.content }),
    ).rejects.toThrow();

    expect([...tab.useChatDrafts.getState().keys()]).toEqual([draft.id]);
    expect(await tab.readReleasedChatDrafts(USER, TARGET.epicId)).toEqual([]);
  });

  /** This tab's saved layout, showing the draft `id`, as its canvas saves it. */
  async function layoutOf(id: string) {
    const rows = await import("@/stores/epics/canvas/canvas-browser-storage");
    const { browserTabId } = await import("@/lib/browser-tab-identity");
    const { epicCanvasWindowKey: rowKey } = await import("@/lib/persist/keys");
    const storage = rows.openWindowRows(USER, browserTabId());
    await rows.prepareWindowRows(USER, browserTabId());
    rows.startSavingWindowRows();
    const layout = JSON.stringify({
      state: {
        tabsById: { t: { tabId: "t", epicId: TARGET.epicId, name: "Task" } },
        openTabOrder: ["t"],
        canvasByTabId: {
          t: {
            root: {
              kind: "pane",
              id: "p",
              tabInstanceIds: ["i"],
              activeTabId: "i",
              previewTabId: null,
              activationHistory: ["i"],
            },
            activePaneId: "p",
            tilesByInstanceId: {
              i: {
                type: "chat-draft",
                id,
                instanceId: "i",
                hostId: "host-1",
                name: "New bot",
              },
            },
            sizesByGroupId: {},
          },
        },
      },
    });
    return () => storage.setItem(rowKey(USER, browserTabId()), layout);
  }

  it.each(["held", "failed"])(
    "keeps a draft it split off to for the task to open while the save of the tab's layout is %s",
    async (save) => {
      const tab = await loadTab(true);
      const { draft, split } = await splitOff(tab);
      const saveLayout = await layoutOf(split.id);
      const leave = (type: string) =>
        window.dispatchEvent(
          new PageTransitionEvent(type, { persisted: true }),
        );
      if (save === "held") leave("pagehide");
      else
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
          throw new DOMException("quota", "QuotaExceededError");
        });

      saveLayout();
      const adopting = tab.adoptReleasedChatDraft(split);
      if (save === "failed") await adopting;

      // The page ends here. The saved layout still names the first draft.
      const reloaded = await loadTab(true);
      await reloaded.sweepClosedChatDrafts(USER, new Set([draft.id]));
      expect(
        (await reloaded.readReleasedChatDrafts(USER, TARGET.epicId)).map(
          ({ content }) => content,
        ),
      ).toEqual([text("mine")]);

      if (save === "held") leave("pageshow");
      else {
        saveLayout();
        await tab.adoptReleasedChatDraft(split);
      }
      await adopting;
      expect(await tab.readReleasedChatDrafts(USER, TARGET.epicId)).toEqual([]);
    },
  );

  it("leaves a draft it split off to for the next sign-in when the person signs out before the saved layout is read", async () => {
    const tab = await loadTab(true);
    const { split } = await splitOff(tab);
    const saveLayout = await layoutOf(split.id);
    const rows = await import("@/stores/epics/canvas/canvas-browser-storage");
    const { cleanUpAfterSignOut } =
      await import("@/lib/auth/web-sign-out-cleanup");
    const { WebTokenStore } =
      await import("@traycer-clients/shared/auth/web-session/web-token-store");
    const { APP_DATA_PERSON_KEY } =
      await import("@traycer-clients/shared/auth/web-session/app-data-person");
    saveLayout();
    await rows.drainCanvasBrowserStorage();
    const show = (type: string) =>
      window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));

    // The layout can be neither read nor deleted while the page is away.
    show("pagehide");
    const adopting = tab.adoptReleasedChatDraft(split);
    localStorage.setItem(APP_DATA_PERSON_KEY, USER);
    const signingOut = cleanUpAfterSignOut(
      new WebTokenStore("https://authn.test"),
    );
    await tab.readChatDraft(USER, split.id);
    show("pageshow");
    await adopting;
    await signingOut;

    const signedIn = await loadTab(true);
    await signedIn.sweepClosedChatDrafts(USER, new Set());
    expect(
      (await signedIn.readReleasedChatDrafts(USER, TARGET.epicId)).map(
        ({ content }) => content,
      ),
    ).toContainEqual(text("mine"));
  });

  it("removes a cleared box from a passive tab", async ({ onTestFinished }) => {
    const a = await loadTab(true);
    const draft = await a.createChatDraft(TARGET, null);
    const b = await loadTab(true);
    await b.readChatDraft(USER, draft.id);
    expect(b.useChatDrafts.getState().has(draft.id)).toBe(true);
    const received = Promise.withResolvers<void>();
    onTestFinished(
      b.useChatDrafts.subscribe((drafts) => {
        if (!drafts.has(draft.id)) received.resolve();
      }),
    );

    await a.clearChatDrafts();
    await received.promise;

    expect(b.useChatDrafts.getState().has(draft.id)).toBe(false);
  });

  it("saves nothing after a clear of the browser's drafts", async () => {
    const a = await loadTab(true);
    const draft = await a.createChatDraft(TARGET, null);
    const b = await loadTab(true);
    await b.readChatDraft(USER, draft.id);
    await a.editChatDraft(draft, { content: text("one"), seen: draft.content });

    const cleared = a.clearChatDrafts();
    // Queued behind the clear, on a text this tab had not heard of.
    const late = b.editChatDraft(draft, {
      content: text("two"),
      seen: draft.content,
    });
    await cleared;

    expect(await late).toBeUndefined();
    expect(await a.readChatDraft(USER, draft.id)).toBeUndefined();
    expect(await a.readReleasedChatDrafts(USER, TARGET.epicId)).toEqual([]);
    expect(b.useChatDrafts.getState().has(draft.id)).toBe(false);
  });

  it("opens no channel off the website", async ({ onTestFinished }) => {
    const channel = vi.spyOn(globalThis, "BroadcastChannel");
    onTestFinished(() => {
      channel.mockRestore();
    });
    const tab = await loadTab(false);
    const draft = await tab.createChatDraft(TARGET, null);
    await tab.readChatDraft(USER, draft.id);

    await tab.changeChatDraft(draft, (current) => ({
      ...current,
      destination: draft.chatId,
    }));

    expect(destinationIn(tab, draft.id)).toBe(draft.chatId);
    expect(channel).not.toHaveBeenCalledWith(persistKey("chat-draft-sent:v1"));
  });
});

describe("a website sign-out", () => {
  it("deletes a sent box that owes nothing, and keeps one that does", async () => {
    const {
      createChatDraft,
      changeChatDraft,
      readChatDraft,
      releaseChatDrafts,
    } = await loadStore();
    const [done, owes] = [
      await createChatDraft(TARGET, null),
      await createChatDraft(TARGET, null),
    ];
    await changeChatDraft(done, (current) => ({
      ...current,
      destination: current.chatId,
    }));
    await changeChatDraft(owes, (current) => ({
      ...current,
      destination: current.chatId,
      later: { type: "doc", content: [{ type: "paragraph" }] },
    }));

    await releaseChatDrafts(USER);

    expect(await readChatDraft(USER, done.id)).toBeUndefined();
    expect(await readChatDraft(USER, owes.id)).toBeDefined();
  });
});
