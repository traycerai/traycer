import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { DraftState } from "@/stores/composer/composer-draft-store";
import type { ThreadFork } from "@/lib/bots-in-tasks/start-thread";
import {
  BOT_ID,
  OTHER_HOST_ID,
  OWNER_ID,
  TASK_ID,
  boot,
  chatRow,
  installStartThreadLifecycle,
  type App,
  type DraftTab,
} from "./start-thread-harness";

installStartThreadLifecycle();

const SECOND_BOT_ID = "bot-start-thread-second";
const SECOND_TASK_ID = "task-start-thread-second";
const SECOND_OWNER_ID = "viewer-start-thread-second";

const BOT_FORK: ThreadFork = {
  forkSource: {
    boundary: "assistantMessage",
    sourceChatId: BOT_ID,
    assistantMessageId: "assistant-1",
    interviewBlockId: "block-1",
    carriedInterviews: "settled",
    sourceOwnerUserId: null,
  },
  worktreeIntent: null,
  titlePrefix: null,
};

function paragraph(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const FILE_CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph" },
    {
      type: "fileAttachment",
      attrs: {
        id: "file-1",
        hash: "a".repeat(64),
        fileName: "notes.txt",
        mediaType: "text/plain",
        size: 5,
        uploadState: null,
      },
    },
  ],
};

const IMAGE_CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph" },
    {
      type: "imageAttachment",
      attrs: {
        id: "image-1",
        fileName: "shot.png",
        mimeType: "image/png",
        size: 5,
        hash: "b".repeat(64),
      },
    },
  ],
};

/** The modules of the app `boot` just built; each case reads the same graph the rig drives. */
interface World {
  readonly startThread: typeof import("@/lib/bots-in-tasks/start-thread");
  readonly composerStore: typeof import("@/stores/composer/composer-draft-store").useComposerDraftStore;
  readonly readRow: typeof import("@/stores/composer/composer-draft-store").readComposerDraftSnapshot;
  readonly chatDrafts: typeof import("@/stores/task-bots/chat-draft-store").useChatDrafts;
  readonly readChatDraft: typeof import("@/stores/task-bots/chat-draft-store").readChatDraft;
  readonly createChatDraft: typeof import("@/stores/task-bots/chat-draft-store").createChatDraft;
  readonly canvasStore: typeof import("@/stores/epics/canvas/store").useEpicCanvasStore;
  readonly closeTaskTile: typeof import("@/lib/bots-in-tasks/open-task-pane").closeTaskTile;
  readonly newEmptyEpicSession: typeof import("@/stores/epics/open-epic/test-support/empty-epic-session").newEmptyEpicSession;
}

async function loadWorld(): Promise<World> {
  const [startThread, composer, drafts, canvas, openPane, sessions] =
    await Promise.all([
      import("@/lib/bots-in-tasks/start-thread"),
      import("@/stores/composer/composer-draft-store"),
      import("@/stores/task-bots/chat-draft-store"),
      import("@/stores/epics/canvas/store"),
      import("@/lib/bots-in-tasks/open-task-pane"),
      import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    ]);
  return {
    startThread,
    composerStore: composer.useComposerDraftStore,
    readRow: composer.readComposerDraftSnapshot,
    chatDrafts: drafts.useChatDrafts,
    readChatDraft: drafts.readChatDraft,
    createChatDraft: drafts.createChatDraft,
    canvasStore: canvas.useEpicCanvasStore,
    closeTaskTile: openPane.closeTaskTile,
    newEmptyEpicSession: sessions.newEmptyEpicSession,
  };
}

/** Resolves with `read()` as soon as the canvas holds an answer for it. */
function untilCanvas<T>(world: World, read: () => T | null): Promise<T> {
  const now = read();
  if (now !== null) return Promise.resolve(now);
  return new Promise<T>((resolve) => {
    const unsubscribe = world.canvasStore.subscribe(() => {
      const found = read();
      if (found === null) return;
      unsubscribe();
      resolve(found);
    });
  });
}

