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
  ChatLowerDock,
  clearSeenKeys,
  composerLocks,
  composerText,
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
  savedText,
  seen,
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
import {
  act,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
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
        <SelectedRestoredChatDraftContext value={RESTORED_BINDING}>
          <StableTileSurfaceHost renderRecordBody={() => null} />
        </SelectedRestoredChatDraftContext>
      </WindowsBridgeContext>
    ),
  };
}

describe("text typed before the chat's host answers", () => {
  it("becomes the chat's draft when access is refused", async () => {
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    const editor = await screen.findByRole("textbox");

    await user.click(editor);
    await user.keyboard("unsent after refusal");
    expect(savedDraft()).toBeUndefined();

    view.rerender(restoredPlacementUi("refused", false, null));

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(savedText()).toContain("unsent after refusal");
    expect(answers.authoredEdits).toEqual([address]);
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it("becomes the chat's draft when the window goes", async () => {
    const user = userEvent.setup();
    render(restoredPlacementUi("pending", false, null));
    await user.click(await screen.findByRole("textbox"));
    await user.keyboard("typed before quitting");
    expect(savedDraft()).toBeUndefined();

    window.dispatchEvent(new Event("pagehide"));

    expect(savedText()).toContain("typed before quitting");
    expect(answers.authoredEdits).toEqual([address]);
  });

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
        {restoredPlacementUi("pending", false, null)}
        <QuitInterceptBridge />
      </>,
    );
    await user.click(await screen.findByRole("textbox"));
    await user.keyboard("typed before quitting");
    expect(savedDraft()).toBeUndefined();

    act(() => {
      for (const ask of asks) ask({ requestId: "quit-1" });
    });

    expect(await answered.promise).toContain("typed before quitting");
    expect(answers.authoredEdits).toEqual([address]);
  });

  it("is dropped when the account changed before the chat answered", async () => {
    const mayKeep = vi.spyOn(RESTORED_BINDING, "mayKeep");
    onTestFinished(() => mayKeep.mockRestore());
    const user = userEvent.setup();
    const view = render(restoredPlacementUi("pending", false, null));
    await user.click(await screen.findByRole("textbox"));
    await user.keyboard("another account's words");
    mayKeep.mockReturnValue(false);

    view.unmount();

    expect(savedDraft()).toBeUndefined();
    expect(answers.authoredEdits).toEqual([]);
  });

  it("goes on in the chat's own box after the chat's published copy took this box's place", async () => {
    const { reportChatRemoteDeletionState } =
      await import("@/components/epic-canvas/surface-host/remote-deleted-chat-registry");
    const { recordId, RestoredRecord } = await restoredRecord();
    onTestFinished(() => {
      reportChatRemoteDeletionState(TILE.tileInstanceId, false);
    });
    const user = userEvent.setup();
    const view = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <RestoredRecord />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("textbox"));
    await user.keyboard("abcdefghijklmnopq");
    expect(savedDraft()).toBeUndefined();

    act(() => {
      reportChatRemoteDeletionState(TILE.tileInstanceId, true);
    });
    expect(screen.queryByTestId(recordId)).toBeNull();
    expect(savedText()).toContain("abcdefghijklmnopq");
    await user.keyboard("rstuvwxyz");

    view.rerender(tileUi(TILE, true, undefined));
    await waitFor(() =>
      expect(composerText()).toBe("abcdefghijklmnopqrstuvwxyz"),
    );
    expect(savedText()).toContain("abcdefghijklmnopqrstuvwxyz");
    expect(answers.submitDraft).not.toHaveBeenCalled();
  });

  it.each<{
    readonly when: string;
    readonly boxGoes: (
      view: RenderResult,
      user: UserEvent,
    ) => void | Promise<void>;
  }>([
    {
      when: "the chat refused messages",
      boxGoes: (view) => {
        view.rerender(restoredPlacementUi("refused", false, null));
      },
    },
    {
      when: "the chat had already taken the box over",
      boxGoes: (view) => {
        view.rerender(restoredPlacementUi("writable", true, null));
        view.unmount();
      },
    },
    {
      when: "the person had left the box",
      boxGoes: async (view, user) => {
        await user.click(document.body);
        view.unmount();
      },
    },
    {
      when: "the window shows something else",
      boxGoes: (view) => {
        const mayEdit = vi.spyOn(RESTORED_BINDING, "mayEdit");
        onTestFinished(() => mayEdit.mockRestore());
        mayEdit.mockReturnValue(false);
        view.unmount();
      },
    },
  ])(
    "leaves what is typed after the box went to the app when $when",
    async ({ boxGoes }) => {
      const user = userEvent.setup();
      const view = render(restoredPlacementUi("pending", false, null));
      await user.click(await screen.findByRole("textbox"));
      await user.keyboard("typed");

      await boxGoes(view, user);
      expect(screen.queryByRole("textbox")).toBeNull();
      clearSeenKeys();
      await user.keyboard("x");

      expect(seen.map((event) => event.key)).toEqual(["x"]);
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
    expect(screen.getByTestId(recordId).contains(original)).toBe(true);
    expect(original.textContent).toBe("saved draft");
    await user.click(original);
    await user.keyboard("old window only");
    const typed = original.textContent;
    expect(typed).toContain("old window only");
    expect(typed).toContain("saved draft");

    await user.click(
      screen.getByRole("button", { name: "Open in New Window" }),
    );
    await waitFor(() => expect(screen.queryByTestId(recordId)).toBeNull());
    expect(requestMove.mock.calls).toEqual([[EPIC, "Task", TILE.viewTabId]]);
    expect(original.isConnected).toBe(false);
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
    const destination = render(restoredPlacementUi("pending", false, null));
    expect((await destination.findByRole("textbox")).textContent).toBe(typed);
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

  it("becomes the draft of an owned agent chat when its message box closes", async () => {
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
                draftHostId={handle.servingHostId}
                droppedChatBox={null}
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
      expect(savedText()).toContain("unsent agent draft");
      expect(answers.authoredEdits).toEqual([address]);
    } finally {
      chat.handle.dispose();
    }
  });
});
