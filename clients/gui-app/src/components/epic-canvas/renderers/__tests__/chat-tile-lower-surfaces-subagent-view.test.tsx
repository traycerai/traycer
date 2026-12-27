/**
 * While a subagent's conversation covers the transcript the lower surface
 * stops presenting the PARENT chat's composer and dock: a notice says whose
 * conversation this is and offers the way back. The composer is NOT mounted
 * (a hidden one is still the tile's active composer: its chords and banners
 * keep acting on the parent chat). The dock stays MOUNTED, so its state
 * survives the round trip, inside an inert, `hidden` wrapper. Pending
 * approvals and an interview question stay drawn, since the subagent on
 * screen may be waiting on one.
 */
import {
  cleanup,
  render as testingRender,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import type { ReactElement } from "react";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import {
  chatApprovalStateSchema,
  type BackgroundItem,
  type ChatApprovalState,
  type ChatQueuedPromptItem,
  type ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";

vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => <div data-testid="composer-stub" />,
}));
vi.mock("@/components/chat/chat-lower-dock", () => ({
  ChatLowerDock: () => <div data-testid="dock-stub" />,
}));
vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => ({ self: null, descendants: [] }),
}));
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
  type ChatLowerInterviewState,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import type { SubagentDockView } from "@/components/chat/segments/subagent-open-as-chat";
import type { PendingInterviewView } from "@/components/epic-canvas/renderers/chat-tile-types";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { SubagentContinueAsChatContext } from "@/components/chat/segments/subagent-continue-as-chat";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const EMPTY_BACKGROUND_STOP_TASK_IDS: ReadonlySet<string> = new Set();

const RESTORE_CONTEXT: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: "host-1",
  activeTurnStatus: null,
  localSnapshotsClearedAt: null,
  restore: null,
  restoreActionPending: false,
  restoreCheckpoint: () => null,
  accumulatedFileChanges: [],
  undeliveredChangeCount: 0,
  accumulatedSetComplete: true,
  revertFileChanges: () => null,
};

const QUESTION: InterviewQuestion = {
  questionId: "q-1",
  question: "Which one?",
  header: null,
  options: [{ label: "A", description: null, preview: null }],
  multiSelect: false,
  allowsCustomAnswer: null,
};

const ANSWERABLE_CARD: PendingInterviewView = {
  blockId: "streaming-block",
  questions: [QUESTION],
  assistantMessageId: null,
};

function render(ui: ReactElement) {
  return testingRender(
    <TabHostProvider hostId="host-1">
      <TooltipProvider delayDuration={0}>
        <LazyMotion features={domAnimation}>{ui}</LazyMotion>
      </TooltipProvider>
    </TabHostProvider>,
    { wrapper: WithTestQueryClient },
  );
}

function props(
  interview: ChatLowerInterviewState,
  canAct: boolean,
): ChatLowerInteractionSurfacesProps {
  return {
    epicId: "epic-1",
    viewTabId: "tab-1",
    chatId: "chat-1",
    hostId: "host-1",
    runtime: { snapshotLoaded: true },
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct,
      readOnlyNotice: null,
      messageInput: true,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      // Unused by this suite - it covers the unanswerable-interview escape
      // hatch, not Stop.
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
      stopDisabled: true,
      onStopTurn: () => null,
    },
    interview,
    approvals: {
      pendingFileEditApprovals: [],
      pendingApprovals: [],
      onFileEditDecision: () => undefined,
      onApprovalDecision: () => undefined,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: () => undefined,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "idle", items: [] },
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onLegacyResume: null,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: null,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: "chat-1",
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: "epic-1",
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: RESTORE_CONTEXT,
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: undefined,
    backgroundStopPendingTaskIds: EMPTY_BACKGROUND_STOP_TASK_IDS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

function interviewState(
  overrides: Partial<ChatLowerInterviewState>,
): ChatLowerInterviewState {
  return {
    pending: null,
    isBusy: false,
    unanswerable: [],
    unanswerableBusy: false,
    onAnswer: () => null,
    onSkip: () => null,
    onFork: null,
    highlightedBlockId: null,
    ...overrides,
  };
}

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const QUEUE_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Next" }] }],
};