function paneTabs(app: App, pane: DraftTab["pane"]): DraftTab[] {
  return app.draftTabs().filter((tab) => tab.pane === pane);
}

/**
 * Waits for a tile a press of the other kind opens. The sentinel's draft is
 * written after every draft an earlier press of this case wrote, so once its
 * tile shows, an earlier press has finished.
 */
async function settledBySentinel(
  world: World,
  app: App,
  sentinel: "bot" | "thread",
): Promise<void> {
  const pane = sentinel === "bot" ? "bots" : "other";
  const before = new Set(paneTabs(app, pane).map((tab) => tab.ref.instanceId));
  if (sentinel === "bot") app.createTaskBot();
  else app.startFreshThread();
  await untilCanvas(
    world,
    () =>
      paneTabs(app, pane).find((tab) => !before.has(tab.ref.instanceId)) ??
      null,
  );
}

function draftTilesOf(world: World, tabId: string) {
  return Object.values(
    world.canvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  ).filter((ref) => ref?.type === "chat-draft");
}

function rowAddress(draft: { epicId: string; chatId: string } | undefined) {
  if (draft === undefined) throw new Error("expected a stored draft");
  return { epicId: draft.epicId, chatId: draft.chatId };
}

function editComposerRow(
  world: World,
  address: { epicId: string; chatId: string },
  patch: Partial<DraftState>,
): void {
  const key = chatDraftKey(address);
  world.composerStore.setState((state) => {
    const row = state.drafts[key];
    if (row === undefined) throw new Error("expected the opening's row");
    return { drafts: { ...state.drafts, [key]: { ...row, ...patch } } };
  });
}

async function openOneThreadTile(app: App) {
  app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
  app.startFreshThread();
  const [tab] = await app.draftTabsOpen(1);
  const stored = await app.storedDraft(tab.ref.id);
  return { tab, address: rowAddress(stored) };
}

describe("a plus press reuses the tile nothing was written in", () => {
  it("shows the New bot tile again instead of opening a second one", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.createTaskBot();
    const [first] = await app.draftTabsOpen(1);
    const storedBefore = await app.storedDraft(first.ref.id);
    const rowBefore = world.readRow(rowAddress(storedBefore));

    app.createTaskBot();
    await settledBySentinel(world, app, "thread");

    expect(paneTabs(app, "bots").map((tab) => tab.ref)).toEqual([first.ref]);
    expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
    expect(world.readRow(rowAddress(storedBefore))).toEqual(rowBefore);
  });

  it("shows the New thread tile of that bot again instead of opening a second one", async () => {
    const app = await boot();
    const world = await loadWorld();
    const { tab: first, address } = await openOneThreadTile(app);
    const storedBefore = await app.storedDraft(first.ref.id);
    const rowBefore = world.readRow(address);

    app.startFreshThread();
    await settledBySentinel(world, app, "bot");

    expect(paneTabs(app, "other").map((tab) => tab.ref)).toEqual([first.ref]);
    expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
    expect(world.readRow(address)).toEqual(rowBefore);
  });

  it("opens a new tile again once the unused one was closed", async () => {
    const app = await boot();
    const world = await loadWorld();
    const { tab: first } = await openOneThreadTile(app);
    world.closeTaskTile(TASK_ID, app.tabId, first.ref.instanceId);
    expect(await app.storedDraft(first.ref.id)).toBeUndefined();

    app.startFreshThread();
    const [second] = await app.draftTabsOpen(1);

    expect(second.ref.id).not.toBe(first.ref.id);
  });
});

