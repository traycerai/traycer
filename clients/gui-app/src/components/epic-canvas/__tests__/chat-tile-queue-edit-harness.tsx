/** The chat tile mounted on one queued message, for the `chat-tile-queue-edit-*` suites. */
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { expect, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  OpeningBotContext,
  type OpeningBot,
} from "@/components/courier/chat-history-fact";
import { SubstitutedChatOccurrenceContext } from "@/components/epic-canvas/renderers/use-chat-tile-load-wait";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  queueEditStagingKey,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { TestEpicSessionWrapper } from "./test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "./test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { resetFocusedComposerControlsForTests } from "@/lib/commands/composer-controls-registry";
import { useChatTileHistoryViewStore } from "@/stores/courier/chat-tile-history-view-store";
import {
  selectorCapture,
  submitCapture,
  createChatCapture,
  createChatMutationTestState,
  tileSlashLookups,
} from "./chat-tile-queue-edit-captures";

/**
 * Whether the tile answers that its chat is not a bot's or a thread's: only
 * there does a person's waiting message stay a row of the queue panel, with
 * Edit and Steer. A bot's or a thread's chat draws it as a sent message in
 * the transcript; the one row of its queue a person can edit is a parked one.
 * A person rarely writes in a chat that is neither, so the cases run there
 * mostly guard the paths both kinds share (the chat actions, their write
 * refusal, a queued message's save); the cases in a bot's chat pin what a
 * person can reach there.
 */
const classicChat = vi.hoisted(() => ({ forced: false }));

vi.mock("@/components/courier/use-courier-chat", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/courier/use-courier-chat")
    >();
  return {
    ...actual,
    useCourierChatSkin: (chatId: string): boolean => {
      const real = actual.useCourierChatSkin(chatId);
      return classicChat.forced ? false : real;
    },
  };
});

/** Whether the tile's chat answers as no bot's or thread's, for the cases that follow. */
export function chatIsClassic(classic: boolean): void {
  classicChat.forced = classic;
}

export const EPIC_ID = "epic-queue-edit-steer";
export const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: "host-test",
};
export const QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "edited queue item" }],
    },
  ],
};
export const QUEUED_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
export const SIDE_CHAT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "why is this slow?" }],
    },
  ],
};

export function queuedPromptItem(
  queueItemId: string,
  content: JsonContent,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `message-${queueItemId}`,
    message: { kind: "user", content, browserAnnotations: [] },
    sender: { type: "user", userId: "owner-1" },
    settings: QUEUED_SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 2,
    updatedAt: 2,
  };
}

// `@testing-library/jest-dom` (`toHaveAttribute`) is not wired into this
// repo's vitest setup (see `fallback-behavior-group.test.tsx`'s AX8 note) -
// read the attribute by hand instead.
export function editingPillQueueItemId(): string | null {
  return screen
    .getByTestId("queue-edit-draft-pill")
    .getAttribute("data-queue-item-id");
}

const epicHarness = createEpicSessionTestHarness(EPIC_ID);

/** Holds the task's chat record list back, for a case whose subject is the chat's record not having landed. */
export function holdChatRecordList(): () => void {
  return epicHarness.holdRecordList();
}
export const chatHarness = createChatHarness();

const SEED: EpicHarnessSeed = {
  title: "Epic Queue Edit Steer",
  artifactRecords: [],
  chats: [
    listedChatRecord({
      chatId: CHAT_ARTIFACT.id,
      title: CHAT_ARTIFACT.name,
      parentChatId: null,
      ownerUserId: "owner-1",
      originHostId: CHAT_ARTIFACT.hostId,
      docResident: true,
    }),
  ],
};