const QUEUED_PROMPT: ChatQueuedPromptItem = {
  kind: "prompt",
  queueItemId: "queued-1",
  messageId: "queued-1-message",
  message: { kind: "user", content: QUEUE_CONTENT, browserAnnotations: [] },
  sender: { type: "user", userId: "owner-1" },
  settings: SETTINGS,
  accountContext: { type: "PERSONAL" },
  sentFromHostId: null,
  delivery: "next_turn",
  status: "pending",
  targetTurnId: null,
  steerRequest: null,
  fallbackReason: null,
  createdAt: 1,
  updatedAt: 1,
};

const RUNNING_COMMAND: BackgroundItem = {
  taskId: "task-1",
  kind: "command",
  title: "Command task-1",
  blockId: "task-1-block",
  parentTaskId: null,
  scheduledFor: null,
  individualStopUnavailable: null,
};

/** Props that would draw the dock and a composer if `subagentView` were null. */
function dockWorthyProps(
  subagentView: SubagentDockView | null,
): ChatLowerInteractionSurfacesProps {
  const base = props(interviewState({}), true);
  return {
    ...base,
    queue: {
      ...base.queue,
      value: { status: "idle", items: [QUEUED_PROMPT] },
    },
    backgroundItems: [RUNNING_COMMAND],
    subagentView,
  };
}

function view(
  name: string | null,
  runningCount: number,
  close: () => void,
): SubagentDockView {
  return { name, runningCount, close };
}

function noticeText(): string {
  return screen.getByTestId("subagent-view-notice").textContent;
}

function pendingToolApproval(): ChatApprovalState {
  // Parsed through the protocol schema so a new required field fails here.
  return chatApprovalStateSchema.parse({
    approvalId: "approval-1",
    toolName: "bash",
    description: "Run a shell command",
    input: null,
    requestedAt: 1,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
  });
}

/** The element must be mounted, and sit inside an inert, hidden wrapper. */
function expectMountedButHidden(testId: string): void {
  const element = screen.queryByTestId(testId);
  expect(element).not.toBeNull();
  const wrapper = element === null ? null : element.closest("[inert]");
  expect(wrapper).not.toBeNull();
  expect(wrapper === null ? "" : wrapper.className).toContain("hidden");
}

/** The element must be mounted, and not inside any inert wrapper. */
function expectMountedAndInteractive(testId: string): void {
  const element = screen.queryByTestId(testId);
  expect(element).not.toBeNull();
  expect(element === null ? null : element.closest("[inert]")).toBeNull();
}

