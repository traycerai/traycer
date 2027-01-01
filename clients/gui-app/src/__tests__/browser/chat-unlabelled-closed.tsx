import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { runningTurn } from "./chat-tile-reindex-host";
import { QUESTION } from "./chat-interview-fixture";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import {
  EpicSurfaceRoute,
  OnActiveEpicSurface,
} from "@/components/epic-tabs/epic-surface-route";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { FirstLanding } from "@/components/epic-canvas/first-landing";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { epicPathname } from "@/lib/routes";
import { routerAdapterFor } from "@/lib/keybindings/router-adapter";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import {
  createFixtureSessionHostClient,
  fixtureTreeSlice,
} from "./chat-tree-fixture-session";
import { CHAT_SET_ASIDE_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import type { RestoreResultEntry } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { protectOwnedStartupText } from "@/lib/composer/protect-owned-startup-text";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  APP_FONT_WAIT_LIMIT_MS,
  waitForAppFonts,
} from "@/lib/wait-for-app-fonts";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  keepStartupKeys,
  protectStartupKeys,
  bindStartupKeysToChat,
  bindStartupKeysToAccount,
} from "@/lib/composer/startup-keys";
import {
  useLayoutEffect,
  useEffect,
  useReducer,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV100 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  emitOpeningText,
  emitOpeningState,
} from "@/stores/chats/__tests__/opening-text-frames";
import {
  rowSkeletonOf,
  pagedSnapshotOf,
  indexOf,
} from "@/stores/chats/__tests__/paged-chat-frames";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PrewarmedChatSession } from "@/components/epic-canvas/__tests__/prewarmed-chat-session";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { Toaster } from "@/components/ui/sonner";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
  getOpenEpicRegistry,
  handleHostIds,
  type EpicSessionPresentationState,
} from "@/lib/registries/epic-session-registry";
import { registerHostPickerDirectory } from "@/hooks/host/use-host-picker-list";
import { hostQueryKeys, uiQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { parseChatModelLook } from "@/stores/epics/canvas/tile-schema/chat-model-look";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { createPageQueryClient } from "./page-query-client";

/**
 * A CHAT WITH NO STATED KIND, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the stream (which records the frames the app sends) and the host's
 * RPCs are fakes. The chat is listed with no kind, as an older chat is, and
 * this window did not make it: its own host decides whether a person may write
 * to it. The task's status lane has given no answer yet.
 *
 * `window.__unlabelledClosed` is the driver. `browser-tests/chat-unlabelled-
 * closed.spec.ts` types into it, at desktop and phone widths.
 */

interface UnlabelledClosedDriver {
  readonly ready: boolean;
  /** The host's chat migration answer: a done run that named nothing, held. */
  readonly answer: (result: Partial<ChatMigrationResult>) => void;
  /** The status connection is lost: the lane's answer is cleared. */
  readonly clearAnswer: () => void;
  /** The chat's record comes to state the kind it was made as. */
  readonly stateKind: (kind: "bot" | "thread") => void;
  /** This window makes the chat, as a person's new chat. */
  readonly madeHere: () => void;
  /** The task's own computer is known to run an older Traycer. */
  readonly runsOlder: () => void;
  /** The same computer offers the migration's methods. */
  readonly runsCurrent: () => void;
  readonly sent: () => ReadonlyArray<string>;
  readonly editWithRevert: (results: ReadonlyArray<RestoreResultEntry>) => void;
  /** The host's answer to one more undo of this chat's edits. */
  readonly restoreCompleted: (
    results: ReadonlyArray<RestoreResultEntry>,
  ) => void;
}

declare global {
  interface Window {
    __answerRecords?: (empty: boolean) => void;
    __taskReady?: () => void;
    __mountTask?: () => void;
    __activateHistoryTask?: (active: boolean) => void;
    __counts?: () => number[];
    __giveHandle?: () => void;
    __rejectSave?: () => () => (string | number | null)[];
    __allowSave?: () => void;
    __readSaved?: () => string;
    __releaseArtifacts?: () => void;
    __botListReady?: () => void;
    __cancelOpen?: () => void;
    __restoreChat?: {
      stop: () => void;
      arrive: () => void;
      question: () => void;
      directory: () => void;
      folders: () => void;
      models: () => void;
      present: () => void;
      bindings: () => void;
      refuse: () => void;
      fatal: () => void;
      claim: () => void;
      saved: () => string;
      actions: () => string;
    };
    __unlabelledClosed?: UnlabelledClosedDriver;
    __chatReturn?: {
      change: (kind: "establishing" | "ready", targetHostId: string) => void;
      blurToBody: () => void;
      openDialog: () => void;
      closeDialog: () => void;
      blurWindow: () => void;
      switchAway: () => void;
      switchBack: () => void;
    };
  }
}

const options = new URLSearchParams(location.search);
const OWNER_ID = "owner-unlabelled-closed";
const EPIC_ID = options.has("fixed")
  ? assistantTaskIdFor(OWNER_ID)
  : "epic-unlabelled-closed";
function heldArtifactPage() {
  if (!options.has("holdArtifacts")) return null;
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
  if (options.has("plan"))
    lane.upsert([entryOf("plan", { title: "Rollout plan" })]);
  window.__releaseArtifacts = () => lane.flush();
  return createArtifactIndexSession({
    epicId: EPIC_ID,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: queueMicrotask,
    now: () => 0,
  });
}
const heldIndex = heldArtifactPage();
const CHAT_ID = "chat-unlabelled-closed";
const OTHER_ID = "chat-other-bot";

const HOST_ID = "host-unlabelled-closed";
const changedPaths = [
  "launch",
  "checklist",
  "schedule",
  "speakers",
  "tickets",
  "venue",
]
  .slice(0, Number(options.get("undoFiles")))
  .map((name) => "/fixture/project/notes/" + name + ".md");
const returnFocus = options.has("returnFocus");

const holdReads = new URLSearchParams(location.search).has("holdReads");
const directory = Promise.withResolvers<void>();
const bindings = Promise.withResolvers<void>();
const folders = Promise.withResolvers<void>();
const models = Promise.withResolvers<void>();

const restoring = options.has("restore");
const copy = options.has("copy");
let claim = () => {};
if (options.has("typed")) {
  keepStartupKeys(window);
  bindStartupKeysToAccount(OWNER_ID);
  const tile = {
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    viewTabId: "tab-unlabelled-closed",
    tileInstanceId: "inst-unlabelled-closed",
  };
  bindStartupKeysToChat({
    ...tile,
    hostId: HOST_ID,
    localDraftOwnerUserId: OWNER_ID,
  });
  window.__rejectSave = () => {
    const saved: string[] = [];
    let retries = 0;
    protectStartupKeys(tile, {
      hostId: HOST_ID,
      userId: OWNER_ID,
      canSave: () => true,
      save: (text) => {
        saved.push(text);
        return () => {
          retries++;
          return true;
        };
      },
    });
    return () => [
      useEpicCanvasStore.getState().canvasByTabId[tile.viewTabId]
        ?.activePaneId ?? null,
      retries,
      ...saved,
    ];
  };
  let claimed = !options.has("holdClaim");
  function install() {
    protectOwnedStartupText(
      { tile, hostId: HOST_ID, userId: OWNER_ID },
      () => claimed,
    );
  }
  if (!options.has("foreign")) install();
  claim = () => {
    claimed = true;
    install();
  };
}

const PROFILE_ID = options.has("personal") ? "personal-account" : null;
const actions: unknown[] = [];
const sentFrames: string[] = [];
let undos = 0;
/** When the transcript's message was written. */
const SENT_AT = Date.UTC(2026, 11, 4, 9, 30);
const activeTurn = options.has("running")
  ? runningTurn("turn-1", "message-1", SENT_AT)
  : null;

let stream: ChatStreamCallbacks | null = null;
let currentChatRole: ChatRoleFact = { kind: "pending" };
let currentAccessVerdict: ChatAccessVerdict = {
  kind: "unavailable",
  reason: "missing-chat-facts",
};
let currentPublication: ChatPublicationFact = {
  kind: "owed",
  reason: "unlabelled",
  disposition: "retryable",
};

function emitAccessState(next: {
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict;
  readonly publication: ChatPublicationFact;
}): void {
  currentChatRole = next.chatRole;
  currentAccessVerdict = next.accessVerdict;
  currentPublication = next.publication;
  stream?.onAccessPublicationChanged({
    kind: "accessPublicationChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chatRole: currentChatRole,
    accessVerdict: currentAccessVerdict,
    publication: currentPublication,
  });
}

function sendSnapshot(callbacks: ChatStreamCallbacks, chatId: string): void {
  const other = chatId === OTHER_ID;
  const long = !other && options.has("long");
  const lastMessage = other
    ? "The previous conversation"
    : "An earlier message";
  if (options.has("caret")) {
    useComposerDraftStore.getState().setSnapshot(
      { epicId: EPIC_ID, chatId: CHAT_ID },
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "abcd" }] },
        ],
      },
      { from: 3, to: 3 },
    );
  }
  if (options.has("foreign")) {
    const tile = { epicId: EPIC_ID, chatId: CHAT_ID };
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(tile)]: {
          ...readComposerDraftSnapshot(tile),
          origin: "replica",
          ownerHostId: "another-host",
        },
      },
    });
  }
  callbacks.onConnectionStatus("open", null, null, null);
  const frame: Parameters<ChatStreamCallbacks["onSnapshot"]>[0] = {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: chatId,
        parentId: null,
        userId: copy ? "another-owner" : OWNER_ID,
        hostId: HOST_ID,
        title: "An older chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: options.has("missing")
          ? null
          : {
              ultracode: options.has("ultracode"),
              harnessId: "claude",
              model: "claude-sonnet-4-5",
              permissionMode: options.has("auto") ? "auto" : "supervised",
              reasoningEffort: options.has("personal") ? "high" : null,
              serviceTier: options.has("personal") ? "fast" : null,
              agentMode: "regular",
              profileId: PROFILE_ID,
            },
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: options.has("empty")
          ? []
          : Array.from({ length: long ? 35 : 1 }, (_, index) => ({
              role: "user" as const,
              messageId: other
                ? "other-message"
                : "message-" + String(index + 1),
              sender: { type: "user" as const, userId: OWNER_ID },
              message: {
                kind: "user" as const,
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        {
                          type: "text",
                          text:
                            long && index !== 34
                              ? "Earlier request " + String(index + 1)
                              : lastMessage,
                        },
                      ],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: SENT_AT + index,
              sessionAnchor: null,
            })),
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: copy
        ? { role: "viewer", ownerUserId: "another-owner", canAct: false }
        : { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: currentChatRole,
      accessVerdict: currentAccessVerdict,
      publication: currentPublication,
      queue: { status: "idle", items: [] },
      runStatus: activeTurn ? "running" : "idle",
      turnInProgress: activeTurn !== null,
      sendWouldQueue: activeTurn !== null,
      activeTurn,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: options.has("inherit")
        ? null
        : {
            entries: [
              {
                workspacePath: "/fixture/project",
                mode: "local",
                worktreePath: null,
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
      ...(options.has("folderless")
        ? {
            worktreeBinding: {
              entries: [],
              workspaceMode: "folderless" as const,
            },
          }
        : {}),
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: changedPaths.map((filePath) => ({
        filePath,
        operation: "edit" as const,
        diffSource: "snapshot" as const,
        beforeContent: "First draft",
        afterContent: "Updated draft",
        reason: "snapshot" as const,
        undoable: true,
        artifact: null,
      })),
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  };
  deliverSnapshot(callbacks, frame);
}

function deliverSnapshot(
  callbacks: ChatStreamCallbacks,
  frame: Parameters<ChatStreamCallbacks["onSnapshot"]>[0],
) {
  const { chatId } = frame;
  if (chatId === CHAT_ID && options.has("interview")) {
    const { snapshot } = frame;
    const { chat } = snapshot;
    callbacks.onSnapshot({
      ...frame,
      snapshot: {
        ...snapshot,
        chat: { ...chat, messages: [...chat.messages, QUESTION] },
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      },
    });
    return;
  }
  if (chatId === CHAT_ID && options.has("ahead")) {
    const messages = frame.snapshot.chat.messages;
    const chat = {
      messages,
      skeleton: rowSkeletonOf(chatId, messages),
      epoch: 1,
      focused: false,
    };
    emitOpeningText(callbacks, pagedSnapshotOf(frame, chat, 0), []);
    callbacks.onSkeletonChunk(indexOf(frame, chat));
  } else callbacks.onSnapshot(frame);
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

let sessions = 0;
__setChatStreamClientFactoryForTests((_epicId, chatId, callbacks) => {
  sessions++;
  if (chatId === CHAT_ID) stream = callbacks;
  if (restoring && chatId === CHAT_ID) {
    window.__restoreChat = {
      actions: () => JSON.stringify(actions),
      claim,
      fatal: () =>
        callbacks.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: CHAT_SET_ASIDE_CODE,
              reason: "Set aside",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        ),
      stop: () => callbacks.onConnectionStatus("closed", null, null, null),
      arrive: () => sendSnapshot(callbacks, chatId),
      question: () =>
        emitOpeningState(callbacks, { epicId: EPIC_ID, chatId }, "questioned"),
      directory: () => directory.resolve(),
      folders: () => folders.resolve(),
      models: () => models.resolve(),
      present: () => present(),
      bindings: () => bindings.resolve(),
      refuse: () =>
        setResult({
          setAsideChatIds: [{ ownerUserId: OWNER_ID, chatId: CHAT_ID }],
        }),
      saved: () =>
        JSON.stringify(
          readComposerDraftSnapshot({ epicId: EPIC_ID, chatId: CHAT_ID })
            .content,
        ),
    };
  } else setTimeout(() => sendSnapshot(callbacks, chatId), 0);
  return {
    sendAction: (frame) => {
      sentFrames.push(frame.kind);
      actions.push(frame);
    },
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

const SESSION = openStoreForTestAtHost(
  {
    epicId: EPIC_ID,
    userId: OWNER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
if (!options.has("arm")) getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

const NO_REASON: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

let seq = 0;

function setResult(result: Partial<ChatMigrationResult>): void {
  seq += 1;
  SESSION.store.setState({
    chatMigration: {
      generation: "unlabelled-closed-generation",
      seq,
      result: { ...NO_REASON, ...result },
      lastFinished: null,
    },
  });
}

// The chat as the task lists it, on the status lane's host.
function listChat(chatKind: "bot" | "thread" | null, revision: number): void {
  const record = {
    chatId: CHAT_ID,
    ownerUserId: copy ? "another-owner" : OWNER_ID,
    originHostId: HOST_ID,
    title: "An older chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    ...(chatKind === null
      ? {}
      : { chatKind, oldHistory: { version: 1, state: "unfolded" } as const }),
  } as const;
  const chats = options.has("sibling")
    ? [record, { ...record, chatId: OTHER_ID }]
    : [record];
  SESSION.store.getState().applyChatRecords(chats, null);
}
const landing = options.has("landing");
if (!landing) listChat(restoring ? "bot" : null, 1);
if (restoring) {
  emitAccessState({
    chatRole: { kind: "bot" },
    accessVerdict: copy
      ? { kind: "refused", code: "read-only-pool" }
      : { kind: "allowed" },
    publication: { kind: "published" },
  });
  setResult({});
}

const CURRENT_METHODS = options.has("previewUndo")
  ? ([...BRANCH_COMPUTER_METHODS, "chat.previewUndo"] as const)
  : BRANCH_COMPUTER_METHODS;
if (options.has("auto") || options.has("previewUndo"))
  recordNegotiatedHostManifest(
    HOST_ID,
    Object.fromEntries(
      CURRENT_METHODS.map((method) => [
        method,
        method === "agent.gui.listHarnesses"
          ? agentGuiListHarnessesV100.schemaVersion
          : { major: 1, minor: 0 },
      ]),
    ),
  );
else recordNegotiatedHostMethods(HOST_ID, CURRENT_METHODS);
useDesktopDialogStore.setState({ reportIssueAvailable: true });

const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
});

const MODEL = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "claude-sonnet-4-5",
  label: options.has("longLabel")
    ? "Sonnet with an unusually long provider name and a long version number"
    : "Sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: options.has("personal")
    ? [{ id: "high", label: "High", description: null }]
    : [],
  defaultServiceTier: null,
  supportedServiceTiers: options.has("personal")
    ? [{ id: "fast", label: "Fast", description: null }]
    : [],
  metadata: options.has("ultracode") ? { ultracodeOffered: true } : {},
});

/** What the tab kept of the pick, or its name alone as an earlier app did. */
const MODEL_LABEL = parseChatModelLook({
  key: JSON.stringify([
    OWNER_ID,
    OWNER_ID,
    EPIC_ID,
    "tab-unlabelled-closed",
    "inst-unlabelled-closed",
    CHAT_ID,
    HOST_ID,
    HOST_ID,
    "claude",
    PROFILE_ID,
    MODEL.slug,
  ]),
  label: MODEL.label,
  ...(options.has("personal") && !options.has("nameOnly")
    ? {
        model: {
          ...MODEL,
          ...(options.has("stale")
            ? {
                supportedReasoningEfforts: [
                  { id: "high", label: "Highest", description: null },
                ],
              }
            : {}),
          // A row from before the chat's effort and speed were offered.
          ...(options.has("olderRow")
            ? {
                defaultReasoningEffort: "low",
                supportedReasoningEfforts: [
                  { id: "low", label: "Low", description: null },
                ],
                supportedServiceTiers: [],
              }
            : {}),
        },
        account: {
          profileId: "personal-account",
          accentColor: null,
          label: options.has("stale") ? "Old name" : "Work",
        },
      }
    : {}),
});

const queryClient = createPageQueryClient();

const providers = {
  providers: options.has("personal")
    ? [
        providerState({
          providerId: "claude-code",
          authStatus: "authenticated",
          profiles: [
            legacyProfile({
              profileId: "personal-account",
              label: "Work",
              kind: "managed",
              enabled: true,
              authStatus: "authenticated",
            }),
          ],
        }),
      ]
    : [],
  native: null,
};
if (!holdReads) {
  queryClient.setQueryData(
    hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
    { harnesses: [HARNESS] },
  );
  queryClient.setQueryData(
    hostQueryKeys.method(HOST_ID, "providers.list", { native: null }),
    providers,
  );
}
const modelKey = hostQueryKeys.method(HOST_ID, "agent.gui.listModels", {
  ...(PROFILE_ID === null ? {} : { profileId: PROFILE_ID }),
  harnessId: "claude",
  workingDirectory: null,
});
const catalog = { harnessId: "claude" as const, models: [MODEL] };
if (!holdReads) queryClient.setQueryData(modelKey, catalog);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `chat-unlabelled-closed-${String(++requestCounter)}`,
    handlers: {
      "chat.previewUndo": () => ({
        changes: changedPaths.map((filePath) => ({ filePath, artifact: null })),
      }),
      "agent.gui.listHarnesses": async () => {
        if (holdReads) await models.promise;
        return { harnesses: [HARNESS] };
      },
      "providers.list": async () => {
        if (holdReads) await models.promise;
        return providers;
      },
      "epic.updateChatRunSettings": () => {
        actions.push("updateChatRunSettings");
        return { updated: true };
      },
      "agent.gui.listModels": async ({ harnessId }) => {
        if (holdReads) await models.promise;
        return { ...catalog, harnessId };
      },
      "worktree.listBindingsForEpic": async () => {
        if (options.has("inherit")) await bindings.promise;
        return {
          folderlessCwd: null,
          rows: [
            {
              hostId: HOST_ID,
              runningDir: "/fixture/project",
              workspacePath: "/fixture/project",
              worktreePath: null,
              mode: "local",
              isGitRepo: true,
              repoIdentifier: null,
              branch: null,
              isPrimary: true,
              isImported: false,
              setupState: "not_required",
              disabledReason: null,
              sources: [],
              isGitResolvePending: false,
            },
          ],
        };
      },
      "worktree.listByWorkspacePaths": async () => {
        if (holdReads) await folders.promise;
        return {
          workspaces: [
            {
              workspacePath: "/fixture/project",
              isGitRepo: false,
              repoIdentifier: null,
              mainBranch: null,
              worktrees: [],
              scripts: null,
              repoBranchPrefix: { status: "absent" as const },
              resolvedAt: null,
              presence: "present" as const,
            },
          ],
          scriptsAtRefs: [],
        };
      },
    },
  });

/** Holds the page back until the host client can send a request. */
export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    if (holdReads) {
      const id = registerHostPickerDirectory(binding.directory);
      void queryClient.fetchQuery({
        queryKey: uiQueryKeys.hostPicker(id),
        queryFn: async () => {
          await directory.promise;
          return binding.directory.list();
        },
      });
    }
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

let present = () => {};
function RestoredPane(props: { readonly children: ReactNode }) {
  const [visible, setVisible] = useState(!options.has("background"));
  useLayoutEffect(() => {
    present = () => setVisible(true);
  }, []);
  return (
    <PaneVisibilityContext value={visible}>
      <div className={visible ? "contents" : "hidden"}>{props.children}</div>
    </PaneVisibilityContext>
  );
}

if (options.has("saved")) {
  saveChatTabState({
    identity: chatViewPersistenceIdentity(
      {
        tileInstanceId: "inst-unlabelled-closed",
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: HOST_ID,
      },
      true,
    ),
    mode: "free-scrolling",
    anchorMessageId: "message-10",
    anchorRowKey: "message-10",
    anchorIndex: 9,
    offset: 0,
  });
}
const tabId = "tab-unlabelled-closed";
const node = {
  id: CHAT_ID,
  instanceId: "inst-unlabelled-closed",
  type: "chat" as const,
  name: "An older chat",
  hostId: HOST_ID,

  ...(options.has("known") && MODEL_LABEL !== null
    ? { modelLabel: MODEL_LABEL }
    : {}),
};
const returnOtherNode = {
  ...node,
  id: OTHER_ID,
  instanceId: "return-other-tile",
  name: "Other conversation",
};
// A second bot is selected for the first time after the task has already
// received its messages. Only the selected chat has ever had a tile.
function SiblingSwitch() {
  const [selected, select] = useReducer((chosen: boolean) => !chosen, false);
  const current = selected
    ? node
    : { ...node, id: OTHER_ID, instanceId: "other-tile" };
  return (
    <>
      <PrewarmedChatSession
        epicId={EPIC_ID}
        chatId={CHAT_ID}
        hostId={HOST_ID}
      />
      <button
        type="button"
        className="absolute top-0 left-0 z-50"
        onClick={select}
      >
        Switch bot
      </button>
      <ChatTile
        node={current}
        viewTabId={tabId}
        tileId="pane-unlabelled-closed"
        isActive
      />
    </>
  );
}

const tabs = [
  ...Array.from({ length: options.has("overflow") ? 14 : 0 }, (_, n) => ({
    ...node,
    ...(options.has("fixed") && n === 0
      ? { chatMark: { kind: "bot" as const, appearance: null } }
      : {}),
    id: "other-" + String(n),
    instanceId: "i-" + String(n),
    name: options.has("pair")
      ? "The other open conversation with a very long name that exceeds the width of this tile"
      : "Earlier conversation " + String(n),
  })),
  { ...node, chatMark: { kind: "bot" as const, appearance: null } },
  ...(returnFocus ? [returnOtherNode] : []),
];
if (options.has("shell")) {
  window.__allowSave = () => claim();
  window.__readSaved = () =>
    JSON.stringify(
      readComposerDraftSnapshot({ epicId: EPIC_ID, chatId: CHAT_ID }).content,
    );

  useEpicCanvasStore.setState({
    tabsById: { [tabId]: { tabId, epicId: EPIC_ID, name: "Task" } },
    openTabOrder: [tabId],
    activeTabId: tabId,
    canvasByTabId: {
      [tabId]: {
        root: {
          kind: "pane",
          id: "pane",
          activationHistory: [node.instanceId],
          previewTabId: null,
          tabInstanceIds: tabs.map((t) => t.instanceId),
          activeTabId: node.instanceId,
        },
        activePaneId: "pane",
        tilesByInstanceId: Object.fromEntries(
          tabs.map((t) => [t.instanceId, t]),
        ),
        sizesByGroupId: {},
      },
    },
  });
  const task = { kind: "epic" as const, id: tabId };
  useTabsStore.getState().ensurePresent(task);
  useTabsStore.getState().focusRef(task);
  window.__counts = () => [sessions, requestCounter];
  if (options.has("widePhone")) {
    setPhoneLayoutOnly(true);
    if (options.has("pair"))
      useEpicCanvasStore.setState({
        mobileSecondaryTileByTabId: {
          [tabId]: { instanceId: "i-0", transient: false },
        },
      });
  }
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const fixed = options.has("fixed");
  if (canvas?.root?.kind === "pane" && (fixed || options.has("split"))) {
    const root = canvas.root;
    const single = options.has("single");
    const first = {
      ...root,
      id: "other",
      ...(fixed ? { fixed: true as const } : {}),
      activeTabId: "i-0",
      activationHistory: ["i-0"],
      tabInstanceIds: ["i-0"],
    };
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [tabId]: {
          ...canvas,
          root: single
            ? { ...root, fixed: true, tabInstanceIds: [node.instanceId] }
            : {
                kind: "group",
                id: "g",
                direction: "horizontal",
                children: [
                  first,
                  { ...root, tabInstanceIds: root.tabInstanceIds.slice(1) },
                ],
              },
          sizesByGroupId: single ? {} : { g: [0.33, 0.67] },
        },
      },
    });
    if (fixed)
      useTabsStore.setState({
        items: [
          {
            kind: "split",
            id: "side",
            left: { kind: "tab", ref: task },
            right: { kind: "tab", ref: { kind: "epic", id: "another-task" } },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.5,
          },
        ],
        activeItemId: "side",
      });
  }
  if (landing) {
    if (options.has("rail")) {
      const rail = document.createElement("div");
      rail.dataset.tabId = tabId;
      rail.dataset.testid = "landing-rail";
      document.body.append(rail);
      useMobileHeaderStore.getState().setRailSlot(rail);
    }
    useEpicCanvasStore.setState({ canvasByTabId: {} });
    if (options.has("seed") || options.has("closed"))
      useEpicCanvasStore.getState().ensureEmptyPaneInTab(tabId);
    if (options.has("closed"))
      useEpicCanvasStore.getState().retireSeededOpenerPane(tabId);
    SESSION.store.setState({
      chatRecordListAuthoritative: false,
      chatRecordListReaders: 1,
    });
    window.__answerRecords = (empty) => {
      if (options.has("reload")) {
        SESSION.store.setState({
          snapshotLoaded: false,
          reloading: true,
          permissionRole: "editor",
        });
        return;
      }
      if (options.has("projected")) {
        listChat("bot", 1);
        SESSION.store.setState({
          chatRecordListFailed: true,
          lastFocusedArtifactId: CHAT_ID,
          chatRecordListReaders: 0,
          chatRecordListAuthoritative: false,
        });
        return;
      }
      if (options.has("failed")) {
        SESSION.store.setState({
          chatRecordListFailed: true,
          chatRecordListReaders: 0,
        });
        return;
      }
      // Applying records rebuilds the fixture replica's tree. Its worker
      // has no artifact host, so keep the supplied whole-tree snapshot.
      const { tree, artifacts } = SESSION.store.getState();
      if (!empty) listChat("bot", 1);
      if (options.has("filledTree"))
        SESSION.store.setState({ tree, artifacts });
      SESSION.store.setState({ chatRecordListAuthoritative: true });
    };
  }
  SESSION.store.setState({ snapshotLoaded: false });
  window.__taskReady = () => SESSION.store.setState({ snapshotLoaded: true });
  if (options.has("panel")) {
    // The selected chat's record lets the editor open before the complete
    // task listing. The snapshot already answers for whole-tree artifacts.
    recordNegotiatedHostMethods(HOST_ID, [
      ...CURRENT_METHODS,
      "epic.listChatRecords",
      "epic.listCloudChats",
    ]);
    SESSION.store.setState({
      chatRecordListAuthoritative: false,
      artifactRecordMode: {
        pair: heldIndex ? "state2Index1" : "state1",
        authorityEpoch: "epoch",
        replicaGeneration: 1,
        cycle: 1,
      },
    });
    if (options.has("filledTree")) {
      const plan = {
        id: "plan",
        kind: "spec",
        title: "Rollout plan",
        layout: "file",
        folderName: "plan",
        parentId: null,
        artifactRoomId: "plan-room",
        createdAt: 1,
        updatedAt: 1,
        status: null,
        createdManually: false,
      } as const;
      SESSION.store.setState({
        artifacts: { allIds: [plan.id], byId: { plan } },
        tree: fixtureTreeSlice([{ ...plan, type: plan.kind }]),
      });
    }
    window.__botListReady = () =>
      SESSION.store.setState({ chatRecordListAuthoritative: true });
  }
}
function LandingRoute() {
  const focusPaneId = useEpicCanvasStore((state) =>
    options.has("closed")
      ? (state.canvasByTabId[tabId]?.activePaneId ?? undefined)
      : undefined,
  );
  useEpicRouteSynchronization({
    epicId: EPIC_ID,
    tabId,
    focusedAt: undefined,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    focusPaneId,
    focusTileInstanceId: undefined,
  });
  return null;
}

