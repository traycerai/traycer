/**
 * The rig of the `start-thread*.test.ts` suites: a fresh module graph of the
 * app with one task open on one host, and the helpers that read it.
 */
import "./start-thread-stubs";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type {
  CreateChatRequestV17,
  SetChatArchivedRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import type { SideConversation } from "@/lib/bots-in-tasks/start-thread";
import {
  BASE_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { spineRef } from "./start-thread-stubs";

export const TASK_ID = "task-start-thread";
export const BOT_ID = "bot-start-thread";
export const OWNER_ID = "viewer-start-thread";
const SCOPE_KEY = "start-thread-test";
const SETTLE_MS = 1_000;
/** A computer other than the one the task's session is served by. */
export const OTHER_HOST_ID = "other-host";

export function chatRow(
  chatId: string,
  overrides: Partial<ChatRecordSummaryV110>,
  hostId: string,
): ChatRecordSummaryV110 {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    chatKind: "bot",
    ...overrides,
  };
}

/** A stored row of a chat's transcript: Traycer's greeting, the person's message. */
export type TranscriptRow = "greeting" | "person";

/** What a chat's session is doing: which turn runs, and whether a send of the person's is on its way. */
export interface SessionActivity {
  readonly turn: "none" | "greeting" | "peer-job" | "no-message-id";
  readonly pendingHumanSend: boolean;
}

export const IDLE: SessionActivity = { turn: "none", pendingHumanSend: false };
export const GREETING_RUNNING: SessionActivity = {
  turn: "greeting",
  pendingHumanSend: false,
};

interface ChatSessionFixture {
  /** The stream connects; no snapshot has arrived. */
  readonly openConnection: () => void;
  readonly loadEmpty: () => void;
}

export interface App {
  readonly tabId: string;
  /** Every `epic.createChat` the host was sent, in order. */
  readonly createChatRequests: CreateChatRequestV17[];
  /** Every `epic.setChatArchived` the host was sent, in order. */
  readonly archiveRequests: SetChatArchivedRequest[];
  /** Resolves every held `epic.createChat`, each with the chat id it asked for. */
  readonly answerCreates: () => void;
  /** Whether Add a bot focused an open, unused bot rather than send a create. */
  readonly createTaskBot: () => boolean;
  /** The task's own computer shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOnTaskHost: () => void;
  /** `hostId` shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOn: (hostId: string) => void;
  /** The task's status lane names the bot as one that could not be checked. */
  readonly nameBotUnchecked: () => void;
  readonly startFreshThread: () => void;
  /** Where a `/btw` asked in `chatId`, shown on `hostId`, goes. */
  readonly sideConversationOf: (
    chatId: string,
    hostId: string,
  ) => SideConversation;
  /** The host's id for the task's own computer. */
  readonly taskHostId: string;
  /** `hostId` shakes hands with `epic.createChat` at `1.minor`. */
  readonly negotiateCreateChat: (hostId: string, minor: number) => void;
  /**
   * The connection `epic.createChat` rides shakes hands at `1.minor`, whatever
   * the cached manifest says: a computer that rolled back since it was read.
   */
  readonly connectionNegotiatesCreateChat: (minor: number) => void;
  /** The person branches a thread from the bot's message with `text`. */
  readonly startThreadFrom: (messageId: string, text: string) => void;
  /** What a thread with `title`, branched from `anchorText`, is called. */
  readonly threadDisplayTitle: (
    title: string,
    anchorText: string | null,
  ) => string;
  readonly recordBotGreeting: (chatId: string) => void;
  /** The task's own computer, one that labels chats, negotiates `epic.createChat` at `1.minor`. */
  readonly negotiateCreateChatOnTaskHost: (minor: number) => void;
  /** Every handshake is forgotten: no computer's `epic.createChat` version is known. */
  readonly forgetNegotiated: () => void;
  /** What the host's `epic.createChat` answer carries besides the chat id. */
  readonly answerCreatesWith: (extra: { greetingStarted?: boolean }) => void;
  /** The run settings the composer remembers for this task on its computer. */
  readonly rememberTaskSettings: (model: string) => void;
  /** How the chat's recorded greeting greets, or `null` when none is recorded. */
  readonly greetingMode: (chatId: string) => "live" | "fixed" | null;
  /** The host's recorded answer to the chat's live greeting: `null` when not known or none is recorded. */
  readonly greetingStarted: (chatId: string) => boolean | null;
  /** The computer the chat's create is recorded as lost on, or `null` when settled. */
  readonly unsettledOnHost: (chatId: string) => string | null;
  /** The person's account name, as the greeting takes their first name from it. */
  readonly signInAs: (userName: string) => void;
  /** Every `agent.stop` the host was sent, in order. */
  readonly stopRequests: Array<{
    readonly epicId: string;
    readonly agentId: string;
    readonly cascade: boolean;
  }>;
  /** Every `stop` frame the chats' streams were sent, in order, by the turn each names. */
  readonly stopFrames: Array<{ readonly turnId: string | null }>;
  /** The chat's snapshot is loaded, holding `rows`, all of it, in order, and `activity`. */
  readonly setSessionRows: (
    chatId: string,
    rows: ReadonlyArray<TranscriptRow>,
    activity: SessionActivity,
  ) => void;
  /** Opens one more tab of the chat, as `instanceId`. */
  readonly openChatTabAs: (chatId: string, instanceId: string) => void;
  /** The person closes the tab `instanceId`. */
  readonly closeTabInstance: (instanceId: string) => void;
  readonly putRows: (
    rows: ReadonlyArray<(hostId: string) => ChatRecordSummaryV110>,
  ) => void;
  readonly markChatListAnswered: () => void;
  /** Opens the chat's tab in the task's canvas, as a restored tab opens. */
  readonly openChatTab: (chatId: string) => void;
  /** The chat's session as its tab acquires it: present, not yet loaded. */
  readonly acquireSession: (chatId: string) => ChatSessionFixture;
  readonly chatTabIds: () => string[];
  /** Every chat the task's store shows, pending creations included. */
  readonly taskChatIds: () => string[];
  /** Whether the task's store holds the chat, not archived. */
  readonly isLiveChat: (chatId: string) => boolean;
  /** Opens a chat in the task's bots pane, as a restored bot opens. */
  readonly openBotsPaneTab: (chatId: string) => void;
  /** The person closes the task's tab. */
  readonly closeTask: () => void;
  /** The person opens the task again, as a click on its row does. */
  readonly reopenTask: () => void;
  /** The person closes the chat's tab in the task's canvas. */
  readonly closeChatTab: (chatId: string) => void;
  readonly isTaskOpen: () => boolean;
  readonly isTaskActive: () => boolean;
  /**
   * The task's status lane reports the chat update as `outcome`, as its
   * `chatMigrationResult` frame does: the store's `chatMigration.result`.
   */
  readonly reportChatMigration: (
    outcome: "waiting-for-next-open" | "done" | "updating" | "could-not-finish",
  ) => void;
  /** The chat shown in front in the bots pane, or null when none is. */
  readonly botsPaneFrontChatId: () => string | null;
  readonly mountWatcher: () => void;
  readonly dispose: () => void;
}

/**
 * A fresh module graph of the app with one task open on one host. Booting
 * again is a reload: module state is gone, localStorage is not.
 */
/**
 * How the host answers `epic.createChat`: at once, never, when the test
 * says, or refusing it (`CreateChatRefusal`).
 */
export type CreateChatAnswer =
  | "answer"
  | "never"
  | "held"
  | CreateChatRefusal
  /** Refuses a create that carries `greeting`, with this code, and answers one that does not. */
  | { readonly refuseGreetingWith: RpcErrorCode };

/**
 * A create the host refuses and writes nothing for: a thread the task's chat
 * store cannot hold yet, or any thread while the task's chats are still being
 * updated.
 */
type CreateChatRefusal = "store-not-ready" | "task-updating";

const REFUSAL_CODES = {
  "store-not-ready": "CHAT_STORE_FEATURE_UNAVAILABLE",
  "task-updating": "TASK_UPDATING",
} as const;

/** The task's host and `OTHER_HOST_ID`, the two computers this rig knows. */
function hostEntryFor<Entry extends { readonly hostId: string }>(
  id: string,
  sessionHost: Entry,
): Entry | null {
  if (id === sessionHost.hostId) return sessionHost;
  if (id === OTHER_HOST_ID) return { ...sessionHost, hostId: OTHER_HOST_ID };
  return null;
}

async function bootApp(createChat: CreateChatAnswer): Promise<App> {
  vi.resetModules();
  const [
    { HostClient: HostClientClass },
    { FloorEnforcingMessenger },
    { mockLocalHostEntry },
    { createRequestContextFixture },
    { hostRpcRegistry },
    manifests,
    startThread,
    { closeTaskTile },
    { useEpicCanvasStore },
    { collectPanes, findPaneByRole },
    epicRegistry,
    chatRegistry,
    { newEmptyEpicSession },
    { useAuthStore },
    { createChatSessionStore },
    { IMMEDIATE_STREAM_FLUSH_COORDINATOR },
    { CHAT_STORE_TEST_ENVIRONMENT },
    { recordChatGreeting, readChatGreeting },
    { useComposerRunSettingsStore },
    { createHostQueryInvalidator },
    { ChatGreetingWatcher },
    snapshotLoading,
    { HostRpcError: HostRpcErrorClass },
  ] = await Promise.all([
    import("@traycer-clients/shared/host-client/host-client"),
    import("@/hooks/config/__tests__/floor-enforcing-messenger"),
    import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    import("@traycer-clients/shared/test-fixtures/request-context"),
    import("@traycer/protocol/host/index"),
    import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
    import("@/lib/bots-in-tasks/start-thread"),
    import("@/lib/bots-in-tasks/open-task-pane"),
    import("@/stores/epics/canvas/store"),
    import("@/stores/epics/canvas/tile-tree"),
    import("@/lib/registries/epic-session-registry"),
    import("@/lib/registries/chat-session-registry"),
    import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    import("@/stores/auth/auth-store"),
    import("@/stores/chats/chat-session-store"),
    import("@/stores/chats/stream-flush-coordinator"),
    import("@/stores/chats/test-support/chat-store-test-environment"),
    import("@/stores/task-bots/chat-greeting-store"),
    import("@/stores/composer/composer-run-settings-store"),
    import("@/lib/host/query-invalidator"),
    import("@/components/task-bots/chat-greeting-watcher"),
    import("@/components/epic-canvas/snapshots/snapshot-loading-context-value"),
    import("@traycer-clients/shared/host-transport/host-messenger"),
  ]);

  // The task's session is stamped with the harness's own host id.
  const hostId = "test-host";
  const hostEntry = { ...mockLocalHostEntry, hostId };
  const createChatRequests: CreateChatRequestV17[] = [];
  const archiveRequests: SetChatArchivedRequest[] = [];
  const stopRequests: App["stopRequests"] = [];
  const stopFrames: App["stopFrames"] = [];
  const heldCreates: Array<() => void> = [];
  let answerExtra: { greetingStarted?: boolean } = {};
  const handshake = new Map<string, SchemaVersion>([
    ["epic.createChat", { major: 1, minor: 6 }],
  ]);
  const messenger = new FloorEnforcingMessenger<HostRpcRegistry>(
    {
      registry: hostRpcRegistry,
      requestId: () => `start-thread-${String(createChatRequests.length)}`,
      handlers: {
        "worktree.listBindingsForEpic": () => ({
          rows: [],
          folderlessCwd: null,
        }),
        "epic.createChat": (request: CreateChatRequestV17) => {
          createChatRequests.push(request);
          if (
            typeof createChat === "object" &&
            request.greeting !== undefined
          ) {
            throw new HostRpcErrorClass({
              code: createChat.refuseGreetingWith,
              message: "The host refused this create. Nothing was changed.",
              requestId: "greeting-refused",
              method: "epic.createChat",
              fatalDetails: null,
            });
          }
          if (createChat === "never") return new Promise(() => undefined);
          if (
            createChat === "store-not-ready" ||
            createChat === "task-updating"
          ) {
            throw new HostRpcErrorClass({
              code: REFUSAL_CODES[createChat],
              message: "The host refused this create. Nothing was changed.",
              requestId: createChat,
              method: "epic.createChat",
              fatalDetails: null,
            });
          }
          if (createChat === "held") {
            return new Promise<{ chatId: string; greetingStarted?: boolean }>(
              (resolve) => {
                heldCreates.push(() =>
                  resolve({ chatId: request.chatId, ...answerExtra }),
                );
              },
            );
          }
          return { chatId: request.chatId, ...answerExtra };
        },
        "agent.stop": (request: {
          readonly epicId: string;
          readonly agentId: string;
          readonly cascade: boolean;
        }) => {
          stopRequests.push(request);
          return { stoppedAgentIds: [request.agentId] };
        },
        "epic.setChatArchived": (request: SetChatArchivedRequest) => {
          archiveRequests.push(request);
          return { updated: true, outcome: "applied" as const };
        },
        "epic.listChatRecords": () => ({
          kind: "snapshot" as const,
          publicationRedirectRevision: null,
          listStamp: null,
          chats: [],
        }),
      },
    },
    handshake,
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const spine = new HostClientClass<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => hostEntryFor(id, hostEntry),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "start-thread-token",
    }),
  );
  spineRef.value = spine;
  for (const negotiatedHostId of [hostId, OTHER_HOST_ID]) {
    manifests.recordNegotiatedHostManifest(negotiatedHostId, {
      "epic.createChat": { major: 1, minor: 6, supportedMajors: [1] },
      "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
    });
  }
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
      { userId: OWNER_ID, username: OWNER_ID },
      [],
    );

  const epic = newEmptyEpicSession(TASK_ID, hostId);
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    canvas.resolveTabIdForEpic(TASK_ID) ?? canvas.openEpicTab(TASK_ID, "Task");
  const sessionClient = spine.createRequester(hostEntry);

  return {
    tabId,
    createChatRequests,
    archiveRequests,
    answerCreates: () => {
      for (const answer of heldCreates.splice(0)) answer();
    },
    runOlderTraycerOnTaskHost: () => {
      manifests.recordNegotiatedHostManifest(
        hostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 6 },
        }),
      );
    },
    runOlderTraycerOn: (olderHostId) => {
      manifests.recordNegotiatedHostManifest(
        olderHostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor: 6 },
        }),
      );
    },
    nameBotUnchecked: () => {
      act(() => {
        epic.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: {
              runId: 1,
              quiet: false,
              outcome: "done",
              reason: null,
              kindlessAreUpdating: false,
              exemptChatIds: [],
              uncheckedChatIds: [{ ownerUserId: OWNER_ID, chatId: BOT_ID }],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
            },
            lastFinished: null,
          },
        });
      });
    },
    createTaskBot: () => {
      return startThread.createTaskBot(TASK_ID);
    },
    startFreshThread: () => {
      startThread.startFreshThread(TASK_ID, BOT_ID);
    },
    sideConversationOf: (chatId, chatHostId) =>
      startThread.sideConversationOf(TASK_ID, chatId, chatHostId),
    taskHostId: hostId,
    connectionNegotiatesCreateChat: (minor) => {
      handshake.set("epic.createChat", { major: 1, minor });
    },
    negotiateCreateChat: (negotiatedHostId, minor) => {
      manifests.recordNegotiatedHostManifest(
        negotiatedHostId,
        manifestOf(BASE_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor },
        }),
      );
    },
    startThreadFrom: (messageId, text) => {
      startThread.createBotThread(TASK_ID, BOT_ID, {
        messageId,
        at: 1_000,
        text,
      });
    },
    threadDisplayTitle: startThread.threadDisplayTitle,
    recordBotGreeting: (chatId) => {
      recordChatGreeting({
        chatId,
        taskId: TASK_ID,
        script: "bot",
        mode: "fixed",
        at: Date.now(),
        opensInTabId: null,
      });
    },
    negotiateCreateChatOnTaskHost: (minor) => {
      manifests.recordNegotiatedHostManifest(hostId, {
        "epic.createChat": { major: 1, minor, supportedMajors: [1] },
        "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
      });
    },
    forgetNegotiated: () => {
      manifests.resetNegotiatedManifests();
    },
    answerCreatesWith: (extra) => {
      answerExtra = extra;
    },
    rememberTaskSettings: (model) => {
      useComposerRunSettingsStore.getState().setEpicRunSettings(
        TASK_ID,
        hostId,
        {
          harnessId: "claude",
          model,
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
          ultracode: false,
        },
        1,
      );
    },
    greetingMode: (chatId) => readChatGreeting(chatId)?.mode ?? null,
    greetingStarted: (chatId) =>
      readChatGreeting(chatId)?.greetingStarted ?? null,
    unsettledOnHost: (chatId) =>
      readChatGreeting(chatId)?.unsettledOnHostId ?? null,
    stopRequests,
    stopFrames,
    setSessionRows: (chatId, rows, activity) => {
      const session = chatRegistry
        .getChatSessionRegistry()
        .peek(TASK_ID, chatId, hostId);
      if (session === null) throw new Error("the chat has no session");
      const content: JsonContent = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hi" }] },
        ],
      };
      const messages = rows.map((row, index): OpenMessage => {
        const person = row === "person";
        return {
          role: "user",
          messageId: person
            ? `person-${String(index)}`
            : botGreetingMessageId(chatId),
          sender: person
            ? { type: "user", userId: OWNER_ID }
            : {
                type: "agent",
                harnessId: "claude",
                agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
                displayName: null,
                reply: { expectsReply: false },
                inReplyTo: null,
              },
          message: { kind: "user", content, browserAnnotations: [] },
          timestamp: index + 1,
          sessionAnchor: null,
        };
      });
      const running = activity.turn !== "none";
      const turnMessageId = {
        none: null,
        greeting: botGreetingMessageId(chatId),
        "peer-job": "peer-job-message",
        "no-message-id": null,
      }[activity.turn];
      const activeTurn: ChatActiveTurn | null = running
        ? {
            turnId: `turn-of-${activity.turn}`,
            status: "running",
            harnessId: "claude",
            model: "claude-test-model",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
            userMessageId: turnMessageId,
            startedAt: 1,
            updatedAt: 1,
            sameTurnSteeringSupported: false,
          }
        : null;
      const pendingUserMessages: PendingUserMessage[] =
        activity.pendingHumanSend
          ? [
              {
                clientActionId: "pending-send",
                messageId: "pending-send-message",
                content,
                attachments: [],
                sender: { type: "user", userId: OWNER_ID },
                settings: {
                  harnessId: "claude",
                  model: "claude-test-model",
                  permissionMode: "supervised",
                  reasoningEffort: null,
                  serviceTier: null,
                  agentMode: "regular",
                  profileId: null,
                  ultracode: false,
                },
                timestamp: 9,
                restore: { content, browserAnnotations: [] },
                accountContext: { type: "PERSONAL" },
                deliveryPolicy: null,
                restoreWorktreeIntent: null,
              },
            ]
          : [];
      session.store.setState((state) => ({
        snapshotLoaded: true,
        access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
        messages,
        transcriptWindow: { ...state.transcriptWindow, rowCount: rows.length },
        runStatus: running ? "running" : "idle",
        turnInProgress: running,
        activeTurn,
        pendingUserMessages,
      }));
    },
    openChatTabAs: (chatId, instanceId) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: chatId,
        instanceId,
        type: "chat",
        name: "Chat",
        hostId,
      });
    },
    closeTabInstance: (instanceId) => {
      act(() => {
        closeTaskTile(TASK_ID, tabId, instanceId);
      });
    },
    signInAs: (userName) => {
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: OWNER_ID, userName, email: `${OWNER_ID}@test.dev` },
          { userId: OWNER_ID, username: OWNER_ID },
          [],
        );
    },
    putRows: (rows) => {
      const state = epic.store.getState();
      state.applyChatRecords(
        rows.map((row) => row(hostId)),
        state.peekChatIngestSeq(),
      );
    },
    markChatListAnswered: () => {
      epic.store.getState().markChatRecordListAuthoritative();
    },
    openChatTab: (chatId) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: chatId,
        instanceId: `inst-${chatId}`,
        type: "chat",
        name: "Chat",
        hostId,
      });
    },
    acquireSession: (chatId) => {
      const captured: { value: ChatStreamCallbacks | null } = { value: null };
      chatRegistry
        .getChatSessionRegistry()
        .acquire(
          { epicId: TASK_ID, chatId, hostId, scopeKey: SCOPE_KEY },
          (epicId, sessionChatId) =>
            createChatSessionStore({
              environment: CHAT_STORE_TEST_ENVIRONMENT,
              hostId,
              epicId,
              chatId: sessionChatId,
              userId: OWNER_ID,
              onAuthError: null,
              onProviderAuthError: null,
              wakeTransport: null,
              streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
              streamClientFactory: (_epicId, _chatId, callbacks) => {
                captured.value = callbacks;
                return {
                  sendAction: (frame) => {
                    if (frame.kind === "stop") {
                      stopFrames.push({ turnId: frame.turnId });
                    }
                  },
                  sameTurnSteeringProtocolSupported: () => true,
                  draftBlobBridgeSupported: () => true,
                  requestTranscriptRange: () => undefined,
                  requestResnapshot: () => undefined,
                  close: () => undefined,
                };
              },
            }),
        );
      return {
        openConnection: () => {
          const callbacks = captured.value;
          if (callbacks === null) throw new Error("stream never opened");
          callbacks.onConnectionStatus("open", null, null, null);
        },
        loadEmpty: () => {
          const callbacks = captured.value;
          if (callbacks === null) throw new Error("stream never opened");
          const chat: Chat = {
            id: chatId,
            parentId: null,
            userId: OWNER_ID,
            hostId,
            title: "",
            createdAt: 1,
            updatedAt: 1,
            isTitleEditedByUser: false,
            settings: null,
            activeSessionChain: null,
            claudePendingWakes: [],
            messages: [],
            events: [],
            archivedAt: null,
            pinnedUserProviderHandle: null,
            lastDeliveredRolesDigest: null,
          };
          callbacks.onConnectionStatus("open", null, null, null);
          callbacks.onSnapshot({
            kind: "snapshot",
            hasBinaryPayload: false,
            epicId: TASK_ID,
            chatId,
            snapshot: {
              chat,
              access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
              queue: { status: "idle", items: [] },
              runStatus: "idle",
              sendWouldQueue: false,
              activeTurn: null,
              pendingApprovals: [],
              pendingInterviews: [],
              pendingRequests: [],
              worktreeBinding: null,
              missingWorktreePaths: [],
              pendingFileEditApprovals: [],
              accumulatedFileChanges: [],
              managedCommands: [],
              heldUpdates: [],
              portForwards: [],
            },
          });
        },
      };
    },
    taskChatIds: () => epic.store.getState().chats.allIds.slice(),
    isLiveChat: (chatId) => {
      const chats = epic.store.getState().chats.byId;
      return Object.hasOwn(chats, chatId) && chats[chatId].archivedAt === null;
    },
    chatTabIds: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) return [];
      return collectPanes(tabCanvas.root)
        .flatMap((pane) => pane.tabInstanceIds)
        .flatMap((instanceId) => {
          const ref = tabCanvas.tilesByInstanceId[instanceId];
          return ref !== undefined && ref.type === "chat" ? [ref.id] : [];
        });
    },
    openBotsPaneTab: (chatId) => {
      useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
        id: chatId,
        instanceId: `inst-${chatId}`,
        type: "chat",
        name: "Bot",
        hostId,
      });
    },
    closeTask: () => {
      useEpicCanvasStore.getState().closeTab(tabId);
    },
    reopenTask: () => {
      useEpicCanvasStore.getState().resolveTargetTabForEpic(TASK_ID, undefined);
    },
    closeChatTab: (chatId) => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) throw new Error("the task has no canvas");
      const instanceId = Object.entries(tabCanvas.tilesByInstanceId).find(
        ([, ref]) => ref?.type === "chat" && ref.id === chatId,
      )?.[0];
      if (instanceId === undefined) throw new Error(`no tab for ${chatId}`);
      act(() => {
        closeTaskTile(TASK_ID, tabId, instanceId);
      });
    },
    isTaskOpen: () =>
      useEpicCanvasStore.getState().openTabOrder.includes(tabId),
    isTaskActive: () => useEpicCanvasStore.getState().activeTabId === tabId,
    reportChatMigration: (outcome) => {
      const held = epic.store.getState().chatMigration;
      const result = {
        runId: 1,
        quiet: false,
        outcome,
        reason: outcome === "could-not-finish" ? ("storage" as const) : null,
        // The file may still be old on every outcome but `done`.
        kindlessAreUpdating: outcome !== "done",
        exemptChatIds: [],
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
      };
      act(() => {
        epic.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: (held.seq ?? 0) + 1,
            result,
            lastFinished: outcome === "updating" ? held.lastFinished : result,
          },
        });
      });
    },
    botsPaneFrontChatId: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined) return null;
      const frontInstanceId = findPaneByRole(
        tabCanvas.root,
        "bots",
      )?.activeTabId;
      if (frontInstanceId === undefined || frontInstanceId === null)
        return null;
      const ref = tabCanvas.tilesByInstanceId[frontInstanceId];
      return ref !== undefined && ref.type === "chat" ? ref.id : null;
    },
    mountWatcher: () => {
      const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            epicRegistry.EpicSessionContext.Provider,
            { value: epic },
            createElement(
              epicRegistry.EpicSessionHostClientContext.Provider,
              { value: sessionClient },
              createElement(
                snapshotLoading.SnapshotLoadingContext.Provider,
                { value: { snapshotLoaded: true, snapshotFetchError: null } },
                props.children,
              ),
            ),
          ),
        );
      render(createElement(ChatGreetingWatcher, { epicId: TASK_ID, tabId }), {
        wrapper,
      });
    },
    dispose: () => {
      chatRegistry.getChatSessionRegistry().disposeAll();
      epicRegistry.__getOpenEpicRegistryForTests().disposeAll();
      manifests.resetNegotiatedManifests();
      spineRef.value = null;
    },
  };
}

const booted: App[] = [];

export async function boot(createChat: CreateChatAnswer): Promise<App> {
  const app = await bootApp(createChat);
  booted.push(app);
  return app;
}

export async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
  });
}

/** Fake timers for every case, and each booted app taken down after it. */
export function installStartThreadLifecycle(): void {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    for (const app of booted.splice(0)) app.dispose();
    localStorage.clear();
    vi.useRealTimers();
  });
}

export const THREAD_ID = "thread-start-thread";