function createChatHarness(): {
  readonly sent: ChatSubscribeClientFrame[];
  install(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
  ): void;
  callbacks(): ChatStreamCallbacks;
  teardown(): void;
} {
  const sent: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  return {
    sent,
    install: (access, queueItems) => {
      __setChatStreamClientFactoryForTests(
        (_epicId, _chatId, nextCallbacks) => {
          callbacks = nextCallbacks;
          setTimeout(() => {
            nextCallbacks.onConnectionStatus("open", null, null, null);
            emitChatSnapshot(nextCallbacks, access, queueItems);
          }, 0);
          const client: ChatStreamClientHandle = {
            sendAction: (frame) => {
              sent.push(frame);
            },
            sameTurnSteeringProtocolSupported: () => true,
            queuedWorktreeIntentProtocolSupported: () => true,
            accessPublicationProtocolSupported: () =>
              hostState.accessPublicationSupported,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          };
          return client;
        },
      );
    },
    callbacks: () => {
      if (callbacks === null) throw new Error("expected chat callbacks");
      return callbacks;
    },
    teardown: () => {
      __setChatStreamClientFactoryForTests(null);
      __getChatSessionRegistryForTests().disposeAll();
      sent.length = 0;
      callbacks = null;
      submitCapture.onSubmitMessage = null;
      submitCapture.onSideChat = null;
      submitCapture.mentionRoots = [];
      submitCapture.runWorkingDirectory = null;
      selectorCapture.editSessionId = null;
    },
  };
}

export const PROJECT_PATH = "/Users/test/project";
export const LOCAL_FOLDER = { mode: "local", worktreePath: null } as const;
/** How the chat's one bound folder is bound; a test may bind it to a worktree. */
type BoundFolder = {
  readonly mode: "local" | "worktree";
  readonly worktreePath: string | null;
};
/**
 * What the host's snapshot reports. A case may set any field; every field is
 * put back before each case by `resetQueueEditTileTest`.
 */
export const hostState: {
  /** Whether a turn is under way. */
  turnRunning: boolean;
  /** The chat's shells. */
  shells: ReadonlyArray<ManagedCommand>;
  boundFolder: BoundFolder;
  sessionSettings: ChatRunSettings | null;
  sessionOwnerUserId: string;
  /** Whether the chat runs with no folder by choice: its binding has no entries. */
  folderless: boolean;
  /**
   * Message ids of queued prompts the host has begun: the snapshot's
   * transcript holds each, while its queue can still list the row.
   */
  begunQueuedMessageIds: ReadonlyArray<string>;
  /** Assistant transcript rows for tests that need data in the first snapshot. */
  initialAssistantMessages: ReadonlyArray<
    Extract<Chat["messages"][number], { role: "assistant" }>
  >;
  /** Whether the host has parked the queue, as Stop, a sign-out or a restart leaves it. */
  queuePaused: boolean;
  /** Whether the connected host negotiates `chat.subscribe@1.63` access verdicts. */
  accessPublicationSupported: boolean;
} = {
  turnRunning: true,
  shells: [],
  boundFolder: LOCAL_FOLDER,
  sessionSettings: QUEUED_SETTINGS,
  sessionOwnerUserId: "owner-1",
  folderless: false,
  begunQueuedMessageIds: [],
  initialAssistantMessages: [],
  queuePaused: false,
  accessPublicationSupported: true,
};

