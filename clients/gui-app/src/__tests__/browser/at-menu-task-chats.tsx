import { useSyncExternalStore, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatReadOnlyReasonContext } from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { ChatComposer } from "@/components/chat/composer/chat-composer";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  sampleNoop,
} from "@/components/sample-workspace/sample-workspace-scene";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { ThemeProvider } from "@/providers/theme-provider";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { Editor } from "@tiptap/core";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { setMobileApp } from "@/lib/mobile-app";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A task's @ menu over real task chats and the real ChatComposer. The URL's
 * `chat` query chooses the one composer mounted in the task's bots pane.
 */
interface WorkerBotProbe {
  readonly ready: true;
  /** The chats mentioned in a bot's message box, in order. */
  readonly chips: (botId: string) => ReadonlyArray<string>;
  /** The plain text of a bot's draft, chips shown as `@label`. */
  readonly draftText: (botId: string) => string;
  /** The id of the bots pane's front tab. */
  readonly front: () => string | null;
  /** Puts `botId` alone in the bots pane (none: the pane is empty), as its front tab, with no drafts. */
  readonly reset: (botId: string | null, retained: boolean) => void;
  /** Takes a bot's message box off the page, as a tab whose box is not mounted yet. */
  readonly hold: (botId: string) => void;
  /** Brings a held bot's message box back. */
  readonly release: (botId: string) => void;
  /** The caret of a bot's editor, as ProseMirror positions. */
  readonly caret: (botId: string) => { from: number; to: number } | null;
  /** The bot whose message box holds the focus. */
  readonly focusedBot: () => string | null;
}

declare global {
  interface Window {
    __workerBot?: WorkerBotProbe;
    __atMenuProbe?: {
      readonly ready: true;
      mentions(): string[];
      select(chatId: string): void;
      reset(): void;
    };
  }
}

const EPIC_ID = "at-menu-task-chats-epic";
const HOST_ID = "at-menu-task-chats-host";
const OWNER_ID = "at-menu-task-chats-owner";
const RELEASE_ID = "release-helper";
const BUILD_ID = "build-runner";
const WORKER_ID = "release-worker-one";
const RELEASE_THREAD_ID = "release-thread-one";
const RELEASE_THREAD_TWO_ID = "release-thread-two";
const RELEASE_WORKER_TWO_ID = "release-worker-two";
const BUILD_THREAD_ID = "build-thread-one";
const BUILD_THREAD_TWO_ID = "build-thread-two";
const BUILD_WORKER_ID = "build-worker-one";
const BUILD_WORKER_TWO_ID = "build-worker-two";
const DEFAULT_CHAT_ID = RELEASE_THREAD_ID;
let selectedChatId =
  new URLSearchParams(window.location.search).get("chat") ?? DEFAULT_CHAT_ID;
const NAMES: Readonly<Record<string, string>> = {
  [RELEASE_ID]: "Release helper",
  [BUILD_ID]: "Build runner",
  [RELEASE_THREAD_ID]: "Release thread one",
  [RELEASE_THREAD_TWO_ID]: "Release thread two",
  [WORKER_ID]: "Release worker one",
  [RELEASE_WORKER_TWO_ID]: "Release worker two",
  [BUILD_THREAD_ID]: "Build thread one",
  [BUILD_THREAD_TWO_ID]: "Build thread two",
  [BUILD_WORKER_ID]: "Build worker one",
  [BUILD_WORKER_TWO_ID]: "Build worker two",
};
// Query flags retain parity with the worker-message fixture helpers.
const PARAMS = new URLSearchParams(window.location.search);
if (PARAMS.get("mobile") === "1") setMobileApp(true);

const RUNNING = PARAMS.get("running") === "1";
const VIEWER = PARAMS.get("viewer") === "1";
const REASON = PARAMS.get("reason") === "unchecked" ? "unchecked" : null;
if (REASON === "unchecked") {
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.retryChatMigration": { major: 1, minor: 0 },
  });
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
}
const NOW = Date.now();

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "worker-message-bot",
  extra: {},
});

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Task",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: 0,
    updatedAt: 0,
    createdBy: "u",
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
// The session's host is known, as it is in the app once the task has loaded.
handleHostIds.set(SESSION, HOST_ID);

