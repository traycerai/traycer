import {
  address,
  answers,
  CHAT,
  composerLocks,
  draftStore,
  EPIC,
  keys,
  installChatTileStartupHandoffHooks,
  queryClient,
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
import { render, screen, waitFor } from "@testing-library/react";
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

// As with the composer, transform the restored window before the per-test
// reset. Each attempt still imports its own stores and startup key keeper.
await import("@/components/epic-canvas/surface-host/stable-tile-surface-host");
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

describe("navigation with a pending chat draft", () => {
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
      await userEvent.setup({ delay: null }).keyboard("abc");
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
      await userEvent.setup({ delay: null }).keyboard("abc");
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

    const user = userEvent.setup({ delay: null });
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
