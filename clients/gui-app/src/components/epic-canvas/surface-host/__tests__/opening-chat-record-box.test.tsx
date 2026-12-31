/**
 * The message box of a new task's opening record (`OpeningChatRecordDock`)
 * starts from the text and caret the Send holds for its task, and writes each
 * edit and caret move back to that memory, which a box that mounts again, or a
 * task moved to new ids, reads. Setup: `chat-tile-startup-handoff-test-support`.
 */
import type { TileSurfaceEnvironment } from "../tile-surface-environment-registry";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  installChatTileStartupHandoffHooks,
  answers,
  queryClient,
  TILE,
  Surfaces,
  TileContext,
  surfaceProps,
  TooltipProvider,
} from "@/components/chat/composer/__tests__/chat-tile-startup-handoff-test-support";

installChatTileStartupHandoffHooks();

const phone = vi.hoisted(() => ({ active: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (original) => ({
  ...(await original<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phone.active,
}));

// The box's folder controls read the host; they are no part of what is held.
vi.mock(
  "@/components/epic-canvas/renderers/chat-tile-opening-body",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/chat-tile-opening-body")
    >()),
    OpeningWorkspaceControls: () => null,
  }),
);

/** A Send of a new task under way, with the box's text and caret as the Send holds them. */
async function pendingTask(
  text: string,
  caret: number,
  retry: "refused" | "edited" | null,
) {
  const { PendingTask, holdPendingTaskSelection, holdPendingTaskText } =
    await import("@/stores/home/pending-task");
  const fixture = await import("@/stores/home/__tests__/sending-draft-fixture");
  const { registerInitialChatHandoff } =
    await import("@/stores/epics/initial-chat-handoff-store");
  const content = fixture.textDocument("hello");
  const draftId = `draft-${crypto.randomUUID()}`;
  const pending = new PendingTask(draftId, () => {
    // The box is not given back in these cases.
  });
  const base = fixture.sendingBeginInput(content);
  // The press saves its record as the Send does, which also opens the task.
  const { currentLandingDeadline } =
    await import("@/lib/composer/phone-stop-hold");
  const start = () =>
    expect(
      pending.begin({
        ...base,
        stopDeadline: currentLandingDeadline(),
        saveHandoff: (ids) =>
          registerInitialChatHandoff({
            hostId: fixture.SENDING_HOST_ID,
            userId: fixture.SENDING_USER_ID,
            epicId: ids.epicId,
            chatId: ids.chatId,
            content,
            settings: base.launch.settings,
            worktreeIntent: null,
            placement: null,
            opensNewTask: true,
            messageId: ids.messageId,
            clientActionId: ids.clientActionId,
            createdAt: 1,
            unsent: true,
          }),
      }),
    ).toBe(true);
  const { ComposerSendButton } =
    await import("@/components/home/composer/composer-send-button");
  if (phone.active) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }
  const landing = render(
    <TooltipProvider>
      <ComposerSendButton
        canSubmit
        attachmentPending={false}
        activeTurnStatus={null}
        stopDisabled={false}
        onStopTurn={null}
        disabledHint={null}
        onSubmit={start}
      />
    </TooltipProvider>,
  );
  const send = screen.getByRole("button", { name: "Send" });
  fireEvent.pointerDown(send);
  fireEvent.click(send, { detail: 1 });
  if (retry) {
    const { taskReservationsSnapshot } =
      await import("@/stores/home/pending-task");
    const first = taskReservationsSnapshot().get(draftId);
    if (!first) throw new Error("Expected the first reservation");
    const sent = {
      ...fixture.sendingAttempt(draftId, content),
      createStarted: true,
    };
    pending.attach(sent, base.hostId);
    pending.request(sent, fixture.CREATE_REQUEST, base.launch, () =>
      Promise.resolve("absent"),
    );
    if (retry === "refused") pending.madeNothing(sent);
    pending.finish(sent);
    vi.advanceTimersByTime(400);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(taskReservationsSnapshot().get(draftId)?.chatId).toBe(first.chatId);
    if (retry === "edited") {
      const attempt = fixture.sendingAttempt(draftId, content);
      pending.attach(attempt, base.hostId);
      vi.advanceTimersByTime(100);
      await expect(
        pending.reconcile(attempt, {
          ...base.launch,
          settings: { ...base.launch.settings, model: "another-model" },
        }),
      ).resolves.toBe(true);
      expect(taskReservationsSnapshot().get(draftId)?.chatId).not.toBe(
        first.chatId,
      );
    }
  }
  landing.unmount();
  if (phone.active)
    act(() => {
      vi.advanceTimersByTime(retry === "edited" ? 100 : 200);
    });
  const reservation = (
    await import("@/stores/home/pending-task")
  ).taskReservationsSnapshot();
  const ids = reservation.get(draftId);
  if (ids === undefined) throw new Error("Expected this draft reservation");
  if (text) holdPendingTaskText(ids.epicId, fixture.textDocument(text));
  holdPendingTaskSelection(ids.epicId, { from: caret, to: caret });
  return {
    ids,
    hostId: fixture.SENDING_HOST_ID,
    userId: fixture.SENDING_USER_ID,
  };
}