const warmRoute = Promise.withResolvers<void>();

function LandingShell({
  active,
  ready,
}: {
  readonly active: boolean;
  readonly ready: boolean;
}) {
  const task = (
    <FirstLanding epicId={EPIC_ID} tabId={tabId}>
      <EpicShell epicId={EPIC_ID} tabId={tabId} />
      {ready ? (
        <OnActiveEpicSurface>
          <LandingRoute />
        </OnActiveEpicSurface>
      ) : null}
    </FirstLanding>
  );
  if (options.has("warm"))
    return (
      <EpicSurfaceRoute epicId={EPIC_ID} tabId={tabId}>
        {task}
      </EpicSurfaceRoute>
    );
  return (
    <EpicSurfaceActiveContext value={active}>{task}</EpicSurfaceActiveContext>
  );
}

function FirstTask() {
  const [presentation, setPresentation] =
    useState<EpicSessionPresentationState>({
      kind: "ready",
      targetHostId: HOST_ID,
      originalHostId: HOST_ID,
    });
  const [client] = useState(() =>
    createFixtureSessionHostClient({
      queryClient,
      requestId: () => "first-chat",
      bearerToken: "fixture",
      handlers: options.has("panel")
        ? { "epic.listCloudChats": () => ({ chats: [] }) }
        : {},
    }),
  );
  const [open, setOpen] = useState(
    !options.has("firstOpen") && !options.has("arm"),
  );
  const [ready, giveHandle] = useState(!options.has("arm"));
  const [active, activate] = useState(!options.has("history"));
  useLayoutEffect(() => {
    window.__chatReturn = returnFocus
      ? {
          change: (kind, targetHostId) =>
            setPresentation({ kind, targetHostId, originalHostId: HOST_ID }),
          blurToBody: () => {
            document.activeElement instanceof HTMLElement &&
              document.activeElement.blur();
            document.body.focus();
          },
          openDialog: () => {
            document
              .querySelector<HTMLDialogElement>("[data-chat-return-dialog]")
              ?.showModal();
          },
          closeDialog: () => {
            document
              .querySelector<HTMLDialogElement>("[data-chat-return-dialog]")
              ?.close();
          },
          blurWindow: () => window.dispatchEvent(new Event("blur")),
          switchAway: () =>
            useEpicCanvasStore
              .getState()
              .setActiveTileTab(tabId, "pane", returnOtherNode.instanceId),
          switchBack: () =>
            useEpicCanvasStore
              .getState()
              .setActiveTileTab(tabId, "pane", node.instanceId),
        }
      : undefined;
    window.__mountTask = () => setOpen(true);
    window.__activateHistoryTask = options.has("warm")
      ? (ownRoute) => {
          if (ownRoute) warmRoute.resolve();
          else void router.navigate({ to: "/" });
        }
      : activate;
    window.__giveHandle = () => {
      getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);
      giveHandle(true);
    };
  }, []);
  const [cancelled, cancel] = useState(false);
  useEffect(() => {
    if (!options.has("panel")) return;
    window.__cancelOpen = () => cancel(true);
    return () => {
      window.__cancelOpen = undefined;
    };
  }, []);
  if (!open)
    return (
      <button
        className="mt-32"
        type="button"
        onClick={() => {
          setOpen(true);
          if (options.has("warm"))
            void router.navigate({
              href: epicPathname({ epicId: EPIC_ID, tabId }),
            });
        }}
      >
        Open task
      </button>
    );
  return (
    <EpicSessionPresentationContext
      value={
        returnFocus
          ? {
              ...presentation,
              retry: () => undefined,
              openOnOriginalHost: () => undefined,
            }
          : null
      }
    >
      <EpicSessionContext value={ready ? SESSION : null}>
        <EpicSessionHostClientContext value={client}>
          <EpicViewTabContext value={tabId}>
            <RootDndProvider>
              <div className="task-ground-scope canvas-token-scope flex h-safe-dvh w-full">
                {returnFocus ? (
                  <>
                    <button
                      type="button"
                      data-chat-return-interrupt
                      className="absolute left-0 top-0 z-50"
                    >
                      Interrupt chat focus
                    </button>
                    <dialog data-chat-return-dialog>
                      <button
                        type="button"
                        onClick={() =>
                          document
                            .querySelector<HTMLDialogElement>(
                              "[data-chat-return-dialog]",
                            )
                            ?.close()
                        }
                      >
                        Close interrupt dialog
                      </button>
                    </dialog>
                  </>
                ) : null}
                {options.has("panel") ? (
                  <BrowserSessionsProvider epicId={EPIC_ID}>
                    <ArtifactIndexSessionContext
                      value={ready ? heldIndex : null}
                    >
                      <EpicSidebarColumn
                        epicId={EPIC_ID}
                        tabId={tabId}
                        side="left"
                      />
                    </ArtifactIndexSessionContext>
                  </BrowserSessionsProvider>
                ) : null}
                {landing ? (
                  <LandingShell active={active} ready={ready} />
                ) : (
                  !cancelled && <EpicShell epicId={EPIC_ID} tabId={tabId} />
                )}
                <StableTileSurfaceHost
                  renderRecordBody={({ identity }) => {
                    if (
                      !landing &&
                      identity.instanceId !== node.instanceId &&
                      !(
                        returnFocus &&
                        identity.instanceId === returnOtherNode.instanceId
                      )
                    )
                      return <div>Other pane</div>;
                    let tileNode = node;
                    if (landing)
                      tileNode = { ...node, instanceId: identity.instanceId };
                    else if (identity.instanceId === returnOtherNode.instanceId)
                      tileNode = returnOtherNode;
                    return (
                      <ChatTile
                        node={tileNode}
                        viewTabId={tabId}
                        tileId="pane"
                        isActive
                      />
                    );
                  }}
                />
              </div>
            </RootDndProvider>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </EpicSessionPresentationContext>
  );
}
const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      {options.has("shell") ? (
                        <CommandPaletteRouterContext
                          value={routerAdapterFor(router)}
                        >
                          <FirstTask />
                        </CommandPaletteRouterContext>
                      ) : (
                        <RestoredPane>
                          <div className="relative flex h-safe-dvh w-full flex-col bg-canvas text-foreground">
                            {options.has("sibling") ? (
                              <SiblingSwitch />
                            ) : (
                              <ChatTile
                                node={node}
                                viewTabId="tab-unlabelled-closed"
                                tileId="pane-unlabelled-closed"
                                isActive
                              />
                            )}
                          </div>
                        </RestoredPane>
                      )}
                      <Toaster />
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const taskRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/epics/$epicId/$tabId",
  loader: () => warmRoute.promise,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, taskRoute]),
  history: landing
    ? createPersistentMemoryHistory("/", null)
    : createMemoryHistory({ initialEntries: ["/"] }),
});
const root = createRoot(container);
// The app renders only once its font is ready, so the fixture does too.
void waitForAppFonts(document.fonts, APP_FONT_WAIT_LIMIT_MS).then(() => {
  root.render(<RouterProvider router={router} />);
});

