import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setEpicCanvasBrowserPersistenceHydrating,
  setEpicCanvasBrowserPersistenceStorage,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  draftViewWindowKey,
  epicCanvasKey,
  epicCanvasWindowKey,
  persistKey,
  tabsWindowKey,
} from "@/lib/persist";
import {
  flushTabRecoveryHistory,
  recordClosedHeaderTab,
  resetTabRecoveryHistory,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { serializeEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import {
  createChatDraft,
  readChatDraft,
  readReleasedChatDrafts,
  sweepClosedChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import {
  clear,
  createStore,
  entries,
  get,
  set,
  type UseStore,
} from "idb-keyval";
import {
  CANVAS_BROWSER_DB_NAME,
  closeWindowRows,
  drainCanvasBrowserStorage,
} from "@/stores/epics/canvas/canvas-browser-storage";
import { setWebApp } from "@/lib/mobile-app";
import { tabRecoveryKey } from "@/lib/persist/keys";
import { toast } from "sonner";
import { setTabsWindowStorage, useTabsStore } from "@/stores/tabs/store";
import {
  readLandingDraftView,
  restoreLandingDraftView,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const markBrowserCanvasHydrated = vi.hoisted(() => vi.fn());
const browserCanvasHydrated = vi.hoisted(() => ({ value: false }));
const browserTab = vi.hoisted(() => ({
  id: "w1",
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/browser-tab-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/browser-tab-identity")>()),
  browserTabId: () => browserTab.id,
  subscribeBrowserTabId: (listener: () => void) => {
    browserTab.listeners.add(listener);
    return () => browserTab.listeners.delete(listener);
  },
}));
vi.mock("@/lib/tab-sync/browser-canvas-hydration", () => ({
  markBrowserCanvasHydrated: () => {
    browserCanvasHydrated.value = true;
    markBrowserCanvasHydrated();
  },
  markBrowserCanvasHydrating: () => {
    browserCanvasHydrated.value = false;
  },
  isBrowserCanvasHydrated: () => browserCanvasHydrated.value,
}));

interface PersistedEpicCanvasState {
  readonly tabsById: Readonly<
    Record<
      string,
      {
        readonly tabId: string;
        readonly epicId: string;
        readonly name: string;
        readonly canvas: { readonly root: null; readonly activeGroupId: null };
        readonly lastSeenAt: number;
      }
    >
  >;
  readonly openTabOrder: ReadonlyArray<string>;
  readonly activeTabId: string | null;
  readonly mostRecentTabIdByEpicId: Readonly<Record<string, string>>;
  readonly artifactTreeByEpicId: Readonly<Record<string, ReadonlyArray<never>>>;
}

const ALICE_EMAIL = "alice@example.com";
const BOB_EMAIL = "bob@example.com";
const ALICE_ID = `user:${ALICE_EMAIL}`;
const BOB_ID = `user:${BOB_EMAIL}`;

function resetAuth(
  status: "signed-out" | "signing-in" | "signed-in",
  email: string | null,
): void {
  if (status === "signed-in" && email !== null) {
    // userId and email deliberately DIFFER: a fixture that equates them
    // cannot detect email-keyed scoping.
    const userId = `user:${email}`;
    useAuthStore.setState({
      status,
      profile: { userId, userName: email, email },
      contextMetadata: { userId, username: email },
      signedOutCause: null,
      namedRetirementAccountId: null,
    });
    return;
  }
  if (status === "signed-out") {
    // The launch default: signed out, naming no account. A case starts from it
    // whatever the case before it did.
    useAuthStore.getState().setSignedOutUnclassified();
    return;
  }
  useAuthStore.setState({ status, profile: null, contextMetadata: null });
}

/**
 * A sign-out retires only the account it names; a signed-out status with no
 * name is held and retires nothing. `setSignedOut` names the profile's account.
 */
function signOut(): void {
  useAuthStore.getState().setSignedOut();
}

function resetEpicCanvasStore(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
}

function persistSnapshot(
  bucketIdentity: string | null,
  state: PersistedEpicCanvasState,
): void {
  window.localStorage.setItem(
    epicCanvasKey(bucketIdentity),
    JSON.stringify({
      state,
      version: 1,
    }),
  );
}

function persistedEpicTab(
  epicId: string,
  tabId: string,
  name: string,
): PersistedEpicCanvasState {
  return {
    tabsById: {
      [tabId]: {
        tabId,
        epicId,
        name,
        canvas: { root: null, activeGroupId: null },
        lastSeenAt: 1,
      },
    },
    openTabOrder: [tabId],
    activeTabId: tabId,
    mostRecentTabIdByEpicId: { [epicId]: tabId },
    artifactTreeByEpicId: { [epicId]: [] },
  };
}

/** A saved canvas whose one task shows the new chat `draftId`. */
function savedCanvasShowing(draftId: string): string {
  return JSON.stringify({
    version: 1,
    state: {
      ...persistedEpicTab("epic-a", "a", "A task"),
      canvasByTabId: {
        a: serializeEpicCanvasState({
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
              id: draftId,
              instanceId: "tile-1",
              name: "New chat",
              hostId: "host-1",
            },
          },
          sizesByGroupId: {},
        }),
      },
    },
  });
}

/** Words Alice typed for a new chat of `epic-a` and never sent. */
function unsentChat(): Promise<ChatDraft> {
  return createChatDraft(
    {
      userId: ALICE_ID,
      epicId: "epic-a",
      hostId: "host-1",
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    { type: "paragraph", content: [{ type: "text", text: "unsent words" }] },
  );
}

/** Keeps every other reader of `store` waiting until the answer is called. */
async function holdStore(store: UseStore): Promise<() => void> {
  let held = true;
  const holding = Promise.withResolvers<void>();
  void store("readwrite", (objectStore) => {
    const ask = (): void => {
      holding.resolve();
      if (held) objectStore.get("held").onsuccess = ask;
    };
    ask();
  });
  await holding.promise;
  return () => {
    held = false;
  };
}

describe("<EpicCanvasPersistLifecycleBridge />", () => {
  beforeEach(() => {
    // Saved layouts live in IndexedDB; the legacy localStorage seeds below are
    // adopted into it through the real browser storage.
    window.localStorage.clear();
    browserCanvasHydrated.value = false;
    markBrowserCanvasHydrated.mockClear();
    resetAuth("signed-out", null);
    resetEpicCanvasStore();
  });

  afterEach(async () => {
    cleanup();
    // The adapter keeps one connection for the module's life, so the database
    // is emptied between tests instead of swapped. Stop routing saves into it
    // first, so the resets below cannot queue a write that lands in the next test.
    setEpicCanvasBrowserPersistenceStorage(null);
    setEpicCanvasBrowserPersistenceHydrating(false);
    await drainCanvasBrowserStorage();
    await clear(createStore(CANVAS_BROWSER_DB_NAME, "canvases"));
    resetAuth("signed-out", null);
    resetEpicCanvasStore();
    window.localStorage.clear();
  });

  it("starts on the anonymous persist bucket", () => {
    expect(useEpicCanvasStore.persist.getOptions().name).toBe(
      epicCanvasKey(null),
    );
  });

  it("adopts the legacy email-keyed bucket into the signed-in user's canonical bucket on initial mount", async () => {
    // Seeds ONLY the legacy (email-keyed) bucket, so a successful load can
    // only be explained by the one-shot adoption path onto the userId key.
    persistSnapshot(
      ALICE_EMAIL,
      persistedEpicTab("epic-alice", "tab-alice", "Alice Epic"),
    );
    resetAuth("signed-in", ALICE_EMAIL);

    render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );

    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(ALICE_ID),
      );
      const state = useEpicCanvasStore.getState();
      expect(state.activeTabId).toBe("tab-alice");
      expect(state.tabsById["tab-alice"]?.tabId).toBe("tab-alice");
      expect(state.tabsById["tab-alice"]?.epicId).toBe("epic-alice");
    });
  });

  it("rehydrates the matching per-user bucket on sign-in and user-switch", async () => {
    persistSnapshot(
      ALICE_ID,
      persistedEpicTab("epic-alice", "tab-alice", "Alice Epic"),
    );
    persistSnapshot(
      BOB_ID,
      persistedEpicTab("epic-bob", "tab-bob", "Bob Epic"),
    );

    render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", ALICE_EMAIL);
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(ALICE_ID),
      );
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-alice");
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-alice"]);
    });

    act(() => {
      resetAuth("signed-in", BOB_EMAIL);
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(BOB_ID),
      );
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-bob");
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-bob"]);
    });
  });

  it("resets to an empty canvas when the next user has no persisted bucket", async () => {
    persistSnapshot(
      ALICE_ID,
      persistedEpicTab("epic-alice", "tab-alice", "Alice Epic"),
    );

    render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", ALICE_EMAIL);
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-alice");
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-alice"]);
    });

    act(() => {
      resetAuth("signed-in", BOB_EMAIL);
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(BOB_ID),
      );
      expect(useEpicCanvasStore.getState().activeTabId).toBeNull();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    });
  });

  it("clears the current signed-in bucket and falls back to anonymous on sign-out", async () => {
    persistSnapshot(
      ALICE_ID,
      persistedEpicTab("epic-alice", "tab-alice", "Alice Epic"),
    );

    const clearStorageSpy = vi.spyOn(
      useEpicCanvasStore.persist,
      "clearStorage",
    );
    const setOptionsSpy = vi.spyOn(useEpicCanvasStore.persist, "setOptions");

    render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", ALICE_EMAIL);
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(ALICE_ID),
      );
    });

    clearStorageSpy.mockClear();
    setOptionsSpy.mockClear();

    act(() => {
      signOut();
    });

    await waitFor(() => {
      expect(clearStorageSpy).toHaveBeenCalledTimes(1);
      expect(setOptionsSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: epicCanvasKey(null) }),
      );
      expect(window.localStorage.getItem(epicCanvasKey(ALICE_ID))).toBeNull();
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(null),
      );
    });

    expect(clearStorageSpy.mock.invocationCallOrder[0]).toBeLessThan(
      setOptionsSpy.mock.invocationCallOrder[0],
    );

    clearStorageSpy.mockRestore();
    setOptionsSpy.mockRestore();
  });

  it("marks browser canvas hydration complete when sign-out reset throws", async () => {
    render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );
    await waitFor(() => {
      expect(markBrowserCanvasHydrated).toHaveBeenCalledTimes(1);
    });

    act(() => {
      resetAuth("signed-in", ALICE_EMAIL);
    });
    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey(ALICE_ID),
      );
    });

    markBrowserCanvasHydrated.mockClear();
    const clearStorageSpy = vi
      .spyOn(useEpicCanvasStore.persist, "clearStorage")
      .mockImplementationOnce(() => {
        throw new Error("canvas reset failed");
      });

    act(() => {
      signOut();
    });

    await waitFor(() => {
      expect(markBrowserCanvasHydrated).toHaveBeenCalledTimes(1);
    });
    clearStorageSpy.mockRestore();
  });
});

