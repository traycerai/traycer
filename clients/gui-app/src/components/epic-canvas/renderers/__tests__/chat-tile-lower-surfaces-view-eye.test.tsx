/**
 * The view eye in a chat's lower surface: in the composer's footer row, or,
 * where nothing draws that row (a chat that takes no message, the composer
 * replaced by a state line or a question card, a read-only copy), alone in a
 * row of its own, so no one is left in Detailed view with no way out. A
 * viewer's read-only row holds it like the composer's. None under a subagent's
 * conversation.
 */
import {
  cleanup,
  render as testingRender,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import type { ReactElement, ReactNode } from "react";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";

vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: { readonly workspaceControls: ReactNode }) => (
    <div data-testid="composer-stub">
      <ComposerWorkspaceRow workspaceControls={props.workspaceControls} />
    </div>
  ),
}));
vi.mock(
  "@/components/chat/segments/pending-interview/pending-interview-card",
  () => ({
    PendingInterviewCard: () => <div data-testid="full-question-card" />,
  }),
);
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

import {
  ChatDockWorkspaceControls,
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { ChatStateLineContext } from "@/components/epic-canvas/renderers/chat-state-line";
import type { SubagentDockView } from "@/components/chat/segments/subagent-open-as-chat";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { CourierViewEyeScope } from "@/components/courier/courier-detailed-view-toggle";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const EPIC_ID = "epic-1";
const CHAT = "chat-1";
const HOST = "host-1";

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

beforeEach(() => {
  setCourierDetailedView(CHAT, false);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function render(ui: ReactElement, chatKind: "bot" | "agent" = "bot") {
  warmEpic(EPIC_ID, [chatProjection(CHAT, { hostId: HOST, chatKind })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  return testingRender(
    <EpicSessionContext value={handle}>
      <TabHostProvider hostId={HOST}>
        <TooltipProvider delayDuration={0}>
          <LazyMotion features={domAnimation}>
            <CourierViewEyeScope chatId={CHAT} loaded hasMessages>
              {ui}
            </CourierViewEyeScope>
          </LazyMotion>
        </TooltipProvider>
      </TabHostProvider>
    </EpicSessionContext>,
    { wrapper: WithTestQueryClient },
  );
}

function props(
  access: Partial<ChatLowerInteractionSurfacesProps["access"]>,
  overrides: Partial<ChatLowerInteractionSurfacesProps>,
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
      canAct: true,
      readOnlyNotice: null,
      messageInput: true,
      ...access,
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
    interview: {
      pending: null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      onFork: null,
      highlightedBlockId: null,
    },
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
      resumeRequested: false,
      keepPausedRequested: false,
      onPause: () => null,
      onResume: () => null,
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: null,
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
      workspaceControls: (
        <ChatDockWorkspaceControls
          hostWorkspaceSelector={<span>picker</span>}
          usageChip={<span data-testid="ring">ring</span>}
        />
      ),
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    restoreContext: RESTORE_CONTEXT,
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: undefined,
    backgroundStopPendingTaskIds: EMPTY_BACKGROUND_STOP_TASK_IDS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
    ...overrides,
  };
}

function eyes(): ReadonlyArray<HTMLElement> {
  return screen.queryAllByTestId("courier-detailed-view-toggle");
}

function bareRow(): HTMLElement | null {
  return screen.queryByTestId("courier-bare-eye-row");
}

describe("the view eye in a chat's lower surface", () => {
  it.each([false, true])(
    "is in the composer's footer row, left of the context ring, with no row of its own (Detailed view %s)",
    (detailed) => {
      setCourierDetailedView(CHAT, detailed);

      render(<ChatLowerInteractionSurfaces {...props({}, {})} />);

      expect(eyes()).toHaveLength(1);
      const composer = screen.getByTestId("composer-stub");
      const [eye] = eyes();
      expect(within(composer).getByTestId("courier-detailed-view-toggle")).toBe(
        eye,
      );
      expect(
        eye.compareDocumentPosition(screen.getByTestId("ring")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(bareRow()).toBeNull();
    },
  );

  it("is in a viewer's read-only row, with no row of its own", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          { isViewer: true, canAct: false, readOnlyNotice: "Read only" },
          {},
        )}
      />,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(1);
    expect(bareRow()).toBeNull();
  });

  it("is alone in a row of its own where a read-only copy has no footer row", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          {
            isViewer: true,
            isCopy: true,
            canAct: false,
            readOnlyNotice: "A copy",
          },
          {},
        )}
      />,
    );

    expect(eyes()).toHaveLength(1);
    expect(
      within(bareRow() as HTMLElement).getByTestId(
        "courier-detailed-view-toggle",
      ),
    ).toBe(eyes()[0]);
  });

  it("is alone in a row of its own under a chat that takes no message", () => {
    render(
      <ChatLowerInteractionSurfaces {...props({ messageInput: false }, {})} />,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(1);
    expect(bareRow()).not.toBeNull();
  });

  it("is alone in a row of its own where a state line takes the composer's place", () => {
    render(
      <ChatStateLineContext
        value={{
          allowsPoolActions: true,
          line: "The computer is unavailable.",
          actions: <button type="button">Continue elsewhere</button>,
        }}
      >
        <ChatLowerInteractionSurfaces {...props({}, {})} />
      </ChatStateLineContext>,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(1);
    expect(bareRow()).not.toBeNull();
  });

  it("is alone in a row of its own under the full question card", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          {},
          {
            interview: {
              pending: {
                blockId: "block-1",
                questions: [QUESTION, { ...QUESTION, questionId: "q-2" }],
                assistantMessageId: null,
              },
              isBusy: false,
              unanswerable: [],
              unanswerableBusy: false,
              onAnswer: () => null,
              onSkip: () => null,
              onFork: null,
              highlightedBlockId: null,
            },
          },
        )}
      />,
    );

    expect(screen.getByTestId("full-question-card")).toBeTruthy();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(1);
    expect(bareRow()).not.toBeNull();
  });

  it.each([false, true])(
    "is not drawn for a worker's chat, in its row or a row of its own (message box open: %s)",
    (messageInput) => {
      render(
        <ChatLowerInteractionSurfaces {...props({ messageInput }, {})} />,
        "agent",
      );

      expect(eyes()).toHaveLength(0);
      expect(bareRow()).toBeNull();
    },
  );

  it("is not drawn under a subagent's conversation", () => {
    const subagentView: SubagentDockView = {
      name: "Worker",
      runningCount: 0,
      close: () => undefined,
    };

    render(<ChatLowerInteractionSurfaces {...props({}, { subagentView })} />);

    expect(eyes()).toHaveLength(0);
    expect(bareRow()).toBeNull();
  });
});