describe("a plus press leaves a tile with something in it alone", () => {
  const writtenIn: ReadonlyArray<
    readonly [
      string,
      (world: World, address: { epicId: string; chatId: string }) => void,
    ]
  > = [
    [
      "typed text in the composer row, while the tile's own record stays empty",
      (world, address) => {
        editComposerRow(world, address, { content: paragraph("typed") });
      },
    ],
    [
      "text typed through the composer",
      (world, address) => {
        world.composerStore
          .getState()
          .setSnapshot(address, paragraph("typed"), { from: 6, to: 6 });
      },
    ],
    [
      "a file attachment",
      (world, address) => {
        editComposerRow(world, address, { content: FILE_CONTENT });
      },
    ],
    [
      "an image",
      (world, address) => {
        editComposerRow(world, address, { content: IMAGE_CONTENT });
      },
    ],
    [
      "a published row",
      (world, address) => {
        editComposerRow(world, address, {
          draftId: "published-draft",
          hostRevision: 3,
          ownerHostId: "test-host",
          origin: "own",
          publication: {
            status: "current",
            lastPublishedAt: 1,
            publishedRevision: 3,
            halted: null,
          },
        });
      },
    ],
  ];

  it.each(writtenIn)(
    "with %s: opens another tile and keeps that one as it was",
    async (_what, write) => {
      const app = await boot();
      const world = await loadWorld();
      const { tab: first, address } = await openOneThreadTile(app);
      write(world, address);
      const storedBefore = await app.storedDraft(first.ref.id);
      const rowBefore = world.readRow(address);

      app.startFreshThread();
      const tabs = await app.draftTabsOpen(2);

      const second = tabs.find((tab) => tab.ref.id !== first.ref.id);
      expect(second).toBeDefined();
      expect(tabs.map((tab) => tab.ref)).toContainEqual(first.ref);
      expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
      expect(world.readRow(address)).toEqual(rowBefore);
    },
  );

  it("quoted from a message: opens another tile and keeps the quoted one", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startThreadWithDraft(null, {
      draft: buildQuoteBlockquote({ text: "Question?", fenceLanguage: null }),
      fork: null,
    });
    const [first] = await app.draftTabsOpen(1);
    const storedBefore = await app.storedDraft(first.ref.id);
    const rowBefore = world.readRow(rowAddress(storedBefore));

    app.startFreshThread();
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map((tab) => tab.ref)).toContainEqual(first.ref);
    expect(new Set(tabs.map((tab) => tab.ref.id)).size).toBe(2);
    expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
    expect(world.readRow(rowAddress(storedBefore))).toEqual(rowBefore);
  });

  it("forked from the bot: opens another tile and keeps the fork's", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startForkedThread(null, BOT_FORK);
    const [first] = await app.draftTabsOpen(1);
    const storedBefore = await app.storedDraft(first.ref.id);
    const rowBefore = world.readRow(rowAddress(storedBefore));

    app.startFreshThread();
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map((tab) => tab.ref)).toContainEqual(first.ref);
    expect(new Set(tabs.map((tab) => tab.ref.id)).size).toBe(2);
    expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
    expect(world.readRow(rowAddress(storedBefore))).toEqual(rowBefore);
  });

  it("anchored to a message: opens another tile and keeps the anchored one", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startThreadFrom("bot-message-1", "A sentence.");
    const [first] = await app.draftTabsOpen(1);
    const storedBefore = await app.storedDraft(first.ref.id);
    const rowBefore = world.readRow(rowAddress(storedBefore));

    app.startFreshThread();
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map((tab) => tab.ref)).toContainEqual(first.ref);
    expect(new Set(tabs.map((tab) => tab.ref.id)).size).toBe(2);
    expect(await app.storedDraft(first.ref.id)).toEqual(storedBefore);
    expect(world.readRow(rowAddress(storedBefore))).toEqual(rowBefore);
  });

  it("reuses the clean tile it opened beside a typed one, and never the typed one", async () => {
    const app = await boot();
    const world = await loadWorld();
    const { tab: typed, address } = await openOneThreadTile(app);
    world.composerStore
      .getState()
      .setSnapshot(address, paragraph("typed"), { from: 6, to: 6 });
    const typedBefore = world.readRow(address);
    app.startFreshThread();
    const clean = (await app.draftTabsOpen(2)).find(
      (tab) => tab.ref.id !== typed.ref.id,
    );
    if (clean === undefined) throw new Error("expected a second tile");

    app.startFreshThread();
    await settledBySentinel(world, app, "bot");

    expect(paneTabs(app, "other").map((tab) => tab.ref.id)).toEqual(
      expect.arrayContaining([typed.ref.id, clean.ref.id]),
    );
    expect(paneTabs(app, "other")).toHaveLength(2);
    expect(world.readRow(address)).toEqual(typedBefore);
  });
});

