import "fake-indexeddb/auto";
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PerWindowSnapshot } from "../../../../desktop/src/ipc-contracts/window-types";
// Compiles the window's modules with the file, outside the first test's time.
import "@/providers/__tests__/restored-window-test-support";
import type { RestoredWindow } from "@/providers/__tests__/restored-window-test-support";

// The clean-up runs once per start, so each test loads the window's modules
// anew.
type Support =
  typeof import("@/providers/__tests__/restored-window-test-support");
type Drafts = typeof import("@/stores/task-bots/chat-draft-store");
type Canvas = typeof import("@/stores/epics/canvas/store");
type Tabs = typeof import("@/stores/tabs/store");
type History = typeof import("@/lib/tab-recovery/history");

const HOST = "host-1";
const TASK = "epic-1";
const OTHER_WINDOW = "window-2";
const HISTORY = { kind: "history" as const, id: "history" };
const SETTINGS = { kind: "settings" as const, id: "settings" };

let support: Support;
let drafts: Drafts;
let canvas: Canvas;
let tabs: Tabs;
let history: History;
let restored: RestoredWindow | null = null;

async function loadApp(): Promise<void> {
  vi.resetModules();
  support = await import("@/providers/__tests__/restored-window-test-support");
  drafts = await import("@/stores/task-bots/chat-draft-store");
  canvas = await import("@/stores/epics/canvas/store");
  tabs = await import("@/stores/tabs/store");
  history = await import("@/lib/tab-recovery/history");
}

beforeEach(loadApp);

afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  await restored?.close();
  restored = null;
});

/** Stores words typed for a new chat of `epicId` in the window that runs. */
async function typedChat(epicId: string): Promise<string> {
  const { id } = await drafts.createChatDraft(
    {
      userId: support.RESTORED_ACCOUNT,
      epicId,
      hostId: HOST,
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    { type: "paragraph", content: [{ type: "text", text: "unsent words" }] },
  );
  return id;
}

/** The same of the window's last run, never sent. */
async function unsentChat(epicId: string): Promise<string> {
  const id = await typedChat(epicId);
  await drafts.changeChatDraft(
    { userId: support.RESTORED_ACCOUNT, id },
    (draft) => ({ ...draft, windowId: support.RESTORED_WINDOW }),
  );
  return id;
}

const TYPED_LATER = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "typed after" }] },
  ],
};

/** Stores a new chat that was sent and is owed the words typed after Send. */
async function sentChat(epicId: string): Promise<string> {
  const id = await unsentChat(epicId);
  await drafts.changeChatDraft(
    { userId: support.RESTORED_ACCOUNT, id },
    (draft) => ({ ...draft, destination: draft.chatId, later: TYPED_LATER }),
  );
  return id;
}

/** Opens `epicId` with `draftId` in it; answers its tab. */
function openWithDraft(epicId: string, draftId: string): string {
  const store = canvas.useEpicCanvasStore;
  const viewTabId = store.getState().openEpicTab(epicId, "A task");
  store.getState().openTileInTab(viewTabId, {
    type: "chat-draft",
    id: draftId,
    instanceId: `tile-${draftId}`,
    name: "New chat",
    hostId: HOST,
  });
  return viewTabId;
}

/** Closes a task tab with `draftId` in it, then loads the app anew. */
async function closeTaskThenQuit(
  epicId: string,
  draftId: string,
): Promise<void> {
  await history.configureTabRecoveryHistory(support.RESTORED_ACCOUNT);
  const viewTabId = openWithDraft(epicId, draftId);
  canvas.useEpicCanvasStore.getState().closeTab(viewTabId);
  await history.flushTabRecoveryHistory();
  await loadApp();
}

/** The new chats that reopening closed tabs would bring back. */
async function reopenableDrafts(): Promise<string[]> {
  await history.configureTabRecoveryHistory(support.RESTORED_ACCOUNT);
  return history
    .recoveryTiles()
    .flatMap(({ tile }) => (tile.type === "chat-draft" ? [tile.id] : []));
}