export function emitChatSnapshot(
  callbacks: ChatStreamCallbacks,
  access: "owner" | "viewer",
  queueItems: ReadonlyArray<ChatQueuedItem>,
): void {
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    snapshot: {
      chat: {
        id: CHAT_ARTIFACT.id,
        parentId: null,
        userId: "owner-1",
        hostId: "host-test",
        title: CHAT_ARTIFACT.name,
        createdAt: 0,
        updatedAt: 0,
        archivedAt: null,
        pinnedUserProviderHandle: null,
        isTitleEditedByUser: false,
        settings: hostState.sessionSettings,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [
          {
            role: "user",
            messageId: "message-1",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Host chat content" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: 1,
            sessionAnchor: null,
          },
          ...hostState.initialAssistantMessages,
          ...hostState.begunQueuedMessageIds.map((messageId) => ({
            role: "user" as const,
            messageId,
            sender: { type: "user" as const, userId: "owner-1" },
            message: {
              kind: "user" as const,
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            timestamp: 3,
            sessionAnchor: null,
          })),
        ],
        events: [],
      },
      access: {
        role: access,
        ownerUserId: hostState.sessionOwnerUserId,
        canAct: access === "owner",
      },
      ...(hostState.accessPublicationSupported
        ? {
            chatRole: { kind: "bot" as const },
            accessVerdict:
              access === "owner"
                ? ({ kind: "allowed" } as const)
                : ({ kind: "refused", code: "not-owner" } as const),
            publication: { kind: "published" as const },
          }
        : {}),
      queue: {
        status: hostState.queuePaused ? "paused" : "idle",
        items: [...queueItems],
      },
      runStatus: hostState.turnRunning ? "running" : "idle",
      activeTurn: !hostState.turnRunning
        ? null
        : {
            agentMode: "regular",
            sameTurnSteeringSupported: true,
            turnId: "turn-1",
            status: "running",
            harnessId: QUEUED_SETTINGS.harnessId,
            model: QUEUED_SETTINGS.model,
            profileId: null,
            userMessageId: "message-active",
            startedAt: 1,
            updatedAt: 1,
            reasoningEffort: QUEUED_SETTINGS.reasoningEffort,
            serviceTier: QUEUED_SETTINGS.serviceTier,
          },
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: {
        ...(hostState.folderless
          ? { workspaceMode: "folderless" as const }
          : {}),
        entries: hostState.folderless
          ? []
          : [
              {
                workspacePath: PROJECT_PATH,
                ...hostState.boundFolder,
                repoIdentifier: null,
                branch: "main",
                isPrimary: true,
                isImported: false,
                setupState: "not_required",
                setupTerminalSessionId: null,
                setupExitCode: null,
                setupFailedAt: null,
                createdAt: 1,
                ownedSubmodules: [],
              },
            ],
      },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [...hostState.shells],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

/** Before each case: every store, capture and host-state field put back, and a fresh epic and chat. */
/**
 * The host's snapshot of the chat with `question` asked by its turn and
 * waiting on the person, on the chat's open stream.
 */
export function emitPendingQuestion(question: string): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                messages: [
                  ...frame.snapshot.chat.messages,
                  {
                    role: "assistant",
                    messageId: "message-question",
                    startedAt: 2,
                    sender: {
                      type: "agent",
                      harnessId: "claude",
                      agentId: "claude",
                      displayName: "Claude",
                      reply: { expectsReply: false },
                      inReplyTo: null,
                    },
                    blocks: [
                      {
                        type: "interview",
                        blockId: "question-1",
                        status: "streaming",
                        timestamp: 3,
                        toolName: "AskUserQuestion",
                        title: "Need input",
                        description: "One decision is required.",
                        questions: [
                          {
                            questionId: null,
                            question,
                            header: null,
                            options: [
                              {
                                label: "Option A",
                                description: null,
                                preview: null,
                              },
                              {
                                label: "Option B",
                                description: null,
                                preview: null,
                              },
                            ],
                            multiSelect: false,
                            allowsCustomAnswer: null,
                          },
                        ],
                        answers: [],
                        error: null,
                        metadata: null,
                        outcome: null,
                        draftAnswers: [],
                        settlement: null,
                        diagnostics: [],
                        delivery: null,
                        settlementExtensions: {},
                      },
                    ],
                    timestamp: 3,
                    turnId: "turn-1",
                    usage: null,
                    reasoningEffort: null,
                    serviceTier: null,
                    envCredentialVar: null,
                    imageResolutions: [],
                  },
                ],
              },
              pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

export function resetQueueEditTileTest(): void {
  // Each test opens the same tile instance; its view decision is per tile.
  useChatTileHistoryViewStore.setState({ personReplyByTileInstanceId: {} });
  // The person made the fixture chat in this window, so it is open before its
  // host states a kind; a suite about a chat's reasons forgets that.
  noteChatCreatedHere(CHAT_ARTIFACT.id);
  installLegendListViewportMetrics();
  installLegendListTestClock();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "owner-1",
      userName: "Owner",
      email: "owner@example.com",
    },
    contextMetadata: { userId: "owner-1", username: "Owner" },
  });
  useComposerDraftStore.setState({ drafts: {} });
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerHarnessMemoryStore.getState().resetForTests();
  useSettingsStore.setState({
    steerOnModEnterEnabled: true,
    defaultSelection: {
      harnessId: "claude",
      modelSlug: "claude-sonnet",
      profileId: null,
    },
  });
  resetFocusedComposerControlsForTests();
  submitCapture.onSubmitMessage = null;
  submitCapture.onSideChat = null;
  createChatCapture.calls.length = 0;
  createChatMutationTestState.mutateAsync = null;
  hostState.boundFolder = LOCAL_FOLDER;
  hostState.sessionSettings = QUEUED_SETTINGS;
  hostState.sessionOwnerUserId = "owner-1";
  hostState.folderless = false;
  hostState.shells = [];
  hostState.begunQueuedMessageIds = [];
  hostState.initialAssistantMessages = [];
  hostState.queuePaused = false;
  hostState.accessPublicationSupported = true;
  classicChat.forced = false;
  useWorktreeIntentStagingStore.getState().resetForTests();
  hostState.turnRunning = true;
  tileSlashLookups.length = 0;
  epicHarness.install(SEED, "editor");
  chatHarness.install("owner", []);
}