async function establishingSlot(
  ids: {
    readonly epicId: string;
    readonly chatId: string;
    readonly tabId: string;
  },
  hostId: string,
) {
  const { TileSurfaceSlot } = await import("../tile-surface-slot");
  const {
    getTileSurfaceEnvironment,
    resetTileSurfaceEnvironmentRegistryForTesting,
  } = await import("../tile-surface-environment-registry");
  const { EpicSessionPresentationContext } =
    await import("@/lib/registries/epic-session-registry");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { useTabsStore } = await import("@/stores/tabs/store");
  const { pane } =
    await import("@/stores/epics/canvas/__tests__/canvas-test-fixtures");
  const { epicId, chatId, tabId } = ids;
  const node = {
    id: chatId,
    instanceId: TILE.tileInstanceId,
    type: "chat" as const,
    name: "Chat",
    hostId,
  };
  const previousCanvas = useEpicCanvasStore.getState();
  const previousTabs = useTabsStore.getState();
  onTestFinished(() => {
    useTabsStore.setState(previousTabs, true);
    useEpicCanvasStore.setState(previousCanvas, true);
    resetTileSurfaceEnvironmentRegistryForTesting();
  });
  useEpicCanvasStore.setState({
    canvasByTabId: {
      [tabId]: {
        root: pane("p1", [node.instanceId]),
        activePaneId: "p1",
        tilesByInstanceId: { [node.instanceId]: node },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [tabId],
    activeTabId: tabId,
  });
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    items: [{ kind: "tab", id: "tab:epic:" + tabId, ref }],
    activeItemId: "tab:epic:" + tabId,
    stripOrder: [ref],
  });
  render(
    <EpicSessionPresentationContext
      value={{
        kind: "establishing",
        targetHostId: hostId,
        originalHostId: null,
        retry: vi.fn(),
        openOnOriginalHost: vi.fn(),
      }}
    >
      <TileSurfaceSlot
        node={node}
        epicId={epicId}
        paneId="p1"
        viewTabId={tabId}
        tabSelected
        canvasPaneActive
      />
    </EpicSessionPresentationContext>,
  );
  const environment = getTileSurfaceEnvironment(node.instanceId);
  if (!environment) throw new Error("Missing opening environment");
  expect(environment.services.openEpicHandle).toBeNull();
  return environment;
}