/** A window as the app saves it with `epicId` in front, showing `draftId`. */
async function savedWithDraft(
  epicId: string,
  draftId: string,
): Promise<PerWindowSnapshot> {
  const { projectCanvasByTabIdForDesktop, projectTabsForDesktop } =
    await import("@/stores/epics/canvas/canvas-desktop-projection");
  const store = canvas.useEpicCanvasStore;
  const viewTabId = openWithDraft(epicId, draftId);
  const saved = {
    ...EMPTY_WINDOW,
    epicTabs: projectTabsForDesktop(store.getState()) ?? [],
    activeTabId: viewTabId,
    canvasByTabId: projectCanvasByTabIdForDesktop(store.getState()) ?? {},
    activeRoute: `/epics/${epicId}/${viewTabId}`,
  };
  support.resetTabStores();
  return saved;
}

const EMPTY_WINDOW: PerWindowSnapshot = {
  revision: 1,
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
  landingDrafts: [],
  activeLandingDraftId: null,
  tabStripLayout: null,
};

/** The strip of `saved` with a History and a Settings tab after its task. */
async function withHistoryAndSettings(
  saved: PerWindowSnapshot,
): Promise<PerWindowSnapshot> {
  const { tabItemId } = await import("@/stores/tabs/layout");
  const task = { kind: "epic" as const, id: saved.activeTabId ?? "" };
  return {
    ...saved,
    tabStripLayout: {
      version: 2,
      items: [task, HISTORY, SETTINGS].map((ref) => ({
        kind: "tab",
        id: tabItemId(ref),
        ref,
      })),
      activationHistory: [],
      activeItemId: tabItemId(task),
      systemTabs: {
        history: { ...HISTORY, name: "History", lastPath: "/epics" },
        settings: { ...SETTINGS, name: "Settings", lastPath: "/settings" },
      },
    },
  };
}

async function openWindow(
  windows: Readonly<Record<string, PerWindowSnapshot>>,
  indexReadable: boolean,
): Promise<RestoredWindow> {
  restored = await support.createRestoredWindow({
    windows,
    damaged: null,
    indexReadable,
  });
  return restored;
}

/** The clean-up has removed draft `id`, so everything it does is done. */
function cleanedUp(id: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = drafts.useChatDrafts.subscribe((state) => {
      if (state.has(id)) return;
      stop();
      resolve();
    });
  });
}

/** The clean-up has handed over what draft `id` was owed. */
function handedOver(id: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = drafts.useChatDrafts.subscribe((state) => {
      if (state.get(id)?.later !== null) return;
      stop();
      resolve();
    });
  });
}

/** Runs `run` as the clean-up starts to read the stored drafts. */
function asDraftsAreRead(run: () => void): void {
  const spy = vi
    .spyOn(IDBObjectStore.prototype, "openCursor")
    .mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      spy.mockRestore();
      run();
      return this.openCursor(...args);
    });
}

async function isSaved(id: string): Promise<boolean> {
  const draft = await drafts.readChatDraft(support.RESTORED_ACCOUNT, id);
  return draft !== undefined;
}

function servedTasks(window: RestoredWindow): string[] {
  return window.served().epicTabs.map(({ epicId }) => epicId);
}

function shownDrafts(): string[] {
  return Object.values(canvas.useEpicCanvasStore.getState().canvasByTabId)
    .flatMap((shown) => Object.values(shown?.tilesByInstanceId ?? {}))
    .flatMap((tile) => (tile?.type === "chat-draft" ? [tile.id] : []));
}