export function cleanUpQueueEditTileTest(): void {
  toast.dismiss();
  cleanup();
  chatHarness.teardown();
  epicHarness.teardown();
  __getOpenEpicRegistryForTests().disposeAll();
  resetFocusedComposerControlsForTests();
}

export function renderChatTile(): { rerender: () => void } {
  return renderChatTileForInstance(CHAT_ARTIFACT.instanceId);
}

export function renderChatTileForOwner(ownerUserId: string | undefined): {
  rerender: () => void;
} {
  return renderChatTileWithSession(ownerUserId, null);
}

export function renderChatTileWithSession(
  ownerUserId: string | undefined,
  session: import("@/stores/epics/open-epic/store").OpenEpicStoreHandle | null,
): { rerender: () => void } {
  return renderChatTileIn(ownerUserId, session, null, {
    instanceId: CHAT_ARTIFACT.instanceId,
    occurrenceId: null,
  });
}

/** The tile drawn as a new task's opening chat. */
export function renderChatTileOpening(opening: OpeningBot): {
  rerender: () => void;
} {
  return renderChatTileIn(undefined, null, opening, {
    instanceId: CHAT_ARTIFACT.instanceId,
    occurrenceId: null,
  });
}

export function renderChatTileForInstance(instanceId: string): {
  rerender: () => void;
} {
  return renderChatTileIn(undefined, null, null, {
    instanceId,
    occurrenceId: null,
  });
}

export function renderChatTileForSubstitutedOccurrence(
  instanceId: string,
  occurrenceId: string,
): { rerender: () => void } {
  return renderChatTileIn(undefined, null, null, { instanceId, occurrenceId });
}

