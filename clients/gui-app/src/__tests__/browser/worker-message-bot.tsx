import { useSyncExternalStore, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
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
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { setMobileApp } from "@/lib/mobile-app";
import {
  __setChatStreamClientFactoryForTests,
  useChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  settleChatComposerFocusRequest,
  subscribeChatComposerFocusRequests,
} from "@/lib/composer/chat-composer-focus-request";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A WORKER'S READ-ONLY BAR WITH "MESSAGE <BOT>", in real Chrome.
 *
 * A task of two bots ("Release helper", "Build runner") and a worker under the
 * first ("Fix the login redirect"). On the left, the worker's own lower surface
 * (`ChatLowerInteractionSurfaces`, `messageInput: false`): the bar with the
 * button. On the right, the task's bots pane (the real tab strip over the real
 * `ChatComposer` of whichever bot is its front tab), in the task's real canvas
 * and draft stores. The button is not stubbed: it opens the bot through
 * `openBotTab` and writes the draft through the draft store.
 *
 * Not here: the app shell's pane-focus machinery (`readNestedFocusNavigation`
 * is unset), so what the person sees focused is the composer's own focus when
 * it mounts or its draft changes. `window.__workerBot` reads the stores.
 */
interface WorkerBotProbe {
  readonly ready: true;
  /** The chats mentioned in a bot's message box, in order. */
  readonly chips: (botId: string) => ReadonlyArray<string>;
  /** The plain text of a bot's draft, chips shown as `@label`. */
  readonly draftText: (botId: string) => string;
  /** The id of the bots pane's front tab. */
  readonly front: () => string | null;
  /** Puts `botId` alone in the bots pane, as its front tab, with no drafts. */
  readonly reset: (botId: string, retained: boolean) => void;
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
  }
}

const EPIC_ID = "worker-bot-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "worker-bot-owner";
const RELEASE_ID = "worker-bot-release";
const BUILD_ID = "worker-bot-build";
const WORKER_ID = "worker-bot-worker";
const NAMES: Readonly<Record<string, string>> = {
  [RELEASE_ID]: "Release helper",
  [BUILD_ID]: "Build runner",
};
// `?mobile=1` is the installed phone app, where a box that becomes the active
// one does not take focus itself. `?nofocus=1` drops the button's own ask for
// focus the moment it is made, so the only thing that can place a caret is
// the draft the button wrote.
const PARAMS = new URLSearchParams(window.location.search);
if (PARAMS.get("mobile") === "1") setMobileApp(true);
if (PARAMS.get("nofocus") === "1") {
  for (const chatId of [RELEASE_ID, BUILD_ID]) {
    const address = { epicId: EPIC_ID, chatId };
    subscribeChatComposerFocusRequests(address, () => {
      settleChatComposerFocusRequest(address);
    });
  }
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
// The bots' computer is listed, and the person is signed in, so a tab's chat
// binding is allowed to take its session; its stream goes nowhere.
runnerHost.setHosts([mockLocalHostEntry]);
useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: "worker-bot-owner",
    userName: "worker-bot-owner",
    email: "owner@example.com",
  },
});
__setChatStreamClientFactoryForTests(() => ({
  sendAction: () => undefined,
  sameTurnSteeringProtocolSupported: () => true,
  draftBlobBridgeSupported: () => false,
  requestTranscriptRange: () => undefined,
  requestResnapshot: () => undefined,
  close: () => undefined,
}));
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "worker-message-bot",
  extra: {},
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

const META: SnapshotMetaEpic = {
  schemaVersion: "1.0",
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
  hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
};

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: META,
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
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
  chatProjection(WORKER_ID, {
    title: "Fix the login redirect",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: RELEASE_ID,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
];
SESSION.store.setState({
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
const PANE_ID = "worker-bot-pane";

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
function seedBotsPane(botId: string, retained: boolean): void {
  const tile = tileOf(botId);
  const tiles = retained ? [RELEASE_ID, BUILD_ID].map(tileOf) : [tile];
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
          activeTabId: tile.instanceId,
          previewTabId: null,
          activationHistory: [tile.instanceId],
        },
        tilesByInstanceId: Object.fromEntries(
          tiles.map((entry) => [entry.instanceId, entry] as const),
        ),
        sizesByGroupId: {},
      },
    },
  }));
}
seedBotsPane(BUILD_ID, false);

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
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: false,
    },
    turn: {
      activeTurnStatus: null,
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
      resumeRequested: false,
      keepPausedRequested: false,
      onPause: () => null,
      onResume: () => null,
      onEdit: sampleNoop,
      onCancel: sampleNoop,
      onAbortSteer: sampleNoop,
      onCancelEdit: sampleNoop,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: sampleNoop,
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
      <ChatLowerInteractionSurfaces {...surfaceProps()} />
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

/**
 * What a chat tab wires first: its own binding to the chat's session, which
 * records the session its message box writes through. "Message <bot>" waits
 * for that record before it writes, so each bot tab on the canvas has one.
 */
function TileBinding(props: {
  readonly chatId: string;
  readonly instanceId: string;
}): null {
  useChatSessionHandle(props.chatId, HOST_ID, {
    enabled: true,
    instanceId: props.instanceId,
    ownerUserId: undefined,
  });
  return null;
}

function TileBindings(): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  return Object.entries(canvas?.tilesByInstanceId ?? {}).flatMap(
    ([instanceId, tile]) =>
      tile?.type === "chat"
        ? [
            <TileBinding
              key={instanceId}
              chatId={tile.id}
              instanceId={instanceId}
            />,
          ]
        : [],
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
              <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground max-md:flex-col">
                <TileBindings />
                <WorkerTile />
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