describe("an unsent new chat when its window starts again", () => {
  it("keeps its words when the sign-in is known before the first load ends and the account's records come after", async () => {
    const open = await unsentChat(TASK);
    const closed = await unsentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open) },
      true,
    );
    const letRecordsThrough = window.holdAccountRecords();
    const cleaned = cleanedUp(closed);

    window.start();
    support.signIn();
    await window.firstLoadDone();
    expect(support.openTasks()).toEqual([]);
    letRecordsThrough();
    await cleaned;

    expect(shownDrafts()).toEqual([open]);
    expect(await isSaved(open)).toBe(true);
  });

  it("keeps its words when the window starts signed out, and a closed one still goes after sign-in", async () => {
    const open = await unsentChat(TASK);
    const closed = await unsentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open) },
      true,
    );
    const cleaned = cleanedUp(closed);

    window.start();
    await window.firstLoadDone();
    support.signIn();
    await cleaned;

    expect(await isSaved(open)).toBe(true);
  });

  it("keeps its words when the account goes away while closed ones are being removed", async () => {
    const open = await unsentChat(TASK);
    const closed = await unsentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open) },
      true,
    );
    const answerFirstRead = window.holdFirstRead();
    const strips: Array<readonly string[]> = [];
    asDraftsAreRead(() => {
      strips.push(shownDrafts());
      support.signOut();
      strips.push(shownDrafts());
    });

    window.start();
    support.signIn();
    await window.accountAgreed();
    answerFirstRead();
    await waitFor(() => {
      expect(strips).toEqual([[open], []]);
    });
    support.signIn();
    await waitFor(() => {
      expect(shownDrafts()).toEqual([open]);
    });
    // Takes the first one's steps behind it, so that one is done before.
    await drafts.sweepClosedChatDrafts(
      support.RESTORED_ACCOUNT,
      new Set([open]),
    );

    expect(await isSaved(closed)).toBe(false);
    expect(await isSaved(open)).toBe(true);
  });

  it("keeps its words and its task when main reads its index only after the start", async () => {
    const open = await unsentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open) },
      false,
    );

    window.start();
    support.signIn();
    await window.firstLoadDone();
    await window.accountAgreed();
    await waitFor(() => {
      expect(shownDrafts()).toEqual([open]);
    });
    await act(window.letIndexBeRead);
    act(() => {
      canvas.useEpicCanvasStore.getState().openEpicTab("epic-new", "New task");
    });
    await waitFor(() => {
      expect(servedTasks(window)).toEqual([TASK, "epic-new"]);
    });

    expect(await isSaved(open)).toBe(true);
  });

  it("keeps the words of a task in another window while main cannot read its index", async () => {
    const open = await unsentChat(TASK);
    const elsewhere = await unsentChat("epic-elsewhere");
    const window = await openWindow(
      {
        [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open),
        [OTHER_WINDOW]: await savedWithDraft("epic-elsewhere", elsewhere),
      },
      false,
    );

    window.start();
    support.signIn();
    await window.firstLoadDone();
    await window.accountAgreed();
    await drafts.sweepClosedChatDrafts(
      support.RESTORED_ACCOUNT,
      new Set([open]),
    );

    expect(await isSaved(open)).toBe(true);
    expect(await isSaved(elsewhere)).toBe(true);
  });

  it("keeps the words of a task that now sits in another window", async () => {
    const open = await unsentChat(TASK);
    const moved = await unsentChat("epic-moved");
    const closed = await unsentChat(TASK);
    const window = await openWindow(
      {
        [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open),
        [OTHER_WINDOW]: await savedWithDraft("epic-moved", moved),
      },
      true,
    );
    const cleaned = cleanedUp(closed);

    window.start();
    await window.firstLoadDone();
    support.signIn();
    await cleaned;

    expect(await isSaved(open)).toBe(true);
    expect(await isSaved(moved)).toBe(true);

    // The next one meets a main that has lost the account.
    window.signOutBeforeOwnershipAnswer();
    await drafts.sweepClosedChatDrafts(
      support.RESTORED_ACCOUNT,
      new Set([open]),
    );
    expect(await isSaved(moved)).toBe(true);
  });

  it("keeps its words in a closed task tab that can be reopened", async () => {
    const reopenable = await unsentChat(TASK);
    const closed = await unsentChat(TASK);
    await closeTaskThenQuit(TASK, reopenable);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: EMPTY_WINDOW },
      true,
    );
    const cleaned = cleanedUp(closed);

    window.start();
    support.signIn();
    await cleaned;

    expect(await reopenableDrafts()).toEqual([reopenable]);
    expect(await isSaved(reopenable)).toBe(true);
  });

  it("leaves the words typed after Send in its tab when the account's records come after the first load", async () => {
    const open = await sentChat(TASK);
    const closed = await sentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: await savedWithDraft(TASK, open) },
      true,
    );
    const letRecordsThrough = window.holdAccountRecords();
    const handed = handedOver(closed);

    window.start();
    support.signIn();
    await window.firstLoadDone();
    letRecordsThrough();
    await handed;

    const kept = await drafts.readChatDraft(support.RESTORED_ACCOUNT, open);
    expect(kept?.later).toEqual(TYPED_LATER);
  });
});