function renderChatTileIn(
  ownerUserId: string | undefined,
  session: import("@/stores/epics/open-epic/store").OpenEpicStoreHandle | null,
  opening: OpeningBot | null,
  identity: {
    readonly instanceId: string;
    readonly occurrenceId: string | null;
  },
): { rerender: () => void } {
  const { instanceId, occurrenceId } = identity;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const tile = () => (
    <SubstitutedChatOccurrenceContext value={occurrenceId}>
      <TabHostProvider hostId={CHAT_ARTIFACT.hostId}>
        <OpeningBotContext value={opening}>
          <ChatTile
            node={
              ownerUserId === undefined
                ? { ...CHAT_ARTIFACT, instanceId }
                : { ...CHAT_ARTIFACT, instanceId, ownerUserId }
            }
            viewTabId="tab-queue-edit-steer"
            tileId="pane-queue-edit-steer"
            isActive
          />
        </OpeningBotContext>
      </TabHostProvider>
    </SubstitutedChatOccurrenceContext>
  );
  const tree = () => (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>
            {session === null ? (
              <TestEpicSessionWrapper epicId={EPIC_ID}>
                {tile()}
              </TestEpicSessionWrapper>
            ) : (
              <EpicSessionContext value={session}>{tile()}</EpicSessionContext>
            )}
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
  const rendered = render(tree());
  return { rerender: () => rendered.rerender(tree()) };
}

export async function waitForChatTileLoaded(): Promise<void> {
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await waitFor(() => {
    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
  });
}

// The folder dialog on a queued message's Save: a chat bound to worktree A,
// with shells that run there.
export const WORKTREE_A = "/Users/test/project-worktree";
const WORKTREE_B = "/Users/test/other-worktree";
export const LOCAL_PICK: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: PROJECT_PATH,
      repoIdentifier: null,
      isPrimary: true,
    },
  ],
};
export const IMPORT_B_PICK: WorktreeIntent = {
  entries: [
    {
      kind: "import",
      workspacePath: PROJECT_PATH,
      repoIdentifier: null,
      isPrimary: true,
      worktreePath: WORKTREE_B,
    },
  ],
};
export const QUEUE_ITEM_ID = "queue-edit-target";
/** What a save sends: text the queued row did not hold, so the host's reply can tell it apart. */
export const SAVED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "saved queue item" }],
    },
  ],
};

export function shell(
  id: string,
  command: string,
  cwd: string,
): ManagedCommand {
  return {
    id,
    monitoring: false,
    description: command,
    command,
    cwd,
    cadence: null,
    status: { state: "running", pid: 42, startedAtMs: 1 },
    chatId: CHAT_ARTIFACT.id,
    relaunchOnHostRestart: false,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}
export const SHELL_UNDER_A = shell("sh-a", "npm run dev", `${WORKTREE_A}/apps`);

/**
 * The chat is bound to worktree A with the given shells running, and a queued
 * message whose own choice is `rowChoice` is open for editing.
 */
export async function editRow(
  rowChoice: WorktreeIntent | null,
  shells: ReadonlyArray<ManagedCommand>,
): Promise<void> {
  await renderRow(BOUND_TO_A, rowChoice, shells);
  await beginEdit();
}

export const BOUND_TO_A = {
  mode: "worktree",
  worktreePath: WORKTREE_A,
} as const;

/**
 * The tile loaded on a chat bound as `bound`, with the queued message not yet
 * edited. The chat is not a bot's or a thread's: its queued message is a row
 * of the queue panel, with Edit and Steer.
 */
export async function renderRow(
  bound: BoundFolder,
  rowChoice: WorktreeIntent | null,
  shells: ReadonlyArray<ManagedCommand>,
): Promise<void> {
  chatIsClassic(true);
  hostState.boundFolder = bound;
  hostState.shells = shells;
  chatHarness.teardown();
  chatHarness.install("owner", [queuedRow(rowChoice, QUEUED_CONTENT)]);
  renderChatTile();
  await waitForChatTileLoaded();
}

/**
 * The tile loaded on a bot's chat, whose one queued message is her own,
 * parked by the host (Stop, a sign-out or a restart): the one row of a bot's
 * chat a person can still edit. Its Steer is off.
 */
export async function renderPausedRowInBotChat(
  bound: BoundFolder,
  rowChoice: WorktreeIntent | null,
  shells: ReadonlyArray<ManagedCommand>,
): Promise<void> {
  chatIsClassic(false);
  noteChatCreatedHere(CHAT_ARTIFACT.id);
  hostState.boundFolder = bound;
  hostState.shells = shells;
  hostState.queuePaused = true;
  chatHarness.teardown();
  chatHarness.install("owner", [queuedRow(rowChoice, QUEUED_CONTENT)]);
  renderChatTile();
  await waitForChatTileLoaded();
}

/**
 * `editRow` in a bot's chat: the chat is bound to worktree A with the given
 * shells running, and her parked message, whose own choice is `rowChoice`, is
 * open for editing.
 */
export async function editPausedRowInBotChat(
  rowChoice: WorktreeIntent | null,
  shells: ReadonlyArray<ManagedCommand>,
): Promise<void> {
  await renderPausedRowInBotChat(BOUND_TO_A, rowChoice, shells);
  await beginEdit();
}

/**
 * The tile loaded on a bot's chat, whose one queued message is her own and
 * waits for its turn: drawn as a sent message with "Sending" in the
 * conversation, with no row in the queue panel.
 */
export async function renderWaitingRowInBotChat(): Promise<void> {
  chatIsClassic(false);
  noteChatCreatedHere(CHAT_ARTIFACT.id);
  hostState.queuePaused = false;
  chatHarness.teardown();
  chatHarness.install("owner", [queuedRow(null, QUEUED_CONTENT)]);
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("edited queue item");
}

function queuedRow(rowChoice: WorktreeIntent | null, content: JsonContent) {
  return {
    ...queuedPromptItem(QUEUE_ITEM_ID, content),
    status: hostState.queuePaused ? ("paused" as const) : ("pending" as const),
    worktreeIntent: rowChoice,
  };
}

/** The host's next snapshot: the queued row as it now stands, the shells running. */
export function emitHostState(
  rowChoice: WorktreeIntent | null,
  content: JsonContent,
  shells: ReadonlyArray<ManagedCommand>,
): void {
  hostState.shells = shells;
  act(() => {
    emitChatSnapshot(chatHarness.callbacks(), "owner", [
      queuedRow(rowChoice, content),
    ]);
  });
}

export async function beginEdit(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));
  await waitFor(() => {
    expect(editingPillQueueItemId()).toBe(QUEUE_ITEM_ID);
  });
  await waitFor(() => {
    expect(selectorCapture.editSessionId).not.toBeNull();
  });
}