const CHATS = [
  chatProjection(RELEASE_ID, {
    title: NAMES[RELEASE_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  chatProjection(BUILD_ID, {
    title: NAMES[BUILD_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 110_000,
    updatedAt: NOW - 55_000,
  }),
  chatProjection(RELEASE_THREAD_ID, {
    title: NAMES[RELEASE_THREAD_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: RELEASE_ID,
    createdAt: NOW - 105_000,
    updatedAt: NOW - 50_000,
  }),
  chatProjection(RELEASE_THREAD_TWO_ID, {
    title: NAMES[RELEASE_THREAD_TWO_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: RELEASE_ID,
    createdAt: NOW - 95_000,
    updatedAt: NOW - 45_000,
  }),
  chatProjection(WORKER_ID, {
    title: NAMES[WORKER_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: RELEASE_ID,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
  chatProjection(RELEASE_WORKER_TWO_ID, {
    title: NAMES[RELEASE_WORKER_TWO_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: RELEASE_ID,
    archivedAt: NOW - 1_000,
    createdAt: NOW - 90_000,
    updatedAt: NOW - 40_000,
  }),
  chatProjection(BUILD_THREAD_ID, {
    title: NAMES[BUILD_THREAD_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: BUILD_ID,
    createdAt: NOW - 85_000,
    updatedAt: NOW - 35_000,
  }),
  chatProjection(BUILD_THREAD_TWO_ID, {
    title: NAMES[BUILD_THREAD_TWO_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: BUILD_ID,
    createdAt: NOW - 75_000,
    updatedAt: NOW - 30_000,
  }),
  chatProjection(BUILD_WORKER_ID, {
    title: NAMES[BUILD_WORKER_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: BUILD_ID,
    createdAt: NOW - 70_000,
    updatedAt: NOW - 25_000,
  }),
  chatProjection(BUILD_WORKER_TWO_ID, {
    title: NAMES[BUILD_WORKER_TWO_ID],
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: BUILD_ID,
    createdAt: NOW - 65_000,
    updatedAt: NOW - 20_000,
  }),
];
SESSION.store.setState({
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
  ...(REASON === "unchecked"
    ? {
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
            uncheckedChatIds: [
              {
                ownerUserId: OWNER_ID,
                chatId: WORKER_ID,
                reason: "unreachable",
              },
            ],
            setAsideChatIds: [],
            counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
          },
          lastFinished: null,
        },
      }
    : {}),
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
const PANE_ID = "at-menu-task-chats-pane";

function tileOf(botId: string): EpicCanvasTileRef {
  return {
    id: botId,
    instanceId: `tile-${botId}`,
    type: "chat",
    name: NAMES[botId] ?? botId,
    hostId: HOST_ID,
  };
}

/**
 * The task's canvas: one bots pane with `botId`'s tab in front, alone, or (when
 * `retained`) beside the other bot's, whose box stays mounted and hidden.
 */
function botTiles(
  botId: string | null,
  retained: boolean,
): ReadonlyArray<EpicCanvasTileRef> {
  if (botId === null) return [];
  return retained ? [RELEASE_ID, BUILD_ID].map(tileOf) : [tileOf(botId)];
}

function seedBotsPane(botId: string | null, retained: boolean): void {
  const tiles = botTiles(botId, retained);
  const front = botId === null ? null : tileOf(botId).instanceId;
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        activePaneId: PANE_ID,
        root: {
          kind: "pane",
          id: PANE_ID,
          role: "bots",
          tabInstanceIds: tiles.map((entry) => entry.instanceId),
          activeTabId: front,
          previewTabId: null,
          activationHistory: front === null ? [] : [front],
        },
        tilesByInstanceId: Object.fromEntries(
          tiles.map((entry) => [entry.instanceId, entry] as const),
        ),
        sizesByGroupId: {},
      },
    },
  }));
}
seedBotsPane(selectedChatId, false);

function frontBotId(): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
  if (canvas === undefined) return null;
  const pane = findPaneByRole(canvas.root, "bots");
  if (pane === null || pane.activeTabId === null) return null;
  return canvas.tilesByInstanceId[pane.activeTabId]?.id ?? null;
}

function draftOf(botId: string): JsonContent {
  return readComposerDraftSnapshot({ epicId: EPIC_ID, chatId: botId }).content;
}

function visit(node: JsonContent, onNode: (node: JsonContent) => void): void {
  onNode(node);
  for (const child of node.content ?? []) visit(child, onNode);
}

function chipsOf(botId: string): ReadonlyArray<string> {
  const ids: string[] = [];
  visit(draftOf(botId), (node) => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
  });
  return ids;
}

function textOf(botId: string): string {
  let text = "";
  visit(draftOf(botId), (node) => {
    if (node.type === "text") text += node.text ?? "";
    if (node.type === "mention") {
      const label: unknown = node.attrs?.label;
      text += `@${typeof label === "string" ? label : "?"}`;
    }
  });
  return text;
}

function surfaceProps(): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: VIEW_TAB_ID,
    chatId: WORKER_ID,
    hostId: HOST_ID,
    runtime: { snapshotLoaded: true },
    access: VIEWER
      ? {
          isViewer: true,
          sandboxesReadOnly: false,
          isCopy: false,
          canAct: false,
          readOnlyNotice: null,
          messageInput: true,
        }
      : {
          isViewer: false,
          sandboxesReadOnly: false,
          isCopy: false,
          canAct: true,
          readOnlyNotice: null,
          messageInput: false,
        },
    turn: {
      activeTurnStatus: RUNNING ? "running" : null,
      steerCapable: true,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: "turn-1",
        revision: 1,
        connectionEpoch: 1,
      }),
      stopDisabled: false,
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
      onFileEditDecision: sampleNoop,
      onApprovalDecision: sampleNoop,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: sampleNoop,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "running", items: [] },
      onEdit: sampleNoop,
      onCancel: sampleNoop,
      onAbortSteer: sampleNoop,
      onCancelEdit: sampleNoop,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: sampleNoop,
      onLegacyResume: null,
      onSteerNow: sampleNoop,
    },
    composer: {
      sessionSettingsSeed: SETTINGS,
      fallbackSettingsSeed: SETTINGS,
      nodeId: WORKER_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: false,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: sampleNoop,
      onContinueOnTeamHosts: sampleNoop,
    },
    todo: null,
    restoreContext: { ...SAMPLE_RESTORE, accumulatedFileChanges: [] },
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: [],
    backgroundStopPendingTaskIds: SAMPLE_NO_PENDING_STOPS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: sampleNoop,
    subagentView: null,
  };
}

const heldBots = new Set<string>();
const heldListeners = new Set<() => void>();

function setHeld(botId: string, held: boolean): void {
  if (held) heldBots.add(botId);
  else heldBots.delete(botId);
  for (const listener of heldListeners) listener();
}

function subscribeHeld(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
}

function readHeld(): string {
  return [...heldBots].sort().join(",");
}

export function WorkerTile(): ReactNode {
  return (
    <div
      data-testid="worker-tile"
      className="flex min-h-0 min-w-0 flex-1 flex-col border-canvas-border/70 bg-canvas text-foreground max-md:border-b md:border-r"
    >
      <div className="border-b border-canvas-border/70 px-4 py-2 text-ui-sm font-medium">
        Fix the login redirect
      </div>
      <div className="min-h-0 flex-1" />
      <input
        data-testid="other-input"
        aria-label="Another input"
        className="mx-4 mb-2 rounded-md border border-canvas-border/70 bg-canvas px-2 py-1 text-ui-sm"
      />
      {REASON === null ? (
        <ChatLowerInteractionSurfaces {...surfaceProps()} />
      ) : (
        <ChatReadOnlyReasonContext value={REASON}>
          <ChatLowerInteractionSurfaces {...surfaceProps()} />
        </ChatReadOnlyReasonContext>
      )}
    </div>
  );
}

export function BotsPane(): ReactNode {
  const held = useSyncExternalStore(subscribeHeld, readHeld, readHeld);
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  const pane =
    canvas === undefined ? null : findPaneByRole(canvas.root, "bots");
  if (canvas === undefined || pane === null) return null;
  const front =
    pane.activeTabId === null
      ? null
      : canvas.tilesByInstanceId[pane.activeTabId];
  return (
    <div
      data-testid="bots-pane"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-foreground"
    >
      <TabStrip
        epicId={EPIC_ID}
        tabId={VIEW_TAB_ID}
        groupId={pane.id}
        tabs={pane.tabInstanceIds.flatMap((instanceId) => {
          const tile = canvas.tilesByInstanceId[instanceId];
          return tile === undefined ? [] : [tile];
        })}
        activeTabId={pane.activeTabId}
        onSelectTab={() => undefined}
        onCloseTab={() => undefined}
        onPromotePreview={() => undefined}
        onSplit={() => undefined}
        onCloseGroup={() => undefined}
        onOpenBlankTab={() => undefined}
        canRenameTabs={false}
        menuHandlers={{
          onClose: () => undefined,
          onCloseOthers: () => undefined,
          onCloseRight: () => undefined,
          onCloseAll: () => undefined,
          onSplit: () => undefined,
          onRevealInSidebar: () => undefined,
          onRename: () => undefined,
        }}
      />
      <div className="min-h-0 flex-1" />
      {pane.tabInstanceIds.flatMap((instanceId) => {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile === undefined || held.split(",").includes(tile.id)) return [];
        const isFront = tile.id === front?.id;
        return [
          <div key={tile.id} data-bot-composer={tile.id} hidden={!isFront}>
            <ChatComposer
              taskId={tile.id}
              isActive={isFront}
              sendDisabled={false}
              sendDisabledHint={null}
              mentionRoots={[]}
              runWorkingDirectory={null}
              fallbackToGlobalMentionRoots={false}
              currentEpicId={EPIC_ID}
              viewTabId={VIEW_TAB_ID}
              settingsSeed={SETTINGS}
              fallbackSettingsSeed={SETTINGS}
              providerFallback={NO_PROVIDER_FALLBACK}
              onSubmitMessage={() => false}
              onSideChat={null}
              onSettingsChange={null}
              activeTurnStatus={null}
              steerCapable={false}
              steerProtocolSupported={false}
              autoPermissionModeProtocolSupported={null}
              ultracodeProtocolSupported={false}
              getDraftBlobBridgeSupported={() => false}
              getActiveTurnForSteer={() => null}
              editingQueueItemId={null}
              onCancelQueueEdit={null}
              hasPendingApprovals={false}
              stopDisabled={false}
              onStopTurn={sampleNoop}
              workspaceControls={null}
              workspaceAvailability={{ status: "ready", disabledHint: null }}
              topSpacing="normal"
              topSlot={null}
              restingSandbox={null}
            />
          </div>,
        ];
      })}
    </div>
  );
}

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={SESSION}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
                <BotsPane />
              </div>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