describe("an unsent new chat when the window file was damaged", () => {
  it("keeps its words at every later start when its tab was opened last, while the clean-up still removes one closed since", async () => {
    const known = await unsentChat(TASK);
    const windows = {
      [support.RESTORED_WINDOW]: await savedWithDraft(TASK, known),
    };
    const newest = await unsentChat(TASK);
    const first = await support.createRestoredWindow({
      windows,
      damaged: {
        [support.RESTORED_WINDOW]: await savedWithDraft(TASK, newest),
      },
      indexReadable: true,
    });
    restored = first;
    first.start();
    support.signIn();
    await waitFor(() => {
      expect(shownDrafts()).toEqual([known]);
    });
    // Takes the clean-up's steps behind it, so that one is done before.
    await drafts.sweepClosedChatDrafts(
      support.RESTORED_ACCOUNT,
      new Set([known]),
    );
    expect(await isSaved(newest)).toBe(true);
    const closed = await typedChat(TASK);

    cleanup();
    const directory = await first.quit();
    await loadApp();
    const cleaned = cleanedUp(closed);
    restored = await support.openRestoredWindow(directory, true);
    restored.start();
    support.signIn();
    await cleaned;
    expect(shownDrafts()).toEqual([known]);
    expect(await isSaved(known)).toBe(true);
    expect(await isSaved(newest)).toBe(true);
  });
});

describe("the same start, for what the clean-up is for and what it is not", () => {
  it("removes a closed one when the account's saved window is empty", async () => {
    const closed = await unsentChat(TASK);
    const window = await openWindow(
      { [support.RESTORED_WINDOW]: EMPTY_WINDOW },
      true,
    );
    const cleaned = cleanedUp(closed);

    window.start();
    support.signIn();
    await window.firstLoadDone();
    await cleaned;

    expect(await isSaved(closed)).toBe(false);
  });

  it("brings back the History and Settings tabs beside the task", async () => {
    const open = await unsentChat(TASK);
    const window = await openWindow(
      {
        [support.RESTORED_WINDOW]: await withHistoryAndSettings(
          await savedWithDraft(TASK, open),
        ),
      },
      true,
    );
    const letRecordsThrough = window.holdAccountRecords();

    window.start();
    support.signIn();
    await window.firstLoadDone();
    letRecordsThrough();
    await waitFor(() => {
      expect(shownDrafts()).toEqual([open]);
    });

    expect(tabs.useTabsStore.getState().stripOrder).toEqual([
      { kind: "epic", id: support.openTasks()[0] },
      HISTORY,
      SETTINGS,
    ]);
  });
});

describe("a start-page draft main still holds back when the window starts", () => {
  it("joins what the person did meanwhile: a task closed, one opened, words typed", async () => {
    const { useLandingDraftStore } =
      await import("@/stores/home/landing-draft-store");
    const saved = await savedWithDraft(TASK, await unsentChat(TASK));
    const window = await openWindow(
      {
        [support.RESTORED_WINDOW]: {
          ...saved,
          neutralActiveRoute: saved.activeRoute ?? null,
          activeRoute: "/draft/draft-held",
          activeLandingDraftId: "draft-held",
          landingDrafts: [
            {
              id: "draft-held",
              content: TYPED_LATER,
              selection: null,
              lastTouchedAt: 1,
              settings: null,
              workspace: null,
              closed: null,
            },
          ],
        },
      },
      false,
    );

    window.start();
    support.signIn();
    await window.firstLoadDone();
    await window.accountAgreed();
    await waitFor(() => {
      expect(servedTasks(window)).toEqual([TASK]);
      expect(support.openTasks()).toHaveLength(1);
    });
    const store = canvas.useEpicCanvasStore;
    let typed = "";
    act(() => {
      const [restoredTask] = support.openTasks();
      store.getState().openEpicTab("epic-new", "New task");
      store.getState().closeTab(restoredTask);
      typed = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.getState().setDraftContent(typed, TYPED_LATER, null);
    });
    await waitFor(() => {
      expect(servedTasks(window)).toEqual(["epic-new"]);
    });
    await act(window.letIndexBeRead);

    await waitFor(() => {
      expect(
        useLandingDraftStore
          .getState()
          .drafts.map(({ id, content }) => ({ id, content })),
      ).toEqual(
        expect.arrayContaining([
          { id: "draft-held", content: TYPED_LATER },
          { id: typed, content: TYPED_LATER },
        ]),
      );
    });
    expect(servedTasks(window)).toEqual(["epic-new"]);
    expect(
      support.openTasks().map((id) => store.getState().tabsById[id]?.epicId),
    ).toEqual(["epic-new"]);
  });
});