describe("subagent view lower surface", () => {
  afterEach(cleanup);

  it("control: without a subagent view the composer and dock are drawn and interactive", () => {
    render(<ChatLowerInteractionSurfaces {...dockWorthyProps(null)} />);

    expectMountedAndInteractive("composer-stub");
    expectMountedAndInteractive("dock-stub");
    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
  });

  it("draws a notice naming the subagent, unmounts the composer and keeps the dock mounted but hidden", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...dockWorthyProps(view("Mendel", 0, () => undefined))}
      />,
    );

    expect(noticeText()).toContain(
      "You're viewing Mendel's conversation. Subagents can't take messages.",
    );
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expectMountedButHidden("dock-stub");
    // The notice itself is not inside the hidden wrapper.
    expectMountedAndInteractive("subagent-view-notice");
    expect(screen.queryByText(/running/)).toBeNull();
  });

  it("keeps the same dock element across opening the view, and unmounts the composer", () => {
    const { rerender } = render(
      <ChatLowerInteractionSurfaces {...dockWorthyProps(null)} />,
    );
    expect(screen.queryByTestId("composer-stub")).not.toBeNull();
    const dockBefore = screen.getByTestId("dock-stub");

    rerender(
      <TabHostProvider hostId="host-1">
        <TooltipProvider delayDuration={0}>
          <LazyMotion features={domAnimation}>
            <ChatLowerInteractionSurfaces
              {...dockWorthyProps(view("Mendel", 0, () => undefined))}
            />
          </LazyMotion>
        </TooltipProvider>
      </TabHostProvider>,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(screen.getByTestId("dock-stub")).toBe(dockBefore);
    expect(dockBefore.closest("[inert]")).not.toBeNull();
  });

  it("shows how many of the subagent's background items are running", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...dockWorthyProps(view("Mendel", 2, () => undefined))}
      />,
    );

    expect(screen.queryByText("2 running")).not.toBeNull();
  });

  it("uses the generic sentence when the subagent has no name", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...dockWorthyProps(view(null, 0, () => undefined))}
      />,
    );

    expect(noticeText()).toContain(
      "You're viewing a subagent's conversation. Subagents can't take messages.",
    );
  });

  it("draws Continue as chat in the notice, next to Back to chat, when it is offered", () => {
    render(
      <SubagentContinueAsChatContext.Provider
        value={{ run: () => undefined, isPending: false }}
      >
        <ChatLowerInteractionSurfaces
          {...dockWorthyProps(view("Mendel", 0, () => undefined))}
        />
      </SubagentContinueAsChatContext.Provider>,
    );

    const notice = screen.getByTestId("subagent-view-notice");
    const continueButton = screen.getByTestId("subagent-view-notice-continue");
    expect(notice.contains(continueButton)).toBe(true);
    expect(continueButton.textContent).toContain("Continue as an agent");
    expect(
      notice.contains(screen.getByRole("button", { name: "Back to agent" })),
    ).toBe(true);
  });

  it("draws no Continue as chat without the action, and keeps Back to chat", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...dockWorthyProps(view("Mendel", 0, () => undefined))}
      />,
    );

    expect(screen.queryByTestId("subagent-view-notice-continue")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Back to agent" }),
    ).not.toBeNull();
  });

  it("closes the subagent view from Back to chat", async () => {
    const user = userEvent.setup();
    const close = vi.fn<() => void>();
    render(
      <ChatLowerInteractionSurfaces
        {...dockWorthyProps(view("Mendel", 0, close))}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Back to agent" }));

    expect(close).toHaveBeenCalledTimes(1);
  });

  // The interview branch returns before the composer is reached, so the
  // composer stub renders in neither state here; only the dock is asserted.
  it("still draws a pending interview card in place of the composer, with the dock hidden", () => {
    const base = dockWorthyProps(view("Mendel", 0, () => undefined));
    render(
      <ChatLowerInteractionSurfaces
        {...base}
        interview={interviewState({ pending: ANSWERABLE_CARD })}
      />,
    );

    expectMountedAndInteractive("interview-card");
    expectMountedButHidden("dock-stub");
    expect(screen.queryByTestId("composer-stub")).toBeNull();
  });

  // The viewer branch renders the notice and never a composer, whatever the
  // subagent view; the dock is still mounted (hidden) beside it.
  it("shows a viewer the notice, no composer at all, and the dock hidden", () => {
    const base = dockWorthyProps(view("Mendel", 1, () => undefined));
    render(
      <ChatLowerInteractionSurfaces
        {...base}
        access={{
          isViewer: true,
          sandboxesReadOnly: true,
          isCopy: false,
          canAct: false,
          readOnlyNotice: null,
          messageInput: true,
          accessPending: false,
          onRetryAccess: undefined,
        }}
      />,
    );

    expect(noticeText()).toContain("You're viewing Mendel's conversation.");
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expectMountedButHidden("dock-stub");
  });

  it("still draws a pending approval, outside the hidden wrapper, under a subagent view", () => {
    const base = dockWorthyProps(view("Mendel", 0, () => undefined));
    render(
      <ChatLowerInteractionSurfaces
        {...base}
        approvals={{
          ...base.approvals,
          pendingApprovals: [pendingToolApproval()],
        }}
      />,
    );

    expectMountedAndInteractive("approval-row");
    expect(noticeText()).toContain("You're viewing Mendel's conversation.");
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expectMountedButHidden("dock-stub");
  });
});

