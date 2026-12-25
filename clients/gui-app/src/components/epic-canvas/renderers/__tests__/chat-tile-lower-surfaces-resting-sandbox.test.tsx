/**
 * A resting sandbox can accept the owner's message for its own wake; viewers
 * stay read-only.
 */
import {
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import type { ReactElement, ReactNode } from "react";
import type { OpenChatQueuedPromptItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { RestingChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";

const composerProps = vi.hoisted(
  () =>
    [] as Array<{
      sendDisabled: boolean | undefined;
      hint: string | null | undefined;
      editingQueueItemId: string | null;
      canCancelEdit: boolean;
      hasWorkspaceControls: boolean;
      restingSandbox: RestingChatSandbox | null;
    }>,
);
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: {
    readonly sendDisabled: boolean | undefined;
    readonly sendDisabledHint: string | null | undefined;
    readonly editingQueueItemId: string | null;
    readonly onCancelQueueEdit: (() => void) | undefined;
    readonly workspaceControls: ReactNode;
    readonly restingSandbox: RestingChatSandbox | null;
  }) => {
    composerProps.push({
      sendDisabled: props.sendDisabled,
      hint: props.sendDisabledHint,
      editingQueueItemId: props.editingQueueItemId,
      canCancelEdit: typeof props.onCancelQueueEdit === "function",
      hasWorkspaceControls: props.workspaceControls !== null,
      restingSandbox: props.restingSandbox,
    });
    return <div data-testid="composer-stub" />;
  },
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

import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
  type ChatLowerAccessState,
  type ChatLowerInterviewState,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { ChatStateLineContext } from "@/components/epic-canvas/renderers/chat-state-line";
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
  access: Omit<ChatLowerAccessState, "accessPending" | "onRetryAccess"> &
    Partial<Pick<ChatLowerAccessState, "accessPending" | "onRetryAccess">>,
  editingItem: OpenChatQueuedPromptItem | null,
): ChatLowerInteractionSurfacesProps {
  const interview = interviewState({});
  return {
    epicId: "epic-1",
    viewTabId: "tab-1",
    chatId: "chat-1",
    hostId: "host-1",
    runtime: { snapshotLoaded: true },
    access: {
      accessPending: false,
      onRetryAccess: undefined,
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
      editingItem,
      editingItemId: editingItem?.queueItemId ?? null,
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
      workspaceControls: <div data-testid="host-workspace-selector" />,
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

const FRESH_ACCESS = {
  isViewer: false,
  sandboxesReadOnly: false,
  isCopy: false,
  canAct: false,
  readOnlyNotice: null,
  messageInput: true,
} as const;

const RESTING: RestingChatSandbox = {
  kind: "resting",
  sandbox: sandboxSummaryFixture({
    id: "sbx-rest",
    hostId: "host-rest",
    state: "suspended",
    displayName: "e2e-sbx-rest",
  }),
  configuration: { kind: "personal" },
};

function lastComposer() {
  return composerProps.at(-1);
}

afterEach(() => {
  cleanup();
  composerProps.length = 0;
});

describe("the composer of a chat on a resting sandbox", () => {
  it("lets a reconnecting non-viewer send, with no disabled hint, and hands the composer the sandbox its send wakes", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props({ ...FRESH_ACCESS, restingSandbox: RESTING }, null)}
      />,
    );

    expect(screen.getByTestId("composer-stub")).toBeTruthy();
    expect(lastComposer()).toMatchObject({
      sendDisabled: false,
      hint: null,
      hasWorkspaceControls: true,
      restingSandbox: RESTING,
    });
  });

  it("still blocks the same non-viewer's send without a resting sandbox", () => {
    render(<ChatLowerInteractionSurfaces {...props(FRESH_ACCESS, null)} />);

    expect(lastComposer()).toMatchObject({
      sendDisabled: true,
      hasWorkspaceControls: true,
      restingSandbox: null,
    });
    expect(lastComposer()?.hint).not.toBeNull();
  });

  it.each([false, true])(
    "keeps only a resting-copy owner sendable, under the row the tile gives (viewer: %s)",
    (isViewer) => {
      const onClone = vi.fn();
      const interactionProps = props(
        {
          isViewer,
          sandboxesReadOnly: isViewer,
          isCopy: true,
          canAct: false,
          readOnlyNotice: null,
          messageInput: true,
          restingSandbox: RESTING,
        },
        null,
      );
      render(
        <ChatLowerInteractionSurfaces
          {...interactionProps}
          composer={{ ...interactionProps.composer, onClone }}
        />,
      );

      if (isViewer) {
        expect(screen.queryByTestId("composer-stub")).toBeNull();
        expect(composerProps).toEqual([]);
        expect(screen.getByText("Read-only viewer.")).toBeTruthy();
        expect(screen.getByTestId("host-workspace-selector")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clone" }));
        expect(onClone).toHaveBeenCalledTimes(1);
        return;
      }

      expect(screen.getByTestId("composer-stub")).toBeTruthy();
      expect(lastComposer()).toMatchObject({
        sendDisabled: false,
        hint: null,
        hasWorkspaceControls: true,
      });
    },
  );

  it("keeps a viewer's read-only surface, with no composer, when the sandbox is not resting", () => {
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          {
            isViewer: true,
            sandboxesReadOnly: true,
            isCopy: false,
            canAct: false,
            readOnlyNotice: null,
            messageInput: true,
          },
          null,
        )}
      />,
    );

    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(composerProps).toEqual([]);
  });

  it("keeps a queue edit that was already open blocked on a resting sandbox, so Save cannot send a duplicate, while Cancel edit stays", () => {
    const editing: OpenChatQueuedPromptItem = {
      kind: "prompt",
      queueItemId: "queue-edit-1",
      messageId: "queue-edit-1-message",
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "queued" }] },
          ],
        },
        browserAnnotations: [],
      },
      sender: { type: "user", userId: "owner-1" },
      settings: PICKED_SETTINGS,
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
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          { ...FRESH_ACCESS, isCopy: true, restingSandbox: RESTING },
          editing,
        )}
      />,
    );

    expect(lastComposer()).toMatchObject({
      editingQueueItemId: "queue-edit-1",
      sendDisabled: true,
      canCancelEdit: true,
    });
    expect(lastComposer()?.hint).not.toBeNull();
  });
});

describe("the composer slot of a destroyed sandbox's chat", () => {
  it.each([false, true])(
    "is the one state line with its actions, never a composer (viewer: %s)",
    (isViewer) => {
      const line =
        "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.";
      render(
        <ChatStateLineContext
          value={{
            allowsPoolActions: true,
            line,
            actions: <button type="button">Continue on another host</button>,
          }}
        >
          <ChatLowerInteractionSurfaces
            {...props(
              {
                isViewer,
                sandboxesReadOnly: isViewer,
                isCopy: false,
                canAct: false,
                readOnlyNotice: line,
                messageInput: true,
              },
              null,
            )}
          />
        </ChatStateLineContext>,
      );

      expect(screen.queryByTestId("composer-stub")).toBeNull();
      expect(screen.getAllByText(line)).toHaveLength(1);
      expect(screen.getByText(line).parentElement?.textContent).toBe(
        `${line}Continue on another host`,
      );
    },
  );
});
