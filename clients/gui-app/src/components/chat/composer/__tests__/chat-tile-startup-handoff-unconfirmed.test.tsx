/**
 * Text typed before the chat's host answers: discarded when access is refused,
 * not carried into a new window or out of an owned agent chat whose message
 * box closes, and kept mounted while its confirmed pane is hidden. Setup:
 * `chat-tile-startup-handoff-test-support.tsx`.
 */
import {
  address,
  answers,
  CHAT,
  ChatLowerDock,
  draftStore,
  EPIC,
  harnessRow,
  installChatTileStartupHandoffHooks,
  queryClient,
  RESTORED_BINDING,
  RestoredChatComposerOwner,
  restoredPlacementAtPresentation,
  restoredPlacementUi,
  savedDraft,
  setCommittedSettings,
  surfaceProps,
  Surfaces,
  TILE,
  TileContext,
  tileUi,
  TooltipProvider,
  USER,
} from "./chat-tile-startup-handoff-test-support";
import { use, useLayoutEffect, type ReactNode } from "react";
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

describe("text typed before the chat's host answers", () => {
  it("keeps the pending dock measurable and one gated editor until the live slot is accepted", async () => {
    const { RestoredComposerContext } =
      await import("../restored-chat-composer-context");
    const { RestoredChatComposerSnapshot } =
      await import("../restored-chat-composer");
    answers.showToolbar = true;
    const measuredHeights: number[] = [];
    function DockMeasurementProbe(): null {
      const owner = use(RestoredComposerContext);
      useLayoutEffect(() => {
        if (owner?.dock === null || owner?.dock === undefined) return;
        Object.defineProperty(owner.dock, "offsetHeight", {
          configurable: true,
          value: 56,
        });
        measuredHeights.push(owner.dock.offsetHeight);
      }, [owner]);
      return null;
    }
    function pendingUi(livePresented: boolean): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <RestoredChatComposerOwner
              binding={RESTORED_BINDING}
              showPending
              liveRouteMatches
              livePresented={livePresented}
              maySettle
              liveReadOnly={false}
              composing={false}
            >
              <DockMeasurementProbe />
              <RestoredChatComposerSnapshot tile={TILE} verdict="pending" />
              <ChatLowerDock tile={TILE} onElement={() => undefined}>
                <TileContext value={TILE}>
                  <Surfaces
                    {...surfaceProps(false, {
                      restoredDraft: { mayEdit: () => true },
                    })}
                  />
                </TileContext>
              </ChatLowerDock>
            </RestoredChatComposerOwner>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    const view = render(pendingUi(false));
    const editor = await screen.findByRole("textbox");
    const dock = view.container.querySelector(
      `[data-restored-chat-composer="${CHAT}"]`,
    );
    expect(dock).not.toBeNull();
    expect(measuredHeights).toContain(56);
    expect(screen.queryByTestId("live-lower-row")).toBeNull();
    expect(screen.getAllByRole("textbox")).toEqual([editor]);
    expect(answers.submit?.sendDisabled).toBe(true);
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.disabled).toBe(true);
    await userEvent.setup().click(send);
    expect(answers.submitDraft).not.toHaveBeenCalled();

    view.rerender(pendingUi(true));
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(screen.getAllByRole("textbox")).toEqual([editor]);
    expect(screen.getByTestId("live-lower-row")).not.toBeNull();
    expect(answers.submit?.sendDisabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled,
    ).toBe(true);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("discards window-local input when access is refused", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("unsent after refusal");
    expect(editor.textContent).toContain("unsent after refusal");

    view.rerender(restoredPlacementUi("refused", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedDraft()).toBeUndefined();
    expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("moves a pending chat immediately, releases the source record and opens on the saved draft", async () => {
    const { useEpicOpenInNewWindowFlow } =
      await import("@/components/layout/hooks/use-epic-open-in-new-window");
    const { StableTileSurfaceHost } =
      await import("@/components/epic-canvas/surface-host/stable-tile-surface-host");
    const { publishTileSurfaceEnvironment } =
      await import("@/components/epic-canvas/surface-host/tile-surface-environment-registry");
    const { buildSyntheticTileSurfaceEnvironment } =
      await import("@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture");
    const { SelectedRestoredChatDraftContext } =
      await import("@/lib/composer/restored-chat-draft");
    const { WindowsBridgeContext } =
      await import("@/providers/windows-bridge-context");
    const { pane } =
      await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const { useTabsStore } = await import("@/stores/tabs/store");

    const { viewTabId, tileInstanceId } = TILE;
    const hostId = RESTORED_BINDING.hostId;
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

    const requestMove = vi
      .fn<DesktopWindowsBridge["requestOpenEpicInNewWindow"]>()
      .mockResolvedValue({ result: "moved", windowId: "destination" });
    desktopMove.bridge = { requestOpenEpicInNewWindow: requestMove };
    onTestFinished(() => {
      desktopMove.bridge = null;
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      useTabsStore.setState(useTabsStore.getInitialState(), true);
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
                  tabId: viewTabId,
                  title: "Task",
                })
              }
            >
              Open in New Window
            </button>
            <WindowsBridgeContext
              value={{
                bridge: null,
                hasHydrated: true,
                restoredChat: { tile: TILE, localHostId: hostId },
              }}
            >
              <SelectedRestoredChatDraftContext value={RESTORED_BINDING}>
                <StableTileSurfaceHost renderRecordBody={() => null} />
              </SelectedRestoredChatDraftContext>
            </WindowsBridgeContext>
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
    const original = await screen.findByRole("textbox");
    const recordId = `stable-tile-surface-record-${tileInstanceId}`;
    expect(screen.getByTestId(recordId).contains(original)).toBe(true);
    expect(original.textContent).toBe("saved draft");
    await user.click(original);
    await user.keyboard("old window only");
    expect(original.textContent).toContain("old window only");

    await user.click(
      screen.getByRole("button", { name: "Open in New Window" }),
    );
    await waitFor(() => expect(screen.queryByTestId(recordId)).toBeNull());
    expect(requestMove.mock.calls).toEqual([[EPIC, "Task", viewTabId]]);
    expect(original.isConnected).toBe(false);
    expect(draftStore.readStoredComposerDraftContent(address)).toEqual(
      savedContent,
    );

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
    expect(savedDraft()?.content).toEqual(savedContent);
    const destination = render(restoredPlacementUi("pending", false, null));
    expect((await destination.findByRole("textbox")).textContent).toBe(
      "saved draft",
    );
    expect(source.queryByTestId(recordId)).toBeNull();
  });

  it("keeps a confirmed editor and lower row mounted while its pane is hidden", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", true, null));
    const editor = await screen.findByRole("textbox");
    await user.click(editor);
    await user.keyboard("confirmed draft");
    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    const row = screen.getByTestId("live-lower-row");

    view.rerender(
      restoredPlacementAtPresentation("writable", true, null, false),
    );
    expect(editor.isConnected).toBe(true);
    expect(row.isConnected).toBe(true);
    expect(editor.closest("[inert]")).not.toBeNull();

    view.rerender(restoredPlacementUi("writable", true, null));
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(screen.getByTestId("live-lower-row")).toBe(row);
    expect(editor.textContent).toContain("confirmed draft");
  });

  it("keeps the confirmed restored editor's ordinary Send presentation under a host-read-only hold", async () => {
    const { RestoredComposerContext } =
      await import("../restored-chat-composer-context");
    answers.showToolbar = true;
    answers.harnesses = [harnessRow("claude", {})];
    setCommittedSettings({
      ultracode: false,
      harnessId: "claude",
      model: "sonnet",
      permissionMode: "full_access",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    });
    const user = userEvent.setup();
    function ConfirmRestoredDraft(): null {
      const owner = use(RestoredComposerContext);
      useLayoutEffect(() => owner?.settle(true), [owner]);
      return null;
    }
    function confirmedOwnerUi(options: {
      readonly readOnly: boolean;
      readonly composing: boolean;
      readonly presented: boolean;
    }): ReactNode {
      const inert =
        !options.presented || (options.readOnly && !options.composing);
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <div inert={inert} data-testid="hosted-record">
              <RestoredChatComposerOwner
                binding={RESTORED_BINDING}
                showPending
                liveRouteMatches
                livePresented={options.presented}
                maySettle
                liveReadOnly={options.readOnly}
                composing={options.composing}
              >
                <ConfirmRestoredDraft />
                <ChatLowerDock tile={TILE} onElement={() => undefined}>
                  <TileContext value={TILE}>
                    <Surfaces
                      {...surfaceProps(true, {
                        restoredDraft: { mayEdit: () => true },
                      })}
                    />
                  </TileContext>
                </ChatLowerDock>
              </RestoredChatComposerOwner>
            </div>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    const view = render(
      confirmedOwnerUi({ readOnly: false, composing: false, presented: true }),
    );
    const editor = await screen.findByRole("textbox");
    const send = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
    await user.click(editor);
    await user.keyboard("confirmed text");
    expect(send().disabled).toBe(false);
    expect(answers.submit?.sendDisabled).toBe(false);
    expect(editor.textContent).toContain("confirmed text");

    view.rerender(
      confirmedOwnerUi({ readOnly: true, composing: false, presented: true }),
    );
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.closest("[inert]")).not.toBeNull();
    expect(send().disabled).toBe(false);
    expect(answers.submit?.sendDisabled).toBe(true);

    view.rerender(
      confirmedOwnerUi({ readOnly: false, composing: false, presented: true }),
    );
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.closest("[inert]")).toBeNull();
    expect(send().disabled).toBe(false);
    expect(answers.submit?.sendDisabled).toBe(false);
    expect(editor.textContent).toContain("confirmed text");

    // The IME exemption removes inert, so the explicit send gate must remain.
    view.rerender(
      confirmedOwnerUi({ readOnly: true, composing: true, presented: true }),
    );
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.closest("[inert]")).toBeNull();
    expect(send().disabled).toBe(true);
    expect(answers.submit?.sendDisabled).toBe(true);

    // A hidden record stays inert even while composition exempts its inner
    // read-only boundary, and its composer keeps the explicit send gate.
    view.rerender(
      confirmedOwnerUi({ readOnly: true, composing: true, presented: false }),
    );
    expect(editor.isConnected).toBe(true);
    expect(editor.closest("[inert]")).not.toBeNull();
    expect(answers.submit?.sendDisabled).toBe(true);
    expect(answers.submitDraft).not.toHaveBeenCalled();
    view.unmount();

    // An ordinary hosted tile is inert under the same host hold, while its
    // original Send prop stays false.
    render(<div inert>{tileUi(TILE, true, undefined)}</div>);
    const ordinaryEditor = await screen.findByRole("textbox");
    expect(ordinaryEditor.closest("[inert]")).not.toBeNull();
    expect(send().disabled).toBe(false);
    expect(answers.submit?.sendDisabled).toBe(false);
  });

  it("discards pre-verdict input in an owned agent chat when its message box closes", async () => {
    const { createLegacyChatSessionHarness, emitLegacySnapshot } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const { RestoredChatLiveVerdict } =
      await import("../restored-chat-composer");
    const identity = {
      epicId: EPIC,
      chatId: CHAT,
      hostId: RESTORED_BINDING.hostId,
      snapshotHostId: RESTORED_BINDING.hostId,
      userId: USER,
    };
    const chat = createLegacyChatSessionHarness(identity);
    const handle = { ...chat.handle, servingHostId: RESTORED_BINDING.hostId };
    function agentSurface(snapshotLoaded: boolean): ReactNode {
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={0}>
            <RestoredChatComposerOwner
              binding={RESTORED_BINDING}
              showPending
              liveRouteMatches
              livePresented
              maySettle
              liveReadOnly={false}
              composing={false}
            >
              <RestoredChatLiveVerdict
                tile={TILE}
                hostId={RESTORED_BINDING.hostId}
                handle={handle}
                isCopy={false}
                readOnlyReason={null}
                messageInput={false}
              />
              <ChatLowerDock tile={TILE} onElement={() => undefined}>
                <TileContext value={TILE}>
                  <Surfaces
                    {...surfaceProps(snapshotLoaded, { messageInput: false })}
                  />
                </TileContext>
              </ChatLowerDock>
            </RestoredChatComposerOwner>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    try {
      const user = userEvent.setup();
      const view = render(agentSurface(false));
      const editor = await screen.findByRole("textbox");
      await user.click(editor);
      await user.keyboard("unsent agent draft");
      expect(editor.textContent).toContain("unsent agent draft");
      expect(savedDraft()).toBeUndefined();

      act(() =>
        emitLegacySnapshot(chat.callbacks(), identity, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        }),
      );
      view.rerender(agentSurface(true));

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(
        screen.getByText(
          "Workers take their work from their bot. Message the bot instead.",
        ),
      ).toBeTruthy();
      expect(savedDraft()).toBeUndefined();
      expect(draftStore.collectComposerDirtyWrites()).toEqual([]);
      expect(answers.authoredEdits).toEqual([]);
    } finally {
      chat.handle.dispose();
    }
  });
});