describe("rapid presses make one tile per account, computer, task and bot", () => {
  it("opens a new tab of the same task while the closed tab's create is still held", async () => {
    const app = await boot();
    const world = await loadWorld();
    const firstCreateStarted = Promise.withResolvers<void>();
    const releaseFirstCreate = Promise.withResolvers<void>();
    const create = vi.mocked(world.createChatDraft);
    const createActual = create.getMockImplementation();
    if (createActual === undefined)
      throw new Error("expected createChatDraft to wrap the real store");
    create.mockImplementationOnce(async (target) => {
      firstCreateStarted.resolve();
      await releaseFirstCreate.promise;
      return createActual(target);
    });

    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.startFreshThread();
    await firstCreateStarted.promise;

    world.canvasStore.getState().closeTab(app.tabId);
    const newTabId = world.canvasStore
      .getState()
      .openEpicTab(TASK_ID, "Reopened task");
    expect(newTabId).not.toBe(app.tabId);
    try {
      app.startFreshThread();
      const tile = await untilCanvas(
        world,
        () =>
          draftTilesOf(world, newTabId).find(
            (ref) => ref.name === "New thread",
          ) ?? null,
      );
      expect(draftTilesOf(world, newTabId)).toEqual([tile]);
      expect((await app.storedDraft(tile.id))?.thread?.botChatId).toBe(BOT_ID);

      const cleaned = new Promise<void>((resolve) => {
        let oldId: string | undefined;
        const unsubscribe = world.chatDrafts.subscribe((drafts) => {
          oldId ??= [...drafts.keys()].find((id) => id !== tile.id);
          if (oldId === undefined || drafts.has(oldId)) return;
          unsubscribe();
          resolve();
        });
      });
      releaseFirstCreate.resolve();
      await cleaned;
      expect(draftTilesOf(world, app.tabId)).toEqual([]);
    } finally {
      releaseFirstCreate.resolve();
    }
  });

  it("opens one New thread tile for three presses before the first has saved", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    vi.mocked(world.createChatDraft).mockClear();

    app.startFreshThread();
    app.startFreshThread();
    app.startFreshThread();
    await settledBySentinel(world, app, "bot");

    expect(paneTabs(app, "other")).toHaveLength(1);
    expect(
      vi
        .mocked(world.createChatDraft)
        .mock.calls.filter(([target]) => target.thread !== null),
    ).toHaveLength(1);
    expect(
      [...world.chatDrafts.getState().values()].filter(
        (draft) => draft.thread !== null,
      ),
    ).toHaveLength(1);
  });

  it("opens one New bot tile for three presses before the first has saved", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    vi.mocked(world.createChatDraft).mockClear();

    app.createTaskBot();
    app.createTaskBot();
    app.createTaskBot();
    await settledBySentinel(world, app, "thread");

    expect(paneTabs(app, "bots")).toHaveLength(1);
    expect(
      vi
        .mocked(world.createChatDraft)
        .mock.calls.filter(([target]) => target.thread === null),
    ).toHaveLength(1);
    expect(
      [...world.chatDrafts.getState().values()].filter(
        (draft) => draft.thread === null,
      ),
    ).toHaveLength(1);
  });

  it("keeps a New bot, a thread of each bot and a thread on another computer apart", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) => chatRow(SECOND_BOT_ID, {}, hostId),
      () => chatRow("bot-start-thread-remote", {}, OTHER_HOST_ID),
    ]);

    app.createTaskBot();
    app.startFreshThread();
    world.startThread.startFreshThread(TASK_ID, SECOND_BOT_ID);
    world.startThread.startFreshThread(TASK_ID, "bot-start-thread-remote");
    app.createTaskBot();
    app.startFreshThread();
    const tabs = await app.draftTabsOpen(4);

    expect(new Set(tabs.map((tab) => tab.ref.id)).size).toBe(4);
    expect(tabs.map((tab) => tab.ref.hostId).sort()).toEqual(
      [app.taskHostId, app.taskHostId, app.taskHostId, OTHER_HOST_ID].sort(),
    );
    const stored = await Promise.all(
      tabs.map((tab) => app.storedDraft(tab.ref.id)),
    );
    expect(
      stored.map((draft) => draft?.thread?.botChatId ?? null).sort(),
    ).toEqual([null, BOT_ID, SECOND_BOT_ID, "bot-start-thread-remote"].sort());
  });

  it("keeps the tiles of two tasks apart", async () => {
    const app = await boot();
    const world = await loadWorld();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    world.newEmptyEpicSession(SECOND_TASK_ID, app.taskHostId);
    const secondTabId = world.canvasStore
      .getState()
      .openEpicTab(SECOND_TASK_ID, "Second task");

    app.createTaskBot();
    world.startThread.createTaskBot(SECOND_TASK_ID);
    app.createTaskBot();
    world.startThread.createTaskBot(SECOND_TASK_ID);
    await settledBySentinel(world, app, "thread");

    const [inFirst] = draftTilesOf(world, app.tabId).filter(
      (ref) => ref.name === "New bot",
    );
    const inSecond = draftTilesOf(world, secondTabId);
    expect(draftTilesOf(world, app.tabId)).toHaveLength(2);
    expect(inSecond).toHaveLength(1);
    expect(inFirst.id).not.toBe(inSecond[0]?.id);
  });

  it("keeps the tile of one account from being shown to another", async () => {
    const app = await boot();
    const world = await loadWorld();
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    app.createTaskBot();
    const [first] = await app.draftTabsOpen(1);
    const stored = await app.storedDraft(first.ref.id);

    useAuthStore.getState().setSignedIn(
      {
        userId: SECOND_OWNER_ID,
        userName: SECOND_OWNER_ID,
        email: `${SECOND_OWNER_ID}@test.dev`,
      },
      { userId: SECOND_OWNER_ID, username: SECOND_OWNER_ID },
      [],
    );
    const secondAccountDraft = new Promise<string>((resolve) => {
      const unsubscribe = world.chatDrafts.subscribe((drafts) => {
        for (const draft of drafts.values()) {
          if (draft.userId !== SECOND_OWNER_ID || draft.epicId !== TASK_ID) {
            continue;
          }
          unsubscribe();
          resolve(draft.id);
        }
      });
    });
    app.createTaskBot();

    const secondId = await secondAccountDraft;
    expect(secondId).not.toBe(first.ref.id);
    const tile = await untilCanvas(
      world,
      () => app.draftTabs().find((tab) => tab.ref.id === secondId)?.ref ?? null,
    );
    expect(tile.instanceId).not.toBe(first.ref.instanceId);
    expect(await world.readChatDraft(OWNER_ID, first.ref.id)).toEqual(stored);
  });
});

describe("a tile closed while a press is reusing it", () => {
  it("is not shown again, and nothing is left holding its deleted draft", async () => {
    const app = await boot();
    const world = await loadWorld();
    const { tab: first } = await openOneThreadTile(app);

    app.startFreshThread();
    world.closeTaskTile(TASK_ID, app.tabId, first.ref.instanceId);
    await settledBySentinel(world, app, "bot");

    expect(await app.storedDraft(first.ref.id)).toBeUndefined();
    const tabs = app.draftTabs();
    expect(tabs.map((tab) => tab.ref.id)).not.toContain(first.ref.id);
    expect(tabs.map((tab) => tab.ref.instanceId)).not.toContain(
      first.ref.instanceId,
    );
    for (const tab of tabs) {
      expect(await app.storedDraft(tab.ref.id)).toBeDefined();
    }
  });
});
