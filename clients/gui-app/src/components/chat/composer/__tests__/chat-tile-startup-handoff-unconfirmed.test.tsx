/**
 * Text typed before the chat's host answers, when no answer lets it be sent:
 * stored as the chat's draft when access is refused, the chat moves to a new
 * window, its message box closes or the window goes, and dropped when the
 * account changed. What is typed after the box went is kept for the chat's own
 * box. A confirmed editor stays mounted while its pane is hidden.
 * Setup: `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  address,
  answers,
  CHAT,
  chatDraftKey,
  composerLocks,
  draftStore,
  EPIC,
  keys,
  maySave,
  installChatTileStartupHandoffHooks,
  queryClient,
  savedDraft,
  savedText,
  TILE,
  tileUi,
  TooltipProvider,
  USER,
} from "./chat-tile-startup-handoff-test-support";
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import type { DesktopWindowsBridge } from "@/lib/windows/types";

// The desktop move IPC is the boundary between the source and destination
// renderers. The source still runs its real move and record-removal code.
const desktopMove = vi.hoisted(() => ({
  bridge: null as Pick<
    DesktopWindowsBridge,
    "requestOpenEpicInNewWindow"
  > | null,
}));
vi.mock("@/lib/windows/desktop-epic-ownership", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/windows/desktop-epic-ownership")
  >()),
  getDesktopEpicOwnershipBridge: () => desktopMove.bridge,
}));

installChatTileStartupHandoffHooks();

/** The restored chat's tile in its task tab, drawn as the app's shell draws it. */
async function restoredRecord(): Promise<{
  readonly recordId: string;
  readonly RestoredRecord: () => ReactNode;
}> {
  const { StableTileSurfaceHost } =
    await import("@/components/epic-canvas/surface-host/stable-tile-surface-host");
  const { publishTileSurfaceEnvironment } =
    await import("@/components/epic-canvas/surface-host/tile-surface-environment-registry");
  const { buildSyntheticTileSurfaceEnvironment } =
    await import("@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture");
  const { WindowsBridgeContext } =
    await import("@/providers/windows-bridge-context");
  const { pane } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { useTabsStore } = await import("@/stores/tabs/store");

  const { viewTabId, tileInstanceId } = TILE;
  const hostId = answers.tabHostId;
  useEpicCanvasStore.setState({
    tabsById: {
      [viewTabId]: { tabId: viewTabId, epicId: EPIC, name: "Task" },
    },
    canvasByTabId: {
      [viewTabId]: {
        root: pane("pane-1", [tileInstanceId]),
        activePaneId: "pane-1",
        tilesByInstanceId: {
          [tileInstanceId]: {
            id: CHAT,
            instanceId: tileInstanceId,
            type: "chat",
            name: "Chat",
            hostId,
          },
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [viewTabId],
    activeTabId: viewTabId,
  });
  const ref = { kind: "epic" as const, id: viewTabId };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
  const slot = buildSyntheticTileSurfaceEnvironment(tileInstanceId, {
    identity: {
      instanceId: tileInstanceId,
      tileKind: "chat",
      contentId: CHAT,
      epicId: EPIC,
      hostId,
    },
    placement: { epicId: EPIC, viewTabId, paneId: "pane-1", hostId },
  });
  publishTileSurfaceEnvironment({
    ...slot,
    services: { ...slot.services, openEpicHandle: null },
  });
  onTestFinished(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });
  return {
    recordId: `stable-tile-surface-record-${tileInstanceId}`,
    RestoredRecord: () => (
      <WindowsBridgeContext
        value={{
          bridge: null,
          hasHydrated: true,
          restoredChat: { tile: TILE, localHostId: hostId },
        }}
      >
        <StableTileSurfaceHost renderRecordBody={() => null} />
      </WindowsBridgeContext>
    ),
  };
}

describe("text typed before the chat's host answers", () => {
  it.each(["pagehide", "close", "agent chat"] as const)(
    "saves once without an editor on %s",
    async (reason) => {
      const user = userEvent.setup();
      const view = render(tileUi(TILE, false, undefined));
      expect(screen.queryByRole("textbox")).toBeNull();
      await user.keyboard("pending words");
      if (reason === "pagehide") window.dispatchEvent(new Event("pagehide"));
      if (reason === "close") keys.dropStartupKeysUnless(null);
      if (reason === "agent chat")
        view.rerender(tileUi(TILE, true, { messageInput: false }));
      expect(savedText()).toContain("pending words");
      expect(savedDraft()?.revision).toBe(1);
      expect(savedDraft()?.resetEpoch).toBe(1);
      window.dispatchEvent(new Event("pagehide"));
      expect(keys.takeStartupKeys(TILE, USER, undefined)).toBeNull();
      expect(savedDraft()?.revision).toBe(1);
      expect(answers.submitDraft).not.toHaveBeenCalled();
    },
  );

  it("becomes the chat's draft before the app is told it may quit", async () => {
    const asks: Array<(request: { requestId: string }) => void> = [];
    const answered = Promise.withResolvers<string>();
    Reflect.set(window, "runnerHost", {
      appLifecycle: {
        setUnsyncedEditsSnapshot: () => Promise.resolve(),
        onQuitRequested: () => ({ dispose: () => undefined }),
        respondToQuitRequest: () => Promise.resolve(),
        onGetFreshUnsyncedSnapshot: (ask: (typeof asks)[number]) => {
          asks.push(ask);
          return { dispose: () => undefined };
        },
        respondFreshUnsyncedSnapshot: () => {
          answered.resolve(savedText());
          return Promise.resolve();
        },
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(window, "runnerHost");
    });
    const { QuitInterceptBridge } =
      await import("@/components/layout/bridges/quit-intercept-bridge");
    const user = userEvent.setup();
    render(
      <>
        {tileUi(TILE, false, undefined)}
        <QuitInterceptBridge />
      </>,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("typed before quitting");
    expect(savedDraft()).toBeUndefined();

    act(() => {
      for (const ask of asks) ask({ requestId: "quit-1" });
    });

    expect(await answered.promise).toContain("typed before quitting");
    expect(savedDraft()?.revision).toBe(1);
  });

  it("retries an already mounted editor only after access and the original claim", async () => {
    const { protectOwnedStartupText } =
      await import("@/lib/composer/protect-owned-startup-text");
    maySave.allowed = false;
    const user = userEvent.setup();
    await user.keyboard("abc");
    const view = render(
      tileUi(TILE, true, { accessPending: true, canAct: false }),
    );
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toBe("");
    view.rerender(tileUi(TILE, true, undefined));
    expect(editor.textContent).toBe("");
    expect(keys.takeStartupKeys(TILE, USER, "other-host")).toBeNull();
    const install = () =>
      protectOwnedStartupText(
        { tile: TILE, userId: USER, hostId: answers.tabHostId },
        () => maySave.allowed,
      );
    act(() => {
      const remove = install();
      remove();
    });
    maySave.allowed = true;
    expect(keys.takeStartupKeys(TILE, USER, answers.tabHostId)).toBeNull();
    act(() => {
      onTestFinished(install());
    });
    await waitFor(() => expect(editor.textContent).toBe("abc"));
    expect(keys.takeStartupKeys(TILE, USER, answers.tabHostId)).toBeNull();
  });

  it.each(["split", "drag", "back"])(
    "keeps A through a blocked %s, then applies it once",
    async (action) => {
      await restoredRecord();
      const { useEpicCanvasStore } =
        await import("@/stores/epics/canvas/store");
      const { pane, group } =
        await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
      const { viewTabId: tab, tileInstanceId: id } = TILE;
      const canvas = () => useEpicCanvasStore.getState().canvasByTabId[tab];
      const original = canvas();
      assert(original);
      const other = {
        id: "chat-b",
        instanceId: "b",
        type: "chat" as const,
        name: "B",
        hostId: answers.tabHostId,
      };
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [tab]: {
            ...original,
            root: group("g", "horizontal", [
              pane("pane-1", [id, "b"]),
              pane("pane-2", []),
            ]),
            tilesByInstanceId: { ...original.tilesByInstanceId, b: other },
          },
        },
      });
      const before = canvas();
      let claimed = false;
      const retry = vi.fn(() => true);
      const save = vi.fn(() => retry);
      onTestFinished(
        keys.protectStartupKeys(TILE, {
          hostId: answers.tabHostId,
          userId: USER,
          canSave: () => claimed,
          save,
        }),
      );
      await userEvent.setup().keyboard("abc");
      const attempt = () => {
        const store = useEpicCanvasStore.getState();
        const args = {
          sourcePaneId: "pane-1",
          targetPaneId: "pane-2",
          tabId: "b",
        };
        if (action === "split")
          store.prepareSplitPaneWithTabFocusTarget(tab, {
            ...args,
            position: "right",
          });
        else if (action === "drag")
          store.prepareMoveActiveTabOnTabStripFocusTarget(tab, {
            ...args,
            targetIndex: 0,
          });
        else
          store.applyNestedRouteFocus(tab, {
            paneId: "pane-1",
            tileInstanceId: "b",
          });
      };
      attempt();
      expect(canvas()).toBe(before);
      expect(keys.hasStartupText(TILE)).toBe(true);
      claimed = true;
      attempt();
      expect(canvas()).toBe(before);
      attempt();
      expect(canvas()).not.toBe(before);
      expect(save.mock.calls).toEqual([["abc"]]);
      expect(retry).toHaveBeenCalledOnce();
      expect(
        keys.takeStartupKeys(
          { ...TILE, chatId: "chat-b", tileInstanceId: "b" },
          USER,
          answers.tabHostId,
        ),
      ).toBeNull();
    },
  );

  it.each(["tab", "preview", "split"])(
    "does not fall through a refused foreground %s",
    async (action) => {
      await restoredRecord();
      const { executeTileOpen } =
        await import("@/lib/canvas/tile-open/execute-tile-open");
      const { useEpicCanvasStore } =
        await import("@/stores/epics/canvas/store");
      const { SPEC_A, SPEC_B } =
        await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
      const tabId = TILE.viewTabId;
      const paneId = "pane-1";
      const canvas = () => useEpicCanvasStore.getState().canvasByTabId[tabId];
      let claimed = false;
      const retry = vi.fn(() => true);
      const save = vi.fn(() => retry);
      onTestFinished(
        keys.protectStartupKeys(TILE, {
          hostId: answers.tabHostId,
          userId: USER,
          canSave: () => claimed,
          save,
        }),
      );
      await userEvent.setup().keyboard("abc");
      const routed = vi.fn();
      const attempt = (background: boolean) =>
        executeTileOpen({
          plan: background
            ? {
                kind: "open-in-pane",
                tabId,
                paneId,
                mode: "background",
                index: null,
              }
            : foreground(),
          node: background ? SPEC_A : SPEC_B,
          source: "direct_ui",
          store: useEpicCanvasStore.getState(),
          navigateNested: (_epicId, _tabId, prepare) => {
            const target = prepare();
            if (target) routed(target);
            return target;
          },
          epicId: EPIC,
          pipOrigin: "manual",
          provenance: "user",
          adoptHtmlVersion: false,
        });
      function foreground() {
        if (action === "split")
          return {
            kind: "split",
            tabId,
            paneId,
            edge: "right",
            mode: "permanent",
          } as const;
        return {
          kind: "open-in-pane",
          tabId,
          paneId,
          mode: action === "preview" ? "preview" : "permanent",
          index: null,
        } as const;
      }
      attempt(true);
      const before = canvas();
      assert(before);
      expect(Object.keys(before.tilesByInstanceId)).toHaveLength(2);
      expect(attempt(false)).toBeNull();
      expect(canvas()).toBe(before);
      expect(keys.hasStartupText(TILE)).toBe(true);
      claimed = true;
      expect(attempt(false)).toBeNull();
      expect(canvas()).toBe(before);
      expect(routed).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
      expect(attempt(false)).not.toBeNull();
      expect(routed).toHaveBeenCalledOnce();
      expect(save.mock.calls).toEqual([["abc"]]);
      expect(retry).toHaveBeenCalledOnce();
    },
  );

  it("retains the original draft until a refused navigation save is accepted exactly once", async () => {
    let claimed = false;
    const retry = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const save = vi.fn(() => retry);
    onTestFinished(
      keys.protectStartupKeys(TILE, {
        hostId: answers.tabHostId,
        userId: USER,
        canSave: () => claimed,
        save,
      }),
    );
    await userEvent.setup().keyboard("abc");
    const leave = () =>
      keys.mayLeaveStartupTile(
        TILE.viewTabId,
        (id) => id === TILE.tileInstanceId,
      );
    expect(leave()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(keys.hasStartupText(TILE)).toBe(true);
    claimed = true;
    expect(leave()).toBe(false);
    expect(keys.hasStartupText(TILE)).toBe(false);
    expect(leave()).toBe(false);
    expect(leave()).toBe(true);
    expect(save.mock.calls).toEqual([["abc"]]);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("requires the interrupted edit to be acknowledged before a later move", async () => {
    const retry = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const save = vi.fn(() => retry);
    onTestFinished(
      keys.protectStartupKeys(TILE, {
        hostId: answers.tabHostId,
        userId: USER,
        canSave: () => true,
        save,
      }),
    );
    await userEvent.setup().keyboard("abc");
    keys.dropStartupKeysUnless(null);
    expect(save.mock.calls).toEqual([["abc"]]);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(retry).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps a refused editor delivery pending until main accepts the exact edit", async () => {
    const port = await import("@/lib/persist/landing-sends-port");
    const desktop = vi.spyOn(port, "desktopLandingSends").mockReturnValue(true);
    onTestFinished(() => {
      desktop.mockRestore();
    });
    await userEvent.setup().keyboard("abc");
    render(tileUi(TILE, true, undefined));
    await waitFor(() => expect(savedText()).toContain("abc"));
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    const current = savedDraft();
    assert(current);
    await act(() =>
      draftStore.useComposerDraftStore.setState({
        drafts: {
          [chatDraftKey(address)]: { ...current, draftEditId: "accepted-edit" },
        },
      }),
    );
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(savedDraft()?.revision).toBe(current.revision);
  });

  it.each(["first and second", "corrected"])(
    "allows a move once main accepts %s in the same interrupted draft",
    async (words) => {
      const port = await import("@/lib/persist/landing-sends-port");
      const desktop = vi
        .spyOn(port, "desktopLandingSends")
        .mockReturnValue(true);
      onTestFinished(() => {
        desktop.mockRestore();
      });
      await userEvent.setup().keyboard("first");
      keys.dropStartupKeysUnless(null);
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
      const store = draftStore.useComposerDraftStore;
      store.getState().setSnapshot(
        address,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: words }],
            },
          ],
        },
        null,
      );
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
      const current = savedDraft();
      assert(current);
      store.setState({
        drafts: {
          [chatDraftKey(address)]: { ...current, draftEditId: "accepted-edit" },
        },
      });
      expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
      expect(savedText()).toContain(words);
    },
  );

  it("cannot acknowledge a rejected interruption with a newer draft", async () => {
    const port = await import("@/lib/persist/landing-sends-port");
    const desktop = vi.spyOn(port, "desktopLandingSends").mockReturnValue(true);
    onTestFinished(() => {
      desktop.mockRestore();
    });
    await userEvent.setup().keyboard("first");
    keys.dropStartupKeysUnless(null);
    expect(savedText()).toContain("first");
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    draftStore.useComposerDraftStore.getState().replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "another edit" }],
          },
        ],
      },
      null,
    );
    answers.authoredEdits = [];
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(answers.authoredEdits).toEqual([]);
    expect(savedText()).toContain("another edit");
  });

  it("keeps the prefix when a move precedes the desktop claim and saves it only once on retry", async () => {
    maySave.allowed = false;
    const user = userEvent.setup();
    await user.keyboard("first");
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(false);
    expect(savedDraft()).toBeUndefined();
    await user.keyboard(" second");
    maySave.allowed = true;
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(keys.saveStartupKeysBeforeMove(TILE.viewTabId)).toBe(true);
    expect(savedText()).toContain("first second");
    expect(savedDraft()?.revision).toBe(1);
  });

  it("does not save an unclaimed draft or pass words to a same-id reopen", async () => {
    maySave.allowed = false;
    await userEvent.setup().keyboard("private");
    keys.dropStartupKeysUnless(null);
    maySave.allowed = true;
    keys.bindStartupKeysToChat(TILE);
    expect(keys.takeStartupKeys(TILE, USER, undefined)).toBeNull();
    expect(savedDraft()).toBeUndefined();
  });

  it("drops the prefix on account change", async () => {
    await userEvent.setup().keyboard("private");
    keys.bindStartupKeysToAccount("other");
    window.dispatchEvent(new Event("pagehide"));
    expect(savedDraft()).toBeUndefined();
  });

  it("keeps typing through a read-only copy until the editor arrives", async () => {
    const user = userEvent.setup();
    const view = render(tileUi(TILE, false, undefined));
    await user.keyboard("abc");
    view.rerender(tileUi(TILE, true, { isCopy: true, messageInput: false }));
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("def");
    view.rerender(tileUi(TILE, true, undefined));
    expect((await screen.findByRole("textbox")).textContent).toBe("abcdef");
    window.dispatchEvent(new Event("pagehide"));
    expect(savedText()).toContain("abcdef");
    expect(answers.authoredEdits).toEqual([address]);
  });

  it("moves a pending chat immediately, releases the source record and opens on what was typed", async () => {
    const { useEpicOpenInNewWindowFlow } =
      await import("@/components/layout/hooks/use-epic-open-in-new-window");
    const { recordId, RestoredRecord } = await restoredRecord();
    const requestMove = vi
      .fn<DesktopWindowsBridge["requestOpenEpicInNewWindow"]>()
      .mockResolvedValue({ result: "moved", windowId: "destination" });
    desktopMove.bridge = { requestOpenEpicInNewWindow: requestMove };
    onTestFinished(() => {
      desktopMove.bridge = null;
    });

    const savedContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "saved draft" }] },
      ],
    };
    const store = draftStore.useComposerDraftStore;
    store.getState().setSnapshot(address, savedContent, null);

    function SourceWindow() {
      const { requestOpenInNewWindow } = useEpicOpenInNewWindowFlow();
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <button
              type="button"
              onClick={() =>
                requestOpenInNewWindow({
                  epicId: EPIC,
                  tabId: TILE.viewTabId,
                  title: "Task",
                })
              }
            >
              Open in New Window
            </button>
            <RestoredRecord />
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    const user = userEvent.setup();
    const router = createRouter({
      routeTree: createRootRoute({
        component: SourceWindow,
        notFoundComponent: () => null,
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const source = render(<RouterProvider router={router} />);
    await screen.findByTestId(recordId);
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.keyboard("old window only");
    const typed = "saved draftold window only";
    await user.click(
      screen.getByRole("button", { name: "Open in New Window" }),
    );
    await waitFor(() => expect(screen.queryByTestId(recordId)).toBeNull());
    expect(requestMove.mock.calls).toEqual([[EPIC, "Task", TILE.viewTabId]]);
    expect(savedText()).toContain(typed);
    await composerLocks.idle();

    // Model a fresh renderer reading the saved record at startup. The source
    // stays mounted so the removal above cannot be caused by this new editor.
    const { storage } = store.persist.getOptions();
    assert(storage !== undefined);
    store.persist.setOptions({
      storage: { ...storage, setItem: () => undefined },
    });
    try {
      store.setState(store.getInitialState(), true);
    } finally {
      store.persist.setOptions({ storage });
    }
    await store.persist.rehydrate();
    const destination = render(tileUi(TILE, true, undefined));
    expect((await destination.findByRole("textbox")).textContent).toBe(typed);
    expect(source.queryByTestId(recordId)).toBeNull();
  });
});