/** The label a bot's message box carries: its placeholder. */
function editorLabelOf(botId: string): string {
  return `Message ${NAMES[botId] ?? botId}\u2026`;
}

function editorRootOf(botId: string): Element | null {
  return (
    Array.from(document.querySelectorAll("[data-composer-editor]")).find(
      (root) =>
        root
          .getAttribute("aria-label")
          ?.startsWith(`Message ${NAMES[botId] ?? botId}`) === true,
    ) ?? null
  );
}

window.__atMenuProbe = {
  ready: true,
  mentions: () => chipsOf(selectedChatId),
  select: (chatId) => {
    selectedChatId = chatId;
    seedBotsPane(chatId, false);
  },
  reset: () => {
    useComposerDraftStore
      .getState()
      .clearDraft({ epicId: EPIC_ID, chatId: selectedChatId });
  },
};
window.__workerBot = {
  ready: true,
  chips: chipsOf,
  draftText: textOf,
  front: frontBotId,
  hold: (botId) => {
    setHeld(botId, true);
  },
  release: (botId) => {
    setHeld(botId, false);
  },
  caret: (botId) => {
    const root = editorRootOf(botId);
    if (root === null || !("editor" in root)) return null;
    if (!(root.editor instanceof Editor)) return null;
    const { from, to } = root.editor.state.selection;
    return { from, to };
  },
  focusedBot: () => {
    const label = document.activeElement?.getAttribute("aria-label") ?? null;
    return (
      [RELEASE_ID, BUILD_ID].find((botId) => label === editorLabelOf(botId)) ??
      null
    );
  },
  reset: (botId, retained) => {
    for (const id of [RELEASE_ID, BUILD_ID]) {
      useComposerDraftStore
        .getState()
        .clearDraft({ epicId: EPIC_ID, chatId: id });
    }
    heldBots.clear();
    seedBotsPane(botId, retained);
  },
};

mountFixturePage(() => <Page />);