describe("<EpicCanvasPersistLifecycleBridge /> on the website", () => {
  const rows = () => createStore(CANVAS_BROWSER_DB_NAME, "canvases");

  beforeEach(async () => {
    await clear(rows());
    await clear(createStore("traycer-chat-drafts", "drafts"));
    setWebApp(true);
    browserTab.id = "w1";
    browserCanvasHydrated.value = false;
    resetAuth("signed-out", null);
  });

  afterEach(async () => {
    cleanup();
    closeWindowRows();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    setTabsWindowStorage(null);
    setWebApp(false);
    setEpicCanvasBrowserPersistenceStorage(null);
    setEpicCanvasBrowserPersistenceHydrating(false);
    await drainCanvasBrowserStorage();
    await clear(rows());
    useTabsStore.persist.setOptions({ name: persistKey("tabs") });
    useTabsStore.setState(useTabsStore.getInitialState());
    resetAuth("signed-out", null);
    resetEpicCanvasStore();
  });

  /** Opens (or reloads) the browser tab `windowId` as `email`. */
  async function openBrowserTab(windowId: string, email: string) {
    browserTab.id = windowId;
    browserCanvasHydrated.value = false;
    resetAuth("signed-in", email);
    const view = render(
      <EpicCanvasPersistLifecycleBridge>
        <div />
      </EpicCanvasPersistLifecycleBridge>,
    );
    await waitFor(() => expect(browserCanvasHydrated.value).toBe(true));
    return view;
  }

  function openTask(id: string): void {
    act(() => {
      useEpicCanvasStore.setState(persistedEpicTab(`epic-${id}`, id, id));
      useTabsStore.getState().ensurePresent({ kind: "epic", id });
    });
  }

  const strip = (): string[] =>
    useTabsStore.getState().stripOrder.map((ref) => ref.id);

  const savedStrip = (windowId: string): Promise<string | undefined> =>
    get(tabsWindowKey(ALICE_ID, windowId), rows());

  it("copies the last used tab into a new one, then keeps each tab's changes to itself", async () => {
    let view = await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    view.unmount();

    view = await openBrowserTab("w2", ALICE_EMAIL);
    expect(strip()).toEqual(["a"]);
    openTask("b");
    await drainCanvasBrowserStorage();
    view.unmount();

    await openBrowserTab("w1", ALICE_EMAIL);
    expect(strip()).toEqual(["a"]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["a"]);
  });

  it("saves what is on screen under a changed tab id, while a save waits, and leaves the old rows", async () => {
    await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    openTask("b");

    browserTab.id = "w2";
    act(() => {
      for (const listener of browserTab.listeners) listener();
    });
    await drainCanvasBrowserStorage();

    expect(await savedStrip("w2")).toContain('"b"');
    expect(await get(epicCanvasWindowKey(ALICE_ID, "w2"), rows())).toContain(
      "epic-b",
    );
    expect(await savedStrip("w1")).not.toContain('"b"');
    expect(await savedStrip("w1")).toContain('"a"');
  });

  it("keeps which drafts are open with the tab: under a changed id and in a new tab's copy", async () => {
    const view = await openBrowserTab("w1", ALICE_EMAIL);
    act(() => {
      useLandingDraftStore.getState().createDraftWithId("draft-1", null);
    });
    await drainCanvasBrowserStorage();

    browserTab.id = "w2";
    act(() => {
      for (const listener of browserTab.listeners) listener();
    });
    await drainCanvasBrowserStorage();
    expect(await get(draftViewWindowKey(ALICE_ID, "w2"), rows())).toContain(
      "draft-1",
    );

    view.unmount();
    act(() => restoreLandingDraftView(null));
    await openBrowserTab("w3", ALICE_EMAIL);

    expect(readLandingDraftView().openDraftIds).toEqual(["draft-1"]);
  });

  it("does not save over which drafts are open when the account goes without a sign-out", async () => {
    await openBrowserTab("w1", ALICE_EMAIL);
    act(() => {
      useLandingDraftStore.getState().createDraftWithId("draft-1", null);
    });
    await drainCanvasBrowserStorage();

    act(() => resetAuth("signing-in", null));
    await drainCanvasBrowserStorage();

    expect(await get(draftViewWindowKey(ALICE_ID, "w1"), rows())).toContain(
      "draft-1",
    );
  });

  it("writes nothing over the saved rows after one of them could not be read", async () => {
    const view = await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    view.unmount();
    const canvasKey = epicCanvasWindowKey(ALICE_ID, "w1");
    await set(canvasKey, "{not a saved layout", rows());
    const stripBefore = await savedStrip("w1");

    const said = vi.spyOn(toast, "error");
    await openBrowserTab("w1", ALICE_EMAIL);
    openTask("b");
    await drainCanvasBrowserStorage();

    // The one notice that says so, and it stays until the person closes it.
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "Saved tabs could not be restored. Reload to try again; tab changes will not be saved until then.",
      expect.objectContaining({ duration: Infinity }),
    );
    said.mockRestore();
    expect(await get(canvasKey, rows())).toBe("{not a saved layout");
    expect(await savedStrip("w1")).toBe(stripBefore);
  });

  it("keeps an unsent chat when the saved landing draft view is malformed", async () => {
    resetAuth("signed-in", ALICE_EMAIL);
    const draft = await unsentChat();
    const closed = await unsentChat();
    await set(
      epicCanvasWindowKey(ALICE_ID, "w1"),
      savedCanvasShowing(draft.id),
      rows(),
    );
    await set(draftViewWindowKey(ALICE_ID, "w1"), "{not a view", rows());
    const releaseDrafts = await holdStore(
      createStore("traycer-chat-drafts", "drafts"),
    );

    try {
      await openBrowserTab("w1", ALICE_EMAIL);
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    } finally {
      releaseDrafts();
    }
    // Takes the steps of a clean-up the load began, so that one is done first.
    await sweepClosedChatDrafts(ALICE_ID, new Set([draft.id]));

    expect(await readReleasedChatDrafts(ALICE_ID, "epic-a")).toMatchObject([
      { id: closed.id, content: closed.content },
    ]);
    expect(await readChatDraft(ALICE_ID, draft.id)).toMatchObject({
      content: draft.content,
      windowId: "w1",
    });
  });

  describe("when the tab is duplicated after a failed restore", () => {
    const journal = async (windowId: string): Promise<string> =>
      JSON.stringify([
        await get(
          tabRecoveryKey(ALICE_ID, windowId),
          createStore(persistKey("tab-recovery"), "history"),
        ),
      ]);

    /** The duplicate has `w1` now; this tab goes on as `w2` and closes a tab. */
    async function duplicateThenClose(): Promise<void> {
      browserTab.id = "w2";
      act(() => {
        for (const listener of browserTab.listeners) listener();
      });
      act(() =>
        recordClosedHeaderTab({
          kind: "draft",
          draftId: "closed-here",
          hostId: null,
          index: 0,
        }),
      );
      await flushTabRecoveryHistory();
      await drainCanvasBrowserStorage();
    }

    async function expectOnlyTheJournalMoved(): Promise<void> {
      expect(strip()).toEqual(["b"]);
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["b"]);
      expect(browserCanvasHydrated.value).toBe(true);
      expect(await savedStrip("w2")).toBeUndefined();
      expect(await journal("w2")).toContain("closed-here");
      expect(await journal("w1")).not.toContain("closed-here");
    }

    beforeEach(resetTabRecoveryHistory);
    afterEach(resetTabRecoveryHistory);

    it("keeps its tabs when a row could not be read", async () => {
      await set(epicCanvasWindowKey(ALICE_ID, "w1"), "{not json", rows());
      await openBrowserTab("w1", ALICE_EMAIL);
      openTask("b");

      await duplicateThenClose();

      await expectOnlyTheJournalMoved();
    });

    it("keeps its closed tabs to itself when the storage gave no answer in time", async () => {
      const release = await holdStore(rows());
      const historyRead = Promise.withResolvers<void>();
      const stop = useTabRecoveryHistory.subscribe(({ ready }) => {
        if (ready) historyRead.resolve();
      });
      try {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        resetAuth("signed-in", ALICE_EMAIL);
        render(
          <EpicCanvasPersistLifecycleBridge>
            <div />
          </EpicCanvasPersistLifecycleBridge>,
        );
        await historyRead.promise;
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(browserCanvasHydrated.value).toBe(true);
      } finally {
        release();
        stop();
        vi.useRealTimers();
      }
      await drainCanvasBrowserStorage();
      openTask("b");

      await duplicateThenClose();

      await expectOnlyTheJournalMoved();
    });
  });

  it("shows a second account none of the first one's tabs", async () => {
    await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();

    act(() => resetAuth("signed-in", BOB_EMAIL));
    await waitFor(() => expect(browserCanvasHydrated.value).toBe(true));
    await drainCanvasBrowserStorage();

    expect(strip()).toEqual([]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });

  it("removes every tab's rows at sign-out, a waiting save included", async () => {
    const view = await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    view.unmount();
    await openBrowserTab("w2", ALICE_EMAIL);
    openTask("b");

    act(() => signOut());

    await waitFor(async () => expect(await entries(rows())).toEqual([]));
    await drainCanvasBrowserStorage();
    expect(await entries(rows())).toEqual([]);
  });

  it.each([
    { release: "failed", next: "w1" },
    { release: "failed", next: "w2" },
    { release: "not over when the page left", next: "w1" },
  ])(
    "keeps an unsent chat for its task to open after a sign-out whose release of it was $release (signs in: $next)",
    async ({ release, next }) => {
      resetAuth("signed-in", ALICE_EMAIL);
      const draft = await unsentChat();
      await set(
        epicCanvasWindowKey(ALICE_ID, "w1"),
        savedCanvasShowing(draft.id),
        rows(),
      );
      const view = await openBrowserTab("w1", ALICE_EMAIL);
      const drafts = createStore("traycer-chat-drafts", "drafts");
      const end =
        release === "failed" ? () => undefined : await holdStore(drafts);
      const cut = vi
        .spyOn(IDBObjectStore.prototype, "openCursor")
        .mockImplementationOnce(() => {
          throw new DOMException("the browser ended it", "UnknownError");
        });

      act(() => signOut());
      await waitFor(async () => expect(await entries(rows())).toEqual([]));
      view.unmount();
      end();
      await waitFor(() => expect(cut).toHaveBeenCalled());
      cut.mockRestore();
      expect((await readChatDraft(ALICE_ID, draft.id))?.windowId).toBe("w1");

      await openBrowserTab(next, ALICE_EMAIL);

      expect(await readReleasedChatDrafts(ALICE_ID, "epic-a")).toMatchObject([
        { id: draft.id, content: draft.content },
      ]);
    },
  );

  it.each([
    { how: "deleted by another tab as this one reads it", late: true },
    { how: "never saved", late: false },
  ])(
    "keeps an unsent chat for its task to open when the tab's layout was $how",
    async ({ late }) => {
      resetAuth("signed-in", ALICE_EMAIL);
      const draft = await unsentChat();
      if (late)
        await set(
          epicCanvasWindowKey(ALICE_ID, "w1"),
          savedCanvasShowing(draft.id),
          rows(),
        );
      await set(["windows", ALICE_ID], new Map([["w1", 1]]), rows());
      const put = vi.spyOn(IDBObjectStore.prototype, "put");
      if (late)
        put.mockImplementationOnce(function (this: IDBObjectStore, value, key) {
          const filed = this.put(value, key);
          // Queued behind this tab's write, and so ahead of its next read.
          void clear(rows());
          return filed;
        });

      await openBrowserTab("w1", ALICE_EMAIL);

      expect(await readReleasedChatDrafts(ALICE_ID, "epic-a")).toMatchObject([
        { id: draft.id, content: draft.content },
      ]);
    },
  );

  it("keeps an unsent chat for its task to open when only an older layout was saved", async () => {
    const view = await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    const draft = await unsentChat();
    const refused = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    const saved = JSON.parse(savedCanvasShowing(draft.id)) as {
      readonly state: PersistedEpicCanvasState;
    };
    act(() => {
      useEpicCanvasStore.setState(saved.state);
    });
    await drainCanvasBrowserStorage();
    expect(refused).toHaveBeenCalled();
    refused.mockRestore();
    expect(await get(epicCanvasWindowKey(ALICE_ID, "w1"), rows())).toContain(
      '"a"',
    );
    view.unmount();

    await openBrowserTab("w1", ALICE_EMAIL);

    expect(await readReleasedChatDrafts(ALICE_ID, "epic-a")).toMatchObject([
      { id: draft.id, content: draft.content },
    ]);
  });

  it("saves the screen again on focus after its rows were deleted elsewhere", async () => {
    await openBrowserTab("w1", ALICE_EMAIL);
    openTask("a");
    await drainCanvasBrowserStorage();
    await clear(rows());

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(async () => expect(await savedStrip("w1")).toContain('"a"'));
  });
});