async function showTask(task: {
  readonly environment?: TileSurfaceEnvironment;
  readonly ids: { readonly epicId: string; readonly chatId: string };
  readonly userId: string;
  readonly hostId: string;
}) {
  const { OpeningChatRecordDock } =
    await import("@/components/epic-canvas/surface-host/opening-chat-record");
  const { ThemeProvider } = await import("@/providers/theme-provider");
  const tile = {
    ...TILE,
    viewTabId: task.environment?.placement.viewTabId ?? TILE.viewTabId,
    epicId: task.ids.epicId,
    chatId: task.ids.chatId,
  };
  let environment = task.environment ?? null;
  const tree = (children: React.ReactNode) => (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider delayDuration={0}>
          <OpeningChatRecordDock
            opening={{
              chat: {
                userId: task.userId,
                hostId: task.hostId,
                epicId: task.ids.epicId,
                chatId: task.ids.chatId,
              },
              tile,
            }}
            environment={environment}
            presented
            focused
            composing={false}
          >
            {children}
          </OpeningChatRecordDock>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
  const view = render(tree(null));
  const takeover = (
    onStopTurn: () => string | null,
    phase: "establishing" | "failed" | "ready" | "preparing",
  ) => {
    if (environment)
      environment = {
        ...environment,
        presentation: {
          ...environment.presentation,
          readOnly: phase === "failed" || phase === "establishing",
          establishing: phase === "establishing",
        },
      };
    const previous = answers.tabHostId;
    answers.tabHostId = task.hostId;
    onTestFinished(() => {
      answers.tabHostId = previous;
    });
    const props = surfaceProps(true, undefined);
    view.rerender(
      tree(
        <TileContext value={tile}>
          <Surfaces
            {...props}
            epicId={tile.epicId}
            chatId={tile.chatId}
            viewTabId={tile.viewTabId}
            composer={{
              ...props.composer,
              currentEpicId: tile.epicId,
              nodeId: tile.chatId,
            }}
            turn={{
              ...props.turn,
              openingStop: phase === "preparing" ? () => null : null,
              activeTurnStatus: "running",
              stopDisabled: false,
              onStopTurn,
            }}
          />
        </TileContext>,
      ),
    );
  };
  return { ...view, takeover };
}
describe("a new task's opening box", () => {
  it("cancels the named turn after a desktop press 266 ms after Send, before the session exists", async () => {
    answers.showToolbar = true;
    const registry = await import("@/lib/registries/chat-session-registry");
    const { hostDispatchIsCurrent } =
      await import("@traycer/protocol/host-transport/dispatch-lifetime");
    const { createLegacyChatStream, emitOpeningTurn } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const { snapshot } =
      await import("@/stores/chats/__tests__/held-records-host-fixture");
    const { OpeningIntentStreams } =
      await import("@/providers/opening-intent-streams");
    const { useInitialChatHandoffStore } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const { createLandingAttachmentFixture } =
      await import("@/components/home/__tests__/landing-attachment-fixture");
    const { HostRuntimeContext } = await import("@/lib/host/runtime");
    const host = await import("@/lib/host");
    const { SENDING_HOST_ID: hostId, SENDING_USER_ID: userId } =
      await import("@/stores/home/__tests__/sending-draft-fixture");
    const fixture = await createLandingAttachmentFixture({
      hostId,
      userId,
      token: "test",
      teamEnvironments: [],
    });
    const client = vi
      .spyOn(host, "useHostClient")
      .mockReturnValue(fixture.binding.hostClient);
    onTestFinished(() => {
      client.mockRestore();
      fixture.dispose();
    });
    const wrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <HostRuntimeContext value={fixture.binding}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </HostRuntimeContext>
    );
    const chat = createLegacyChatStream();
    const sessions = registry.getChatSessionRegistry();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const watcher = render(<OpeningIntentStreams navigate={vi.fn()} />, {
      wrapper,
    });
    const task = await pendingTask("", 1, null);
    const { epicId, chatId, messageId } = task.ids;
    const address = { ...task.ids, hostId, userId, snapshotHostId: hostId };
    registry.__setChatStreamClientFactoryForTests(
      (epic, id, callbacks, servingHost) => {
        expect([epic, id, servingHost]).toEqual([epicId, chatId, hostId]);
        return chat.streamClientFactory(epic, id, callbacks);
      },
    );
    onTestFinished(() => {
      registry.__setChatStreamClientFactoryForTests(null);
      sessions.forceRelease(epicId, chatId, hostId);
    });
    const environment = await establishingSlot(task.ids, hostId);
    const dock = await showTask({ ...task, environment });
    vi.setSystemTime(Date.now() + 266);
    const button = screen.getByRole("button", { name: "Stop" });
    expect(button.hasAttribute("data-stop-turn")).toBe(true);
    expect(button.closest("[inert]")).toBeNull();
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    fireEvent.click(button, { detail: 1 });
    expect(screen.getByRole("button", { name: "Stopping" })).toBe(button);
    expect(sessions.peek(epicId, chatId, hostId)).toBeNull();
    dock.unmount();
    act(() => {
      useInitialChatHandoffStore.getState().markChatCreated(address, chatId);
    });
    const tile = renderHook(
      () => registry.useFollowedChatSessionHandle(epicId, chatId, hostId),
      { wrapper },
    );
    expect(tile.result.current?.store.getState().heldStop?.messageId).toBe(
      messageId,
    );
    const callbacks = chat.callbacks();
    const frame = snapshot({
      rowCount: 0,
      tailFromOrdinal: 0,
      tailMessages: [],
    });
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot({
        ...frame,
        epicId,
        chatId,
        snapshot: {
          ...frame.snapshot,
          chat: { ...frame.snapshot.chat, id: chatId, hostId, userId },
          access: { role: "owner", ownerUserId: userId, canAct: true },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          chatRole: { kind: "bot" },
          messageDelivery: {
            messageId,
            revision: 2,
            worktreeIntent: null,
            state: { phase: "preparing" },
          },
        },
      });
      useInitialChatHandoffStore.getState().consume(address);
    });
    expect(chat.sent).toEqual([]);
    act(() => emitOpeningTurn(callbacks, address, messageId, "seed-turn"));
    expect(chat.sent).toMatchObject([
      {
        kind: "stop",
        epicId,
        chatId,
        fromStopButton: true,
        turnId: "seed-turn",
      },
    ]);
    expect(hostDispatchIsCurrent(chat.sent[0])).toBe(true);
    watcher.unmount();
    tile.unmount();
  });

  async function sentDraft() {
    const { showSentDraft, markSentDraftDelivered } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const fixture =
      await import("@/stores/home/__tests__/sending-draft-fixture");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const { useTabsStore } = await import("@/stores/tabs/store");
    const previous = useEpicCanvasStore.getState();
    const tabs = useTabsStore.getState();
    onTestFinished(() => {
      useEpicCanvasStore.setState(previous, true);
      useTabsStore.setState(tabs, true);
    });
    const epicId = crypto.randomUUID();
    const ids = {
      epicId,
      tabId: previous.openEpicTab(epicId, "Task"),
      chatId: crypto.randomUUID(),
      messageId: crypto.randomUUID(),
      clientActionId: crypto.randomUUID(),
    };
    const content = fixture.textDocument("new bot");
    const hostId = fixture.SENDING_HOST_ID;
    const userId = fixture.SENDING_USER_ID;
    const draftId = crypto.randomUUID();
    showSentDraft({
      ...ids,
      hostId,
      userId,
      draftId,
      content,
      settings: fixture.sendingBeginInput(content).launch.settings,
      worktreeIntent: null,
    });
    markSentDraftDelivered(draftId);
    return { ids, hostId, userId };
  }

  it.each([
    "pointer",
    "space",
    "preparing",
    "draft pointer",
    "draft space",
  ] as const)(
    "keeps a %s press on the opening message across a live box takeover",
    async (mode) => {
      answers.showToolbar = true;
      const task = mode.startsWith("draft")
        ? await sentDraft()
        : await pendingTask("", 1, null);
      const environment = await establishingSlot(task.ids, task.hostId);
      const dock = await showTask({ ...task, environment });
      const button = screen.getByRole("button", { name: "Stop" });
      if (mode === "preparing")
        dock.takeover(
          vi.fn(() => null),
          "preparing",
        );
      if (mode.endsWith("space")) fireEvent.keyDown(button, { key: " " });
      else fireEvent.pointerDown(button);
      const other = vi.fn(() => null);
      dock.takeover(other, "ready");
      expect(screen.getByRole("button", { name: "Stop" })).toBe(button);
      expect(button.closest("[inert]")).toBeNull();

      if (mode.endsWith("space")) {
        fireEvent.keyUp(button, { key: " " });
        fireEvent.click(button, { detail: 0 });
      } else {
        fireEvent.pointerUp(button);
        fireEvent.click(button, { detail: 1 });
      }
      const { useInitialChatHandoffStore } =
        await import("@/stores/epics/initial-chat-handoff-store");
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.map(({ stop }) => stop.target.messageId),
      ).toEqual([task.ids.messageId]);
      expect(other).not.toHaveBeenCalled();
    },
  );

  it("allows only Stop when the live box takes over before the role, and nothing after refusal", async () => {
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const environment = await establishingSlot(task.ids, task.hostId);
    const view = await showTask({ ...task, environment });
    const other = vi.fn(() => null);
    view.takeover(other, "establishing");
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.closest("[inert]")).toBeNull();
    expect(screen.getByRole("textbox").closest("[inert]")).not.toBeNull();
    const dropped = vi.fn();
    stop.addEventListener("drop", dropped);
    fireEvent.drop(stop);
    expect(dropped).not.toHaveBeenCalled();
    fireEvent.click(stop);
    expect(screen.getByRole("button", { name: "Stopping" })).toBe(stop);
    expect(other).not.toHaveBeenCalled();
    view.takeover(other, "failed");
    expect(
      stop.closest("[data-opening-chat-composer]")?.hasAttribute("inert"),
    ).toBe(true);
  });

  it("keeps the dock inert if access fails with a phone draft instead of Stop", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    const { useStopOnlyDock } =
      await import("@/components/chat/composer/text-only-allow-list");
    const { ComposerSendButton } =
      await import("@/components/home/composer/composer-send-button");
    const { useState } = await import("react");
    function Dock({ failed }: { readonly failed: boolean }) {
      const [dock, setDock] = useState<HTMLDivElement | null>(null);
      useStopOnlyDock(dock, !failed);
      return (
        <TooltipProvider>
          <div data-testid="dock" inert={failed} ref={setDock}>
            <ComposerSendButton
              canSubmit
              attachmentPending={false}
              activeTurnStatus="running"
              stopDisabled={false}
              onStopTurn={vi.fn()}
              disabledHint={null}
              onSubmit={vi.fn()}
            />
          </div>
        </TooltipProvider>
      );
    }
    const view = render(<Dock failed={false} />);
    const queue = screen.getByRole("button", { name: "Queue" });
    const dock = screen.getByTestId("dock");
    expect(queue.closest("[inert]")).not.toBeNull();
    expect(dock.hasAttribute("inert")).toBe(false);
    view.rerender(<Dock failed />);
    expect(queue.closest("[inert]")).toBe(dock);
  });

  it("does not apply a phone confirmation to a different Send in the same opening", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const environment = await establishingSlot(task.ids, task.hostId);
    await showTask({ ...task, environment });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const dialog = await screen.findByRole("dialog");
    const {
      useInitialChatHandoffStore,
      selectNewTaskHandoff,
      registerInitialChatHandoff,
    } = await import("@/stores/epics/initial-chat-handoff-store");
    const row = selectNewTaskHandoff(
      useInitialChatHandoffStore.getState(),
      task.ids.epicId,
      task.userId,
    );
    if (!row) throw new Error("Expected this Send");
    act(() => {
      expect(
        registerInitialChatHandoff({
          ...row,
          chatId: task.ids.chatId,
          messageId: crypto.randomUUID(),
          clientActionId: crypto.randomUUID(),
          unsent: true,
        }),
      ).toBe(true);
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });

  it("does not offer a previous account's opening Stop", async () => {
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { profile } = useAuthStore.getState();
    const environment = await establishingSlot(task.ids, task.hostId);
    await showTask({ ...task, environment });
    expect(screen.getByRole("button", { name: "Stop" })).toBeDefined();
    act(() => {
      useAuthStore.setState({ profile: null });
    });
    expect(screen.queryByTestId("chat-stop-button")).toBeNull();
    act(() => {
      useAuthStore.setState({ profile });
    });
  });

  it.each(["desktop", "phone", "refused", "edited"] as const)(
    "shows Stopping before the reserved task has a session on %s",
    async (screenType) => {
      phone.active = screenType !== "desktop";
      onTestFinished(() => {
        phone.active = false;
      });
      answers.showToolbar = true;
      const task = await pendingTask(
        "",
        1,
        screenType === "refused" || screenType === "edited" ? screenType : null,
      );
      const environment = await establishingSlot(task.ids, task.hostId);
      await showTask({ ...task, environment });
      const stop = screen.getByRole("button", { name: "Stop" });
      expect(stop.closest("[inert]")).toBeNull();
      if (phone.active) {
        act(() => {
          vi.advanceTimersByTime(299);
        });
        fireEvent.click(stop);
        expect(stop.hasAttribute("disabled")).toBe(true);
        expect(screen.queryByRole("dialog")).toBeNull();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(stop.hasAttribute("disabled")).toBe(false);
        vi.useRealTimers();
      }
      fireEvent.pointerDown(stop);
      fireEvent.click(stop);
      if (phone.active) {
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
        expect(
          screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
        ).toBe(false);
        fireEvent.click(stop);
        const confirmed = await screen.findByRole("dialog");
        fireEvent.click(
          within(confirmed).getByRole("button", { name: "Stop" }),
        );
      }
      const { useInitialChatHandoffStore } =
        await import("@/stores/epics/initial-chat-handoff-store");
      expect(
        useInitialChatHandoffStore
          .getState()
          .openingStops.some(
            ({ stop }) => stop.target.messageId === task.ids.messageId,
          ),
      ).toBe(true);
      expect(
        screen
          .getByRole("button", { name: "Stopping" })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );
  it("confirms the first message across takeover by the named live turn", async () => {
    phone.active = true;
    onTestFinished(() => {
      phone.active = false;
    });
    answers.showToolbar = true;
    const task = await pendingTask("", 1, null);
    const registry = await import("@/lib/registries/chat-session-registry");
    const sessions = registry.getChatSessionRegistry();
    const environment = await establishingSlot(task.ids, task.hostId);
    const dock = await showTask({ ...task, environment });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const dialog = await screen.findByRole("dialog");
    const {
      createLegacyChatSessionHarness,
      emitLegacySnapshot,
      emitOpeningTurn,
    } = await import("@/stores/chats/__tests__/chat-session-test-support");
    const { useInitialChatHandoffStore } =
      await import("@/stores/epics/initial-chat-handoff-store");
    const address = {
      ...task.ids,
      userId: task.userId,
      hostId: task.hostId,
      snapshotHostId: task.hostId,
    };
    const chat = createLegacyChatSessionHarness(address);
    onTestFinished(() =>
      sessions.forceRelease(address.epicId, address.chatId, address.hostId),
    );
    const callbacks = chat.callbacks();
    act(() => {
      sessions.acquire({ ...address, scopeKey: "opening" }, () => ({
        ...chat.handle,
        servingHostId: task.hostId,
      }));
      emitLegacySnapshot(callbacks, address, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
      emitOpeningTurn(callbacks, address, address.messageId, "live-turn");
      useInitialChatHandoffStore.getState().consume(address);
    });
    dock.takeover(
      vi.fn(() => null),
      "ready",
    );
    expect(chat.sent).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBe(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "live-turn" }]);
  });

  it("starts from the held text and caret, and writes each edit and the caret back to the Send", async () => {
    const task = await pendingTask("Fix the build", 4, null);
    const { pendingTaskSelection, pendingTaskText } =
      await import("@/stores/home/pending-task");
    await showTask(task);
    const editor = await screen.findByRole("textbox");
    expect(editor.textContent).toContain("Fix the build");

    act(() => {
      editor.focus();
    });
    await userEvent.keyboard("X");

    await waitFor(() =>
      expect(JSON.stringify(pendingTaskText(task.ids.epicId))).toContain(
        "FixX the build",
      ),
    );
    expect(pendingTaskSelection(task.ids.epicId)).toEqual({ from: 5, to: 5 });
  });
});

it("shows the connecting call on the reserved opening chat before create answers", async () => {
  answers.showToolbar = true;
  const task = await pendingTask("Fix the build", 4, null);
  const { useVoiceSessionStore, DEFAULT_CALLED_BOT } =
    await import("@/stores/voice/voice-session-store");
  const end = vi.fn();
  onTestFinished(() =>
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true),
  );
  act(() => {
    useVoiceSessionStore.setState({
      availability: "live",
      driver: {
        start: vi.fn(),
        startLanding: vi.fn(),
        end,
        setMuted: vi.fn(),
      },
    });
    useVoiceSessionStore
      .getState()
      .sessionConnecting(task.ids.draftId, DEFAULT_CALLED_BOT);
  });
  expect(useVoiceSessionStore.getState().placedFrom).toBeNull();
  await showTask(task);
  expect(await screen.findByTestId("composer-call-bar")).toBeDefined();
  const endButton = screen.getByTestId("composer-call-end");
  await waitFor(() => expect(endButton.closest("[inert]")).toBeNull());
  fireEvent.click(endButton);
  expect(end).toHaveBeenCalledOnce();
  expect(screen.getByTestId("composer-call-state").textContent).toBe(
    "Calling…",
  );
});
