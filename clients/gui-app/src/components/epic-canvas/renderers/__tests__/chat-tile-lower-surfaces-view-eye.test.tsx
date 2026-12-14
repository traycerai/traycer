/**
 * A chat's view eye floats over its conversation (`CourierFloatingEye`), not
 * inside the composer or any lower surface. Lower surfaces draw no eye in any
 * state (writable composer, viewer read-only row, read-only copy, no message
 * input, state line, full question card, restored draft). Under a subagent's
 * open conversation the floating eye is hidden. Across a view switch from a
 * focused eye, the same button keeps focus and a full question card taking the
 * composer's place yields its auto-focus.
 */
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import { useEffect, type ReactElement, type ReactNode } from "react";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";

vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: { readonly workspaceControls: ReactNode }) => (
    <div data-testid="composer-stub">
      <ComposerShell
        pickerStore={createComposerPickerStore()}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onDragEnter={() => undefined}
        onDragLeave={() => undefined}
        dragOverlayVariant="images"
        utilityRail={null}
        attachmentsStrip={null}
        editor={<div />}
        toolbar={<div />}
        expansion={null}
      />
      <ComposerWorkspaceRow workspaceControls={props.workspaceControls} />
    </div>
  ),
}));
// The full card takes the focus one frame after it mounts, as the real
// question page does, unless the pane was told a control holds the person's
// focus.
vi.mock(
  "@/components/chat/segments/pending-interview/pending-interview-card",
  () => ({
    PendingInterviewCard: function FullQuestionCardStub() {
      const focusIntent = usePaneActivationFocusIntent();
      useEffect(() => {
        if (focusIntent.shouldYieldAutoFocus()) return;
        const frame = window.requestAnimationFrame(() => {
          if (focusIntent.shouldYieldAutoFocus()) return;
          document.querySelector<HTMLElement>("#card-field")?.focus();
        });
        return () => {
          window.cancelAnimationFrame(frame);
        };
      }, [focusIntent]);
      return (
        <div data-testid="full-question-card">
          <input id="card-field" aria-label="Answer" />
        </div>
      );
    },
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
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { SAMPLE_TODO } from "@/components/sample-workspace/sample-workspace-scene";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  RestoredChatComposerOwner,
  RestoredChatComposerSnapshot,
} from "@/components/chat/composer/restored-chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  PaneActivationFocusIntentContext,
  usePaneActivationFocusIntent,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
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
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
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

// What the pane does with a control's mark: the card yields while it is set.
let focusMarked = false;
const FOCUS_INTENT: PaneActivationFocusIntent = {
  mark: () => {
    focusMarked = true;
  },
  shouldYieldAutoFocus: () => focusMarked,
};

beforeEach(() => {
  setCourierDetailedView(CHAT, false);
  focusMarked = false;
});

afterEach(() => {
  cleanup();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  vi.restoreAllMocks();
  vi.useRealTimers();
  coolAllEpics();
});

/**
 * `outside` wraps the chat's eye scope, as the restored draft's owner does in
 * the app: its dock draws the composer beside the chat, not inside the scope.
 */
function render(
  ui: ReactElement,
  chatKind: "bot" | "agent",
  outside: (inner: ReactNode) => ReactNode,
) {
  warmEpic(EPIC_ID, [chatProjection(CHAT, { hostId: HOST, chatKind })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  return testingRender(
    <EpicSessionContext value={handle}>
      <TabHostProvider hostId={HOST}>
        <TooltipProvider delayDuration={0}>
          <LazyMotion features={domAnimation}>
            <PaneActivationFocusIntentContext value={FOCUS_INTENT}>
              {outside(
                <CourierViewEyeScope chatId={CHAT} loaded hasMessages>
                  <SkinFollowsView>{ui}</SkinFollowsView>
                </CourierViewEyeScope>,
              )}
            </PaneActivationFocusIntentContext>
          </LazyMotion>
        </TooltipProvider>
      </TabHostProvider>
    </EpicSessionContext>,
    { wrapper: WithTestQueryClient },
  );
}

/** A bot's tile draws the conversation's look while its Detailed view is off. */
function SkinFollowsView(props: { readonly children: ReactNode }): ReactNode {
  const detailed = useCourierDetailedView(CHAT);
  return (
    <CourierSkinContext value={!detailed}>{props.children}</CourierSkinContext>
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

function floatingEye(): HTMLElement | null {
  return screen.queryByTestId("courier-floating-eye");
}

describe("the view eye in a chat tile's lower surface", () => {
  it.each([false, true])(
    "floats inside courier-floating-eye and not inside the composer region, with exactly one eye (Detailed view %s)",
    (detailed) => {
      setCourierDetailedView(CHAT, detailed);

      render(
        <>
          <CourierFloatingEye hidden={false} />
          <ChatLowerInteractionSurfaces {...props({}, {})} />
        </>,
        "bot",
        (inner) => inner,
      );

      expect(eyes()).toHaveLength(1);
      const [eye] = eyes();
      const wrapper = floatingEye();
      if (wrapper === null) throw new Error("expected courier-floating-eye");
      expect(within(wrapper).getByTestId("courier-detailed-view-toggle")).toBe(
        eye,
      );
      const composer = screen.getByTestId("composer-stub");
      expect(
        within(composer).queryByTestId("courier-detailed-view-toggle"),
      ).toBeNull();
    },
  );

  it("draws no eye in lower surfaces in any non-composer state", () => {
    // Viewer read-only row
    render(
      <ChatLowerInteractionSurfaces
        {...props(
          { isViewer: true, canAct: false, readOnlyNotice: "Read only" },
          {},
        )}
      />,
      "bot",
      (inner) => inner,
    );
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(0);
    cleanup();
    coolAllEpics();

    // Read-only copy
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
      "bot",
      (inner) => inner,
    );
    expect(eyes()).toHaveLength(0);
    cleanup();
    coolAllEpics();

    // Chat that takes no message
    render(
      <ChatLowerInteractionSurfaces {...props({ messageInput: false }, {})} />,
      "bot",
      (inner) => inner,
    );
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(0);
    cleanup();
    coolAllEpics();

    // State line taking the composer's place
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
      "bot",
      (inner) => inner,
    );
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(0);
    cleanup();
    coolAllEpics();

    // Full question card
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
      "bot",
      (inner) => inner,
    );
    expect(screen.getByTestId("full-question-card")).toBeTruthy();
    expect(screen.queryByTestId("composer-stub")).toBeNull();
    expect(eyes()).toHaveLength(0);
  });

  it.each([false, true])(
    "is not drawn for a worker's chat (message box open: %s)",
    (messageInput) => {
      render(
        <>
          <CourierFloatingEye hidden={false} />
          <ChatLowerInteractionSurfaces {...props({ messageInput }, {})} />
        </>,
        "agent",
        (inner) => inner,
      );

      expect(eyes()).toHaveLength(0);
      expect(floatingEye()).toBeNull();
    },
  );

  it("is hidden under a subagent's open conversation", () => {
    const subagentView: SubagentDockView = {
      name: "Worker",
      runningCount: 0,
      close: () => undefined,
    };

    render(
      <>
        <CourierFloatingEye hidden={subagentView !== null} />
        <ChatLowerInteractionSurfaces {...props({}, { subagentView })} />
      </>,
      "bot",
      (inner) => inner,
    );

    expect(eyes()).toHaveLength(0);
    expect(floatingEye()).toBeNull();
  });

  describe("with one simple question pending in a writable bot", () => {
    const SIMPLE = {
      pending: {
        blockId: "block-1",
        questions: [QUESTION],
        assistantMessageId: null,
      },
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      onFork: null,
      highlightedBlockId: null,
    };

    function mountSimple(
      overrides: Partial<ChatLowerInteractionSurfacesProps>,
    ) {
      const subagentView = overrides.subagentView ?? null;
      render(
        <>
          <CourierFloatingEye hidden={subagentView !== null} />
          <ChatLowerInteractionSurfaces
            {...props({}, { interview: SIMPLE, ...overrides })}
          />
        </>,
        "bot",
        (inner) => inner,
      );
    }

    function frame(): void {
      act(() => {
        vi.advanceTimersByTime(16);
      });
    }

    function theEye(): HTMLElement {
      expect(eyes()).toHaveLength(1);
      return eyes()[0];
    }

    it("keeps the same button and focus across the switch to the full question card and back", () => {
      vi.useFakeTimers();
      mountSimple({});
      const button = theEye();
      expect(screen.queryByTestId("full-question-card")).toBeNull();
      act(() => {
        button.focus();
      });
      expect(document.activeElement).toBe(button);

      // Detailed view: the full card takes the composer's place, eye stays the same button.
      fireEvent.click(button);

      expect(theEye()).toBe(button);
      expect(screen.getByTestId("full-question-card")).toBeTruthy();
      expect(document.activeElement).toBe(button);

      // The card's own focus, a frame later, yields to the eye.
      frame();
      expect(document.activeElement).toBe(button);

      // And back to the focused view: still the same button and focus.
      fireEvent.click(button);

      expect(theEye()).toBe(button);
      expect(document.activeElement).toBe(button);
      frame();
      expect(document.activeElement).toBe(button);
    });

    it("hands no focus to the eye when pressed without focus", () => {
      vi.useFakeTimers();
      mountSimple({});

      fireEvent.click(theEye());
      frame();

      expect(document.activeElement).not.toBe(theEye());
    });

    it("hides the eye while a subagent's conversation is open", () => {
      const subagentView: SubagentDockView = {
        name: "Worker",
        runningCount: 0,
        close: () => undefined,
      };

      mountSimple({ subagentView });

      expect(screen.getByTestId("composer-stub")).toBeTruthy();
      expect(eyes()).toHaveLength(0);
      expect(floatingEye()).toBeNull();
    });
  });

  it("draws no eye inside a restored draft's composer, keeping only the floating eye", () => {
    const tile = {
      epicId: EPIC_ID,
      chatId: CHAT,
      viewTabId: "tab-1",
      tileInstanceId: "tile-1",
    };
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: HOST,
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };

    render(
      <ComposerStartupTileContext value={tile}>
        <CourierFloatingEye hidden={false} />
        <RestoredChatComposerSnapshot tile={tile} verdict="writable" />
        <ChatLowerInteractionSurfaces {...props({}, {})} />
      </ComposerStartupTileContext>,
      "bot",
      (inner) => (
        <RestoredChatComposerOwner
          binding={binding}
          showPending
          liveRouteMatches
          livePresented
          maySettle
          liveReadOnly={false}
          composing={false}
        >
          {inner}
        </RestoredChatComposerOwner>
      ),
    );

    expect(eyes()).toHaveLength(1);
    const [eye] = eyes();
    const wrapper = floatingEye();
    if (wrapper === null) throw new Error("expected courier-floating-eye");
    expect(within(wrapper).getByTestId("courier-detailed-view-toggle")).toBe(
      eye,
    );
    expect(
      within(screen.getByTestId("composer-stub")).queryByTestId(
        "courier-detailed-view-toggle",
      ),
    ).toBeNull();
  });

  it("squares only the top-right corner of a restored draft's composer under the pill alone", () => {
    useLayoutStore.getState().applyPreset("compact");
    const tile = {
      epicId: EPIC_ID,
      chatId: CHAT,
      viewTabId: "tab-1",
      tileInstanceId: "tile-1",
    };
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: HOST,
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };

    render(
      <ComposerStartupTileContext value={tile}>
        <RestoredChatComposerSnapshot tile={tile} verdict="writable" />
        <ChatLowerInteractionSurfaces {...props({}, { todo: SAMPLE_TODO })} />
      </ComposerStartupTileContext>,
      "bot",
      (inner) => (
        <RestoredChatComposerOwner
          binding={binding}
          showPending
          liveRouteMatches
          livePresented
          maySettle
          liveReadOnly={false}
          composing={false}
        >
          {inner}
        </RestoredChatComposerOwner>
      ),
    );

    const restoredDock = document.querySelector(
      "[data-restored-chat-composer]",
    );
    if (!(restoredDock instanceof HTMLElement)) {
      throw new Error("expected [data-restored-chat-composer]");
    }
    const shell = restoredDock.querySelector("[data-composer-shell]");
    if (!(shell instanceof HTMLElement)) {
      throw new Error("expected [data-composer-shell] inside restored slot");
    }
    const overlay = restoredDock.closest("[data-chat-lower-surfaces-overlay]");
    if (!(overlay instanceof HTMLElement)) {
      throw new Error(
        "expected lower surfaces overlay around restored composer",
      );
    }
    expect(overlay.classList.contains("group/lower-surfaces")).toBe(true);
    expect(overlay.contains(shell)).toBe(true);
    expect(shell.classList.contains("rounded-se-none")).toBe(true);
    expect(shell.classList.contains("rounded-t-none")).toBe(false);
    expect(shell.classList.contains("rounded-tl-none")).toBe(false);
  });
});
