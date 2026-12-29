/**
 * Pins that open-request side effects (the dock's requests chip, the
 * screen-reader announcer and the child-session holders) run only where `OpenRequestsReader` is mounted (the normal composer path, a
 * pending interview, and a bot's question card while `messageInput` is true),
 * stay off everywhere else, and that `ChatLowerInteractionSurfacesBody` does
 * not re-render on unrelated notification or session updates.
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
import type { ReactElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import type { InterviewQuestion } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";

const mocks = vi.hoisted(() => ({
  bodyRenders: 0,
  acquired: [] as Array<readonly [string, string, boolean]>,
}));

vi.mock("@/components/chat/composer/chat-composer", async () => {
  const { NO_FILES } = await import("@/lib/composer/message-files");
  return {
    ChatComposer: (props: {
      readonly onSubmitMessage: (
        input: ChatComposerSubmitInput,
      ) => boolean | Promise<boolean>;
    }) => {
      const send = (): void => {
        const content: JsonContent = { type: "doc", content: [] };
        void props.onSubmitMessage({
          content,
          files: NO_FILES,
          contentText: "Continue after the request",
          attachments: [],
          settings: {
            ultracode: false,
            harnessId: "codex",
            model: "gpt-5-codex",
            permissionMode: "supervised",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          } satisfies ChatRunSettings,
          deliveryPolicy: "auto",
          restore: { content, browserAnnotations: [] },
          restartConfirmed: false,
        });
      };
      return (
        <button type="button" onClick={send}>
          Send test message
        </button>
      );
    },
  };
});
vi.mock("@/components/chat/chat-lower-dock", async () => {
  const { OpenRequestsStepper } =
    await import("@/components/chat/open-requests-bar");
  const { useOpenRequestsShown } =
    await import("@/components/chat/open-requests-shown");
  return {
    ChatLowerDock: () => {
      const shown = useOpenRequestsShown();
      return (
        <div data-testid="dock-stub">
          {shown === null ? null : (
            <>
              <button
                type="button"
                data-testid={shown.line.section.testId}
                aria-label={shown.line.section.label}
              >
                {shown.line.section.text}
              </button>
              <OpenRequestsStepper entries={shown.entries} />
            </>
          )}
        </div>
      );
    },
  };
});
vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));
vi.mock("../use-chat-clone-offer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-chat-clone-offer")>()),
  useChatCloneOffer: () => ({
    sourceOwnerUserId: "user-1",
    sourceTitle: "Review chat",
    offer: { cloning: false, hasOtherComputer: false, clone: () => undefined },
  }),
  useMayMoveChat: () => false,
}));
vi.mock("@/components/composer/pool-composer-actions", () => ({
  PoolComposerActions: () => <div data-testid="pool-actions-stub" />,
}));
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => {
    mocks.bodyRenders += 1;
    return { self: null, descendants: [] };
  },
}));
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useChatSessionHandle: (chatId: string, hostId: string, enabled: boolean) => {
    mocks.acquired.push([chatId, hostId, enabled]);
    return null;
  },
}));
vi.mock("@/lib/bots-in-tasks/use-set-aside-chat", () => ({
  useSetAsideChat: () => false,
}));
vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
  useApprovalSettingsReachOn: () => ({
    canOpenJudge: true,
    canDraftRule: true,
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));
vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: () => () => ({}),
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));

import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import {
  approvalRow,
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  seedRows,
  setApprovals,
  waitingCommand,
  warmTaskServedBy,
  warmTree,
} from "@/components/chat/__tests__/child-request-support";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  ChatSandboxFooterBlocksComposerContext,
  ChatStateLineContext,
  type ChatStateLine,
} from "@/components/epic-canvas/renderers/chat-state-line";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerAccessState,
  type ChatLowerInteractionSurfacesProps,
  type ChatLowerInterviewState,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import type { PendingInterviewView } from "@/components/epic-canvas/renderers/chat-tile-types";
import type { SubagentDockView } from "@/components/chat/segments/subagent-open-as-chat";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  claimFullscreen,
  isAppFullscreenBlocked,
  releaseFullscreen,
  type FullscreenClaim,
} from "@/lib/sandbox/overlay-owner";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const EMPTY_BACKGROUND_STOP_TASK_IDS: ReadonlySet<string> = new Set();

const SCOPE = {
  epicId: EPIC,
  chatId: PARENT,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const RESTORE_CONTEXT: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: "host-a",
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

const OWNER_ACCESS_PROPS: ChatLowerAccessState = {
  isViewer: false,
  sandboxesReadOnly: false,
  isCopy: false,
  canAct: true,
  readOnlyNotice: null,
  messageInput: true,
  accessPending: false,
  onRetryAccess: undefined,
};

const OWN_QUESTION = inputRequest(
  "own-question",
  questionInput("Region", [choiceField("r", {})]),
  {},
);

const INTERVIEW_QUESTION: InterviewQuestion = {
  questionId: "q-1",
  question: "Which one?",
  header: null,
  options: [{ label: "A", description: null, preview: null }],
  multiSelect: false,
  allowsCustomAnswer: null,
};

const ANSWERABLE_CARD: PendingInterviewView = {
  blockId: "interview-block",
  questions: [INTERVIEW_QUESTION],
};

const STATE_LINE: ChatStateLine = {
  allowsPoolActions: false,
  line: "Sandbox paused",
  actions: null,
};

const SUBAGENT_VIEW: SubagentDockView = {
  name: "Researcher",
  runningCount: 1,
  close: () => undefined,
};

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
    highlightedBlockId: null,
    ...overrides,
  };
}

function surfaceProps(
  overrides: Partial<{
    readonly access: ChatLowerAccessState;
    readonly interview: ChatLowerInterviewState;
    readonly subagentView: SubagentDockView | null;
    readonly onSubmitMessage: (
      input: ChatComposerSubmitInput,
    ) => boolean | Promise<boolean>;
    readonly chatId: string;
    readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  }>,
): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC,
    viewTabId: "tab-1",
    chatId: overrides.chatId ?? PARENT,
    hostId: "host-a",
    runtime: { snapshotLoaded: true },
    access: overrides.access ?? OWNER_ACCESS_PROPS,
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
      stopDisabled: true,
      onStopTurn: () => null,
    },
    interview: overrides.interview ?? interviewState({}),
    approvals: {
      pendingFileEditApprovals: [],
      pendingApprovals: overrides.pendingApprovals ?? [],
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
      nodeId: PARENT,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: EPIC,
      onSubmitMessage: overrides.onSubmitMessage ?? (() => false),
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
    subagentView: overrides.subagentView ?? null,
  };
}

function wrapped(
  ui: ReactElement,
  context: Partial<{
    readonly stateLine: ChatStateLine | null;
    readonly footerBlocksComposer: boolean;
    readonly courierSkin: boolean;
    readonly chatId: string;
  }>,
): ReactElement {
  return (
    <ResolvedThemeContext.Provider
      value={{ resolvedTheme: "light", themePreset: DEFAULT_THEME_PRESET }}
    >
      <TabHostProvider hostId="host-a">
        <TooltipProvider delayDuration={0}>
          <LazyMotion features={domAnimation}>
            <EpicSession>
              <CourierSkinContext value={context.courierSkin ?? false}>
                <ChatAttachmentScopeContext.Provider
                  value={{ ...SCOPE, chatId: context.chatId ?? PARENT }}
                >
                  <ChatStateLineContext value={context.stateLine ?? null}>
                    <ChatSandboxFooterBlocksComposerContext
                      value={context.footerBlocksComposer ?? false}
                    >
                      {ui}
                    </ChatSandboxFooterBlocksComposerContext>
                  </ChatStateLineContext>
                </ChatAttachmentScopeContext.Provider>
              </CourierSkinContext>
            </EpicSession>
          </LazyMotion>
        </TooltipProvider>
      </TabHostProvider>
    </ResolvedThemeContext.Provider>
  );
}

function renderSurfaces(
  ui: ReactElement,
  context: Parameters<typeof wrapped>[1],
) {
  return testingRender(wrapped(ui, context), { wrapper: WithTestQueryClient });
}

function asking(chatId: string, epicId: string) {
  return requestRow({
    chatId,
    requestKind: "permission",
    epicId,
    resolvedAt: null,
  });
}

function seedOwnAndChildRequests(): void {
  seedRows([asking("child", EPIC)]);
  holdSession(PARENT, "host-a", [OWN_QUESTION]);
  holdSession("child", "host-b", [permissionRequest("child-perm", {})]);
}

function statusTexts(): string[] {
  return screen.queryAllByRole("status").map((node) => node.textContent);
}

function makeFullscreenClaim(): FullscreenClaim {
  return {
    exit: () => undefined,
    pinnedRowKey: null,
    kind: "app",
  };
}

function assertFullscreenNotBlocked(): void {
  const claim = makeFullscreenClaim();
  try {
    expect(isAppFullscreenBlocked()).toBe(false);
    expect(claimFullscreen(claim)).toBe(true);
  } finally {
    releaseFullscreen(claim);
  }
}

beforeEach(() => {
  warmTree();
  mocks.bodyRenders = 0;
  mocks.acquired.length = 0;
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  useSelectionAuthorityStore.getState().reset();
});

describe("ChatLowerInteractionSurfaces open-request side effects with the requests chip", () => {
  it("control: on the normal composer path, shows the requests chip, announces 1 needs you, holds the asking child session, and leaves fullscreen free", () => {
    seedRows([asking("child", EPIC)]);
    holdSession(PARENT, "host-a", [OWN_QUESTION]);
    holdSession("child", "host-b", []);

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    expect(statusTexts()).toContain("1 needs you");
    expect(mocks.acquired).toContainEqual(["child", "host-b", true]);
    // The agent goes on working while these are open, so an artifact or app
    // may still expand over them.
    assertFullscreenNotBlocked();
  });

  it("leaves request stepping when a normal message is sent", () => {
    seedOwnAndChildRequests();
    const props = surfaceProps({});
    renderSurfaces(
      <ChatLowerInteractionSurfaces
        {...props}
        composer={{
          ...props.composer,
          onSubmitMessage: () => true,
        }}
      />,
      {},
    );

    fireEvent.click(screen.getByRole("button", { name: "Next request" }));
    expect(screen.getByTestId("chat-dock-requests-chip").textContent).toBe(
      "1/2",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send test message" }));

    expect(
      screen.getByTestId("chat-dock-requests-chip").getAttribute("aria-label"),
    ).toContain("2 need you");
  });

  it("viewer: draws no chip, announces nothing, and holds no child session", () => {
    seedOwnAndChildRequests();

    renderSurfaces(
      <ChatLowerInteractionSurfaces
        {...surfaceProps({
          access: { ...OWNER_ACCESS_PROPS, isViewer: true, canAct: false },
        })}
      />,
      {},
    );

    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    expect(statusTexts().some((text) => /needs? you/i.test(text))).toBe(false);
    expect(mocks.acquired).toEqual([]);
  });

  it("state line: draws no chip, announces nothing, and holds no child session", () => {
    seedOwnAndChildRequests();

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {
      stateLine: STATE_LINE,
    });

    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    expect(statusTexts().some((text) => /needs? you/i.test(text))).toBe(false);
    expect(mocks.acquired).toEqual([]);
  });

  it("footer blocks composer: draws no chip, announces nothing, and holds no child session", () => {
    seedOwnAndChildRequests();
    mountTestSelectionAuthority({ hosts: [] }).openPool();

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {
      footerBlocksComposer: true,
    });

    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    expect(statusTexts().some((text) => /needs? you/i.test(text))).toBe(false);
    expect(mocks.acquired).toEqual([]);
  });

  it("pool actions replace composer: draws no chip, announces nothing, and holds no child session", () => {
    seedOwnAndChildRequests();
    mountTestSelectionAuthority({ hosts: [] }).openPool();

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    expect(screen.getByTestId("pool-actions-stub")).toBeDefined();
    expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
    expect(statusTexts().some((text) => /needs? you/i.test(text))).toBe(false);
    expect(mocks.acquired).toEqual([]);
  });

  it("pending interview: keeps the requests chip, announces 1 needs you, and holds the asking child session", () => {
    seedRows([asking("child", EPIC)]);
    holdSession(PARENT, "host-a", [OWN_QUESTION]);
    holdSession("child", "host-b", []);

    renderSurfaces(
      <ChatLowerInteractionSurfaces
        {...surfaceProps({
          interview: interviewState({ pending: ANSWERABLE_CARD }),
        })}
      />,
      {},
    );

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    expect(statusTexts()).toContain("1 needs you");
    expect(mocks.acquired).toContainEqual(["child", "host-b", true]);
  });

  it("keeps a draft answer while the reader expands and closes an artifact", () => {
    holdSession(PARENT, "host-a", []);
    const pending = {
      ...ANSWERABLE_CARD,
      questions: [{ ...INTERVIEW_QUESTION, options: [] }],
    };

    renderSurfaces(
      <>
        <ChatLowerInteractionSurfaces
          {...surfaceProps({ interview: interviewState({ pending }) })}
        />
        <ArtifactExpansion title="Doc" commentsInline>
          <ArtifactExpandButton />
        </ArtifactExpansion>
      </>,
      {},
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Interview answer" }),
      {
        target: { value: "Keep both changes" },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByRole("dialog", { name: "Doc" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Expand" })).toBeDefined();
    expect(screen.getByDisplayValue("Keep both changes")).toBeDefined();

    const app = makeFullscreenClaim();
    try {
      expect(claimFullscreen(app)).toBe(false);
    } finally {
      releaseFullscreen(app);
    }
  });

  it("bot question card: keeps the requests chip, announces 1 needs you, and holds the asking child session", () => {
    seedRows([asking("child", EPIC)]);
    holdSession(PARENT, "host-a", [OWN_QUESTION]);
    holdSession("child", "host-b", []);

    renderSurfaces(
      <ChatLowerInteractionSurfaces
        {...surfaceProps({
          interview: interviewState({ pending: ANSWERABLE_CARD }),
        })}
      />,
      { courierSkin: true },
    );

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    expect(statusTexts()).toContain("1 needs you");
    expect(mocks.acquired).toContainEqual(["child", "host-b", true]);
  });

  it("empty chat: does not re-render ChatLowerInteractionSurfacesBody on another epic's notification or an unrelated session update", () => {
    const parent = holdSession(PARENT, "host-a", []);

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    const rendersBefore = mocks.bodyRenders;
    expect(rendersBefore).toBeGreaterThan(0);

    seedRows([asking("other-chat", "epic-other")]);
    act(() => {
      parent.store.setState({ connectionStatus: "reconnecting" });
    });

    expect(mocks.bodyRenders).toBe(rendersBefore);
  });

  it("with one open request: does not re-render ChatLowerInteractionSurfacesBody when another epic's notification arrives", () => {
    holdSession(PARENT, "host-a", [OWN_QUESTION]);

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    const rendersBefore = mocks.bodyRenders;
    expect(rendersBefore).toBeGreaterThan(0);

    seedRows([asking("other-chat", "epic-other")]);

    expect(mocks.bodyRenders).toBe(rendersBefore);
  });

  it("V4: subagent view open with a pending parent interview suppresses the chip, announcer, and child holder in both skins", () => {
    for (const courierSkin of [false, true]) {
      seedOwnAndChildRequests();
      const view = renderSurfaces(
        <ChatLowerInteractionSurfaces
          {...surfaceProps({
            interview: interviewState({ pending: ANSWERABLE_CARD }),
            subagentView: SUBAGENT_VIEW,
          })}
        />,
        { courierSkin },
      );

      expect(screen.queryByTestId("chat-dock-requests-chip")).toBeNull();
      expect(statusTexts().some((text) => /needs? you/i.test(text))).toBe(
        false,
      );
      expect(mocks.acquired).toEqual([]);

      view.unmount();
      disposeAllChatSessions();
      __resetHostNotificationsStoreForTests();
      mocks.acquired.length = 0;
    }
  });

  it("V8: with one displayed child permission, an unrelated epic's notification causes zero extra body renders", () => {
    seedRows([asking("child", EPIC)]);
    holdSession(PARENT, "host-a", []);
    holdSession("child", "host-b", [permissionRequest("child-perm", {})]);

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    const rendersBefore = mocks.bodyRenders;
    expect(rendersBefore).toBeGreaterThan(0);

    seedRows([asking("child", EPIC), asking("other-chat", "epic-other")]);

    expect(mocks.bodyRenders).toBe(rendersBefore);
  });

  it("V8: with one own request and another chat's permission notification in the same epic, an unrelated epic's notification causes zero extra body renders", () => {
    seedRows([asking("child", EPIC)]);
    holdSession(PARENT, "host-a", [OWN_QUESTION]);
    holdSession("child", "host-b", []);

    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});

    expect(screen.getByTestId("chat-dock-requests-chip")).toBeDefined();
    const rendersBefore = mocks.bodyRenders;
    expect(rendersBefore).toBeGreaterThan(0);

    seedRows([asking("child", EPIC), asking("other-chat", "epic-other")]);

    expect(mocks.bodyRenders).toBe(rendersBefore);
  });
});

describe("the approvals a turn waits on", () => {
  function renderApprovalIn(chatId: string, approval: ChatApprovalState): void {
    renderApprovalsIn(chatId, [approval]);
  }

  function renderApprovalsIn(
    chatId: string,
    pendingApprovals: ReadonlyArray<ChatApprovalState>,
  ): void {
    coolAllEpics();
    warmTaskServedBy("host-a", [
      chatProjection(PARENT, { title: "Lead", chatKind: "bot" }),
      chatProjection("child", {
        title: "Builder",
        parentId: PARENT,
        chatKind: "agent",
        hostId: "host-a",
      }),
    ]);
    seedRows([approvalRow(chatId)]);
    renderSurfaces(
      <ChatLowerInteractionSurfaces
        {...surfaceProps({
          chatId,
          pendingApprovals,
          access: { ...OWNER_ACCESS_PROPS, messageInput: chatId === PARENT },
        })}
      />,
      { chatId },
    );
  }

  it("in a worker's chat are a line to its bot, with nothing to press but that", () => {
    renderApprovalIn("child", waitingCommand("a-1", {}));
    expect(screen.getByTestId("answered-above").textContent).toContain(
      "Waiting for your approval in Lead",
    );
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /deny/i })).toBeNull();
  });

  it("in a worker's chat keep a row its judge is still checking", () => {
    renderApprovalsIn("child", [
      waitingCommand("a-1", {}),
      waitingCommand("a-2", {
        input: { command: "rm -rf build" },
        reviewing: "reviewing",
      }),
    ]);
    expect(screen.getByTestId("answered-above")).toBeDefined();
    expect(screen.queryByText(/bun run test/)).toBeNull();
    expect(screen.getByText(/rm -rf build/)).toBeDefined();
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
  });

  it.each([
    { label: "", noticed: true },
    { label: ", before the notice arrives", noticed: false },
  ])(
    "are answered in one place as the bot's chat closes and opens$label",
    ({ noticed }) => {
      coolAllEpics();
      warmTaskServedBy("host-a", [
        chatProjection(PARENT, { title: "Lead", chatKind: "bot" }),
        chatProjection("child", {
          title: "Builder",
          parentId: PARENT,
          chatKind: "agent",
          hostId: "host-a",
        }),
      ]);
      if (noticed) seedRows([approvalRow("child")]);
      const approval = waitingCommand("a-1", {});
      setApprovals(holdSession("child", "host-a", []), [approval], []);
      const bot = holdSession(PARENT, "host-a", []);
      // Each chat's lower part, as its own tile draws it. The bot's own box
      // closes with its verdict (`closedInputFromAccessVerdict`).
      const both = (botOpen: boolean) => (
        <>
          <section aria-label="bot">
            <ChatLowerInteractionSurfaces
              {...surfaceProps({
                access: { ...OWNER_ACCESS_PROPS, messageInput: botOpen },
              })}
            />
          </section>
          <ChatAttachmentScopeContext.Provider
            value={{ ...SCOPE, chatId: "child" }}
          >
            <section aria-label="worker">
              <ChatLowerInteractionSurfaces
                {...surfaceProps({
                  chatId: "child",
                  pendingApprovals: [approval],
                  access: { ...OWNER_ACCESS_PROPS, messageInput: false },
                })}
              />
            </section>
          </ChatAttachmentScopeContext.Provider>
        </>
      );
      const inWorker = () =>
        within(screen.getByRole("region", { name: "worker" })).queryAllByRole(
          "button",
          { name: /approve/i },
        ).length;
      const botCounts = () =>
        screen.queryByTestId("chat-dock-requests-chip") !== null;

      const view = renderSurfaces(both(true), {});
      expect([inWorker(), botCounts()]).toEqual([0, true]);

      act(() => {
        bot.store.setState({
          accessVerdict: { kind: "refused", code: "conflict" },
          accessVerdictEpoch: 1,
        });
      });
      view.rerender(wrapped(both(false), {}));
      expect([inWorker(), botCounts()]).toEqual([1, false]);

      act(() => {
        bot.store.setState({
          accessVerdict: { kind: "allowed" },
          accessVerdictEpoch: 1,
        });
      });
      view.rerender(wrapped(both(true), {}));
      expect([inWorker(), botCounts()]).toEqual([0, true]);
    },
  );

  it("in the bot's chat hold off a fullscreen that would cover a worker's card", () => {
    coolAllEpics();
    warmTaskServedBy("host-a", [
      chatProjection(PARENT, { title: "Lead", chatKind: "bot" }),
      chatProjection("child", {
        title: "Builder",
        parentId: PARENT,
        chatKind: "agent",
        hostId: "host-a",
      }),
    ]);
    seedRows([approvalRow("child")]);
    const child = holdSession("child", "host-a", []);
    renderSurfaces(<ChatLowerInteractionSurfaces {...surfaceProps({})} />, {});
    const claim = makeFullscreenClaim();
    expect(claimFullscreen(claim)).toBe(true);
    releaseFullscreen(claim);

    setApprovals(child, [waitingCommand("a-1", {})], []);
    expect(claimFullscreen(claim)).toBe(false);
  });

  it("in the bot's own chat keep their card", () => {
    renderApprovalIn(PARENT, waitingCommand("a-1", {}));
    expect(screen.queryByTestId("answered-above")).toBeNull();
    expect(screen.getByRole("button", { name: /approve/i })).toBeDefined();
  });
});