describe("a chat whose stated kind is agent", () => {
  afterEach(cleanup);

  const AGENT_NOTICE =
    "Workers take their work from their bot. Message the bot instead.";

  function agentProps(isViewer: boolean): ChatLowerInteractionSurfacesProps {
    const base = dockWorthyProps(null);
    return {
      ...base,
      access: {
        ...base.access,
        isViewer,
        canAct: !isViewer,
        messageInput: false,
      },
    };
  }

  it("has no message box: the notice stands in its place, and the dock and approvals stay, actionable", () => {
    const base = agentProps(false);
    render(
      <ChatLowerInteractionSurfaces
        {...base}
        approvals={{
          ...base.approvals,
          pendingApprovals: [pendingToolApproval()],
        }}
      />,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(screen.getByText(AGENT_NOTICE)).toBeTruthy();
    // The dock holds Stop and the queue's operating controls.
    expectMountedAndInteractive("dock-stub");
    expectMountedAndInteractive("approval-row");
    expect(
      within(screen.getByTestId("approval-row"))
        .getAllByRole("button")
        .some((button) => !button.hasAttribute("disabled")),
    ).toBe(true);
  });

  it.each([
    { who: "its owner", isViewer: false, isCopy: false, shown: true },
    { who: "a viewer", isViewer: true, isCopy: false, shown: true },
    {
      who: "a copy's viewer with nothing last known",
      isViewer: true,
      isCopy: true,
      shown: false,
    },
    {
      who: "a copy's viewer with its last known row",
      isViewer: true,
      isCopy: true,
      shown: true,
    },
  ])(
    "says where the worker runs to $who: $shown",
    ({ isViewer, isCopy, shown }) => {
      const base = agentProps(isViewer);
      render(
        <ChatLowerInteractionSurfaces
          {...base}
          access={{ ...base.access, isCopy }}
          composer={{
            ...base.composer,
            workspaceControls: shown ? (
              <div data-testid="workspace-controls-stub" />
            ) : null,
          }}
        />,
      );

      expect(screen.getByText(AGENT_NOTICE)).toBeTruthy();
      expect(screen.queryByTestId("workspace-controls-stub") !== null).toBe(
        shown,
      );
    },
  );

  it("still takes an answer to a question already pending", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...agentProps(false)}
        interview={interviewState({ pending: ANSWERABLE_CARD })}
      />,
    );

    expectMountedAndInteractive("interview-card");
    expect(screen.queryByTestId("composer-stub")).toBeNull();
  });

  it("keeps Stop on the notice while a turn runs, behind the same gate, and it stops the turn", async () => {
    const stops: string[] = [];
    const base = agentProps(false);
    const running = (
      stopDisabled: boolean,
    ): ChatLowerInteractionSurfacesProps => ({
      ...base,
      turn: {
        ...base.turn,
        activeTurnStatus: "running",
        stopDisabled,
        onStopTurn: () => {
          stops.push("stop");
          return null;
        },
      },
    });
    const { rerender } = render(
      <ChatLowerInteractionSurfaces {...running(false)} />,
    );

    const stop = screen.getByRole("button", { name: "Stop" });
    await userEvent.click(stop);
    expect(stops).toEqual(["stop"]);

    rerender(
      <TabHostProvider hostId="host-1">
        <TooltipProvider delayDuration={0}>
          <LazyMotion features={domAnimation}>
            <ChatLowerInteractionSurfaces {...running(true)} />
          </LazyMotion>
        </TooltipProvider>
      </TabHostProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Stop" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("draws no Stop with no turn running, nor for a viewer", () => {
    render(<ChatLowerInteractionSurfaces {...agentProps(false)} />);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    cleanup();

    const viewer = agentProps(true);
    render(
      <ChatLowerInteractionSurfaces
        {...viewer}
        turn={{
          ...viewer.turn,
          activeTurnStatus: "running",
          stopDisabled: true,
        }}
      />,
    );
    expect(screen.getByText(AGENT_NOTICE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("shows a viewer the same notice, not the viewer's", () => {
    render(<ChatLowerInteractionSurfaces {...agentProps(true)} />);

    expect(screen.getByText(AGENT_NOTICE)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
    ).toBeNull();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
  });
});