export function editSlot() {
  const sessionId = selectorCapture.editSessionId;
  if (sessionId === null) throw new Error("expected an open edit session");
  return queueEditStagingKey("host-test", EPIC_ID, CHAT_ARTIFACT.id, {
    queueItemId: QUEUE_ITEM_ID,
    sessionId,
  });
}

export function pickInEdit(intent: WorktreeIntent): void {
  act(() => {
    useWorktreeIntentStagingStore.getState().setIntent(editSlot(), intent);
  });
}

/** Saves through the composer's submit handler as the render that handed it out. */
export function saveEdit(
  onSubmitMessage: typeof submitCapture.onSubmitMessage,
): boolean | Promise<boolean> {
  if (onSubmitMessage === null) {
    throw new Error("expected ChatTile to wire onSubmitMessage");
  }
  let outcome: boolean | Promise<boolean> = false;
  act(() => {
    outcome = onSubmitMessage({
      content: SAVED_CONTENT,
      contentText: "saved queue item",
      attachments: [],
      settings: QUEUED_SETTINGS,
      deliveryPolicy: "auto",
      restore: { content: SAVED_CONTENT, browserAnnotations: [] },
      restartConfirmed: false,
    });
  });
  return outcome;
}

export function queueEditFrames() {
  return chatHarness.sent.filter((frame) => frame.kind === "queueEdit");
}

/** The toasts on screen, oldest first. */
export function toastTitles(): string[] {
  return toast.getToasts().map((entry) => {
    if (!("title" in entry) || typeof entry.title !== "string") {
      throw new Error("expected a text toast");
    }
    return entry.title;
  });
}

// What the tile says when the edited row leaves the queue: the composer's
// notice when changed text is kept, and the folder dialog's closing sentence.
export const BEGUN_NOTICE =
  "This message started before your edit was saved. Your changes are in the composer.";
export const REMOVED_NOTICE =
  "This message was removed before your edit was saved. Your changes are in the composer.";
export const BEGUN_DIALOG =
  "This message already started in its original folder. Nothing was changed.";
export const REMOVED_DIALOG =
  "This message was removed from the queue. Nothing was changed.";