window.__unlabelledClosed = {
  ready: true,
  answer: (result) => {
    setResult(result);
    if (result.kindlessAreUpdating === true) {
      emitAccessState({
        chatRole: { kind: "historical", historical: { state: "updating" } },
        accessVerdict: { kind: "refused", code: "updating" },
        publication: {
          kind: "owed",
          reason: "unlabelled",
          disposition: "retryable",
        },
      });
    }
  },
  clearAnswer: () => {
    SESSION.store.setState({
      chatMigration: {
        generation: null,
        seq: null,
        result: null,
        lastFinished: null,
      },
    });
    emitAccessState({
      chatRole: { kind: "pending" },
      accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
      publication: {
        kind: "owed",
        reason: "unlabelled",
        disposition: "retryable",
      },
    });
  },
  stateKind: (kind) => {
    listChat(kind, 2);
    emitAccessState({
      chatRole: { kind },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  madeHere: () => {
    noteChatCreatedHere(CHAT_ID);
  },
  runsOlder: () => {
    recordNegotiatedHostMethods(HOST_ID, BASE_COMPUTER_METHODS);
    emitAccessState({
      chatRole: currentChatRole,
      accessVerdict: { kind: "unavailable", reason: "older-host" },
      publication: currentPublication,
    });
  },
  runsCurrent: () => {
    recordNegotiatedHostMethods(HOST_ID, CURRENT_METHODS);
    emitAccessState({
      chatRole: currentChatRole,
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
    });
  },
  sent: () => [...sentFrames],
  editWithRevert: (results) => {
    const state = getChatSessionRegistry()
      .peek(EPIC_ID, CHAT_ID, HOST_ID)
      ?.store.getState();
    if (!state?.chat?.settings) throw new Error("Chat not ready");
    const id = state.editUserMessage({
      targetMessageId: "message-1",
      content: sendable({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Revise the launch notes" }],
          },
        ],
      }),
      keptAnnotationIds: null,
      sender: { type: "user", userId: OWNER_ID },
      settings: state.chat.settings,
      revertFileChanges: true,
      revertArtifacts: false,
    });
    if (id === null) throw new Error("Edit was refused");
    stream?.onRestoreCompleted({
      kind: "restoreCompleted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      checkpointId: id.clientActionId,
      finishedAt: SENT_AT + ++undos,
      results: [...results],
    });
  },
  restoreCompleted: (results) => {
    stream?.onRestoreCompleted({
      kind: "restoreCompleted",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      checkpointId: "checkpoint-1",
      finishedAt: SENT_AT + ++undos,
      results: [...results],
    });
  },
};
