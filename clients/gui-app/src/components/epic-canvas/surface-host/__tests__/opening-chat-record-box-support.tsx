import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { TileSurfaceEnvironment } from "../tile-surface-environment-registry";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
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

export { phone };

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
export async function pendingTask(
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
    returning: null,
  };
}

/** A chat whose message box this browser showed before, on a page that just started. */
export async function returningChat() {
  const fixture = await import("@/stores/home/__tests__/sending-draft-fixture");
  const { keepReturningBox } = await import("@/lib/composer/returning-box");
  const { setHostedSignIn } = await import("@/lib/auth/hosted-flag");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
  const { useTabsStore } = await import("@/stores/tabs/store");
  const auth = useAuthStore.getState();
  const canvas = useEpicCanvasStore.getState();
  const tabs = useTabsStore.getState();
  setHostedSignIn(true);
  onTestFinished(() => {
    setHostedSignIn(false);
    useAuthStore.setState(auth, true);
    useEpicCanvasStore.setState(canvas, true);
    useTabsStore.setState(tabs, true);
  });
  const returning = fixture.sendingBeginInput(fixture.textDocument("")).launch
    .settings;
  const epicId = crypto.randomUUID();
  const ids = {
    epicId,
    chatId: crypto.randomUUID(),
    tabId: canvas.openEpicTab(epicId, "Task"),
  };
  const userId = fixture.SENDING_USER_ID;
  const hostId = fixture.SENDING_HOST_ID;
  useAuthStore.setState({
    profile: { userId, userName: "Me", email: "me@example.com" },
  });
  keepReturningBox({ ...ids, userId, hostId }, returning);
  return { ids, hostId, userId, returning };
}

export async function establishingSlot(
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

export async function showTask(task: {
  readonly environment?: TileSurfaceEnvironment;
  readonly ids: { readonly epicId: string; readonly chatId: string };
  readonly userId: string;
  readonly hostId: string;
  readonly returning: ChatRunSettings | null;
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
              returning: task.returning,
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
