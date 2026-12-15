import {
  useEffect,
  useLayoutEffect,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import { DndContext } from "@dnd-kit/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { sendableCodexHandlers } from "./landing-sendable-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { LandingTerminalHost } from "@/components/home/terminal-panel/landing-terminal-host";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { TopLevelSurfaceActivationProvider } from "@/components/layout/top-level-surface-activation-provider";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import type { AuthService } from "@/lib/auth/auth-service";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
// The app's own client: its key hashing and `staleTime` decide how much work a
// composer mount does, which is what this page times.
import { queryClient } from "@/lib/query-client";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore, type EpicShareableTeam } from "@/stores/auth/auth-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabItemId, type PersistedTabStripLayout } from "@/stores/tabs/layout";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { setNewBotsDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";

import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import "@/index.css";

/**
 * NEW TASK FROM THE KEYBOARD: the shortcut, then typing at once.
 *
 * The real `KeybindingProvider` hears the chord on the window and dispatches
 * `epic.new` through the real router adapter, the tab navigation controller
 * and the tab command coordinator; the real `TopLevelTabHost` mounts the new
 * Start Page through the draft tab module, and its composer builds its editor
 * and takes focus through the app shell's primary focus coordinator.
 * `TabNavigationRouteBridge` marks the controller hydrated, as the root route
 * does once a window is admitted. `NewTaskActionHost`, which the app shell
 * mounts once, publishes where a new task starts: the shortcut goes through
 * `startNewTask`, which waits for it, so a window without it opens nothing.
 *
 * The page exposes `window.__newDraftShortcut`: the focused draft surface, a
 * surface's editor text and the creates the composer sends (`epic.create`,
 * which this host never answers).
 *
 * `?ownership=held` replaces the window's cached answer to "who owns this
 * computer" with reads that stay in flight until the spec settles them
 * (`settleOwnershipReads`), the state of a first Start Page after sign-in or
 * of one opened while that read keeps failing. Only the authn read is faked;
 * the Query, its key and every consumer of the answer are the app's.
 */
const localHost = {
  hostId: "new-draft-shortcut-host",
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4343,
  systemHostName: "new-draft-shortcut-fixture",
  displayName: "new-draft-shortcut-fixture",
  availability: "available",
} as const;

recordNegotiatedHostManifest(localHost.hostId, {
  "drafts.putBlob": { major: 1, minor: 2 },
  "epic.create": { major: 1, minor: 2 },
});

// A model and a folder already chosen on this computer, as a returning
// person's Start Page opens with, so Send is reachable once a word is typed.
useComposerRunSettingsStore
  .getState()
  .setGlobalRunSettings(localHost.hostId, PICKED_SETTINGS, Date.now());
useWorkspaceFoldersStore.getState().addResolvedFolders(localHost.hostId, [
  {
    path: "/home/fixture/project",
    name: "project",
    repoIdentifier: null,
    hostId: localHost.hostId,
  },
]);

const windowsBridgeValue = { bridge: null, hasHydrated: true } as const;

const ownershipHeld =
  new URLSearchParams(window.location.search).get("ownership") === "held";
const ownerTeam =
  new URLSearchParams(window.location.search).get("owner") === "team";
const FIXTURE_USER_ID = "new-draft-shortcut-user";
const TEAM_OWNER = { kind: "team", id: "org-acme", name: "acme" } as const;
const TEAM_SHAREABLE: readonly EpicShareableTeam[] = [
  { teamId: TEAM_OWNER.id, slug: TEAM_OWNER.name, avatarUrl: null },
];
const TEAM_SUBSCRIPTION_EPOCH = new Date(0);
const TEAM_SUBSCRIPTION: TraycerTeamSubscription = {
  id: "sub-acme",
  userID: FIXTURE_USER_ID,
  orgID: null,
  teamID: TEAM_OWNER.id,
  customerId: "cus-acme",
  createdAt: TEAM_SUBSCRIPTION_EPOCH,
  updatedAt: TEAM_SUBSCRIPTION_EPOCH,
  subscriptionExpiry: null,
  trialEndsAt: null,
  hasPaymentMethod: true,
  rechargeRateSeconds: 60,
  subscriptionStatus: "ULTRA_1X_V3",
  isInTrial: false,
  totalPlanCredits: 100,
  hasActiveBundle: false,
  bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
  team: {
    id: TEAM_OWNER.id,
    slug: TEAM_OWNER.name,
    avatarUrl: null,
    privacyMode: false,
    createdAt: TEAM_SUBSCRIPTION_EPOCH,
    updatedAt: TEAM_SUBSCRIPTION_EPOCH,
  },
};
const TEAM_ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [
  {
    environmentId: "env-personal",
    ownerKind: "user",
    ownerId: FIXTURE_USER_ID,
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  },
  {
    environmentId: "env-acme",
    ownerKind: "organization",
    ownerId: TEAM_OWNER.id,
    roomId: "room-acme",
    label: TEAM_OWNER.name,
    effectiveRole: "editor",
    kind: "team",
    hostCount: 1,
    providerHandle: TEAM_OWNER.name,
  },
];
if (ownerTeam) {
  queryClient.setQueryData(
    [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      FIXTURE_USER_ID,
      [[TEAM_OWNER.id, TEAM_OWNER.name]],
    ],
    { environments: TEAM_ENVIRONMENTS },
  );
}
const heldOwnershipReads: Array<(result: HostOwnershipResult) => void> = [];
let createRequests = 0;
const openingMode = new URLSearchParams(window.location.search).has("opening");
const created = Promise.withResolvers<void>();
const taskSnapshot = Promise.withResolvers<void>();
const transcript = Promise.withResolvers<void>();
const listed = Promise.withResolvers<void>();
let subscribed = false;

const pendingMode =
  new URLSearchParams(window.location.search).get("pending") === "1";
const heldUploads = Promise.withResolvers<void>();
let uploadCount = 0;
let uploadReleased = false;
declare global {
  interface Window {
    __instantTaskSend?: {
      readonly uploads: () => number;
      readonly released: () => boolean;
      readonly release: () => void;
      readonly create: () => void;
      readonly subscribed: () => boolean;
      readonly showTask: () => void;
      readonly showMessage: () => void;
      readonly listBot: () => void;
      /** The text of every `send` frame the chat stream was given, in order. */
      readonly sent: () => readonly string[];
      /** The host starts the opening: its delivery moves to `started`. */
      readonly startDelivery: () => void;
      /** Closes the opening task's active chat tile; whether one was closed. */
      readonly closeChat: () => boolean;
      /** The text of the opened chat's composer draft, or `null` before it exists. */
      readonly chatDraftText: () => string | null;
      readonly setDetailed: (detailed: boolean) => void;
    };
  }
}
const sentTexts: string[] = [];
// `?delivery=preparing`: the first transcript arrives while the host is still
// preparing the opening, as it does while a worktree is provisioned.
const preparingDelivery =
  new URLSearchParams(window.location.search).get("delivery") === "preparing";
// `?queue=paused`: a stopped opener the host still holds as a paused queued
// prompt, with no timeline row and no turn.
const pausedQueue =
  new URLSearchParams(window.location.search).get("queue") === "paused";
let startDelivery: (() => void) | null = null;
let openedChat: { readonly epicId: string; readonly chatId: string } | null =
  null;
if (pendingMode) {
  window.__instantTaskSend = {
    create: () => created.resolve(),
    subscribed: () => subscribed,
    showTask: () => taskSnapshot.resolve(),
    showMessage: () => transcript.resolve(),
    listBot: () => listed.resolve(),
    sent: () => sentTexts,
    startDelivery: () => startDelivery?.(),
    closeChat: () => {
      const { activeTabId: tabId, canvasByTabId } =
        useEpicCanvasStore.getState();
      if (tabId === null) return false;
      const canvas = canvasByTabId[tabId];
      const pane = collectPanes(canvas?.root ?? null).find(
        (candidate) => candidate.activeTabId !== null,
      );
      if (!pane || pane.activeTabId === null) return false;
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabFocusTarget(tabId, pane.id, pane.activeTabId);
      return true;
    },
    chatDraftText: () =>
      openedChat === null
        ? null
        : extractPlainTextFromComposerJSONContent(
            readComposerDraftSnapshot(openedChat).content,
          ),
    setDetailed: setNewBotsDetailedView,
    uploads: () => uploadCount,
    released: () => uploadReleased,
    release: () => {
      uploadReleased = true;
      heldUploads.resolve();
    },
  };
}

let requestCounter = 0;
const handlers: MockHandlerMap<HostRpcRegistry> = {
  ...sendableCodexHandlers,
  ...(pendingMode
    ? {
        "drafts.putBlob": async () => {
          uploadCount += 1;
          await heldUploads.promise;
          return { ok: true as const };
        },
      }
    : {}),
  "host.status": () => ({
    ready: true,
    hostVersion: "2.0.0",
    protocolVersion: { major: 1, minor: 2 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  }),
  "host.notifications.indicatorState": () => ({
    epics: {},
    chats: {},
    complete: true,
    copyDelta: null,
  }),
  "epic.getTaskContexts": () => ({ tasks: {} }),
  "terminal.list": () => ({ sessions: [], homeCwd: "/home/fixture" }),
  "epic.create": async ({ epic, chat }) => {
    createRequests += 1;
    if (!openingMode) return new Promise<never>(() => undefined);
    const initial = chat?.initialMessage;
    if (!chat || !initial) throw new Error("Missing first message");
    await created.promise;
    const { chatId, hostId } = chat;
    openedChat = { epicId: epic.id, chatId };
    const userId = FIXTURE_USER_ID;
    const at = Date.now();
    const session = openStoreForTestAtHost(
      {
        epicId: epic.id,
        userId,
        writeCommand: null,
        factories: {
          laneSelection: null,
          streamClientFactory: () => ({
            applyUpdate: () => undefined,
            awareness: () => undefined,
            applyArtifactRoomUpdate: () => undefined,
            artifactRoomAwareness: () => undefined,
            retryMigration: () => undefined,
            close: () => undefined,
          }),
        },
      },
      hostId,
    );
    handleHostIds.set(session, hostId);
    getOpenEpicRegistry().acquire(epic.id, () => session);
    recordNegotiatedHostMethods(hostId, BRANCH_COMPUTER_METHODS);
    void listed.promise.then(() => {
      session.store.getState().applyChatRecords(
        [
          {
            chatId,
            ownerUserId: userId,
            originHostId: hostId,
            title: "Release bot",
            isTitleEditedByUser: false,
            parentChatId: null,
            createdAt: at,
            updatedAt: at,
            archived: false,
            archivedAt: null,
            runSettingsSummary: null,
            revision: 1,
            visibility: "private",
            origin: "own",
            docResident: false,
            head: null,
            evicted: false,
            pendingMove: false,
            chatKind: "bot",
          },
        ],
        null,
      );
    });
    void taskSnapshot.promise.then(() => {
      session.store.setState({
        permissionRole: "owner",
        snapshotLoaded: true,
        connectionStatus: "open",
      });
    });
    __setChatStreamClientFactoryForTests((epicId, id, callbacks) => {
      if (id !== chatId || epicId !== epic.id)
        throw new Error("Unexpected subscription");
      callbacks.onConnectionStatus("open", null, null, null);
      subscribed = true;
      startDelivery = () =>
        callbacks.onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId,
          chatId,
          delivery: {
            messageId: initial.messageId,
            revision: 2,
            state: {
              phase: "started",
              turnId: "turn-1",
              assistantMessageId: "assistant-1",
            },
            worktreeIntent: null,
          },
        });
      void transcript.promise.then(() => {
        callbacks.onSnapshot({
          kind: "snapshot",
          hasBinaryPayload: false,
          epicId,
          chatId,
          snapshot: {
            chat: {
              id: chatId,
              parentId: null,
              userId,
              hostId,
              title: "Release bot",
              createdAt: at,
              updatedAt: at,
              isTitleEditedByUser: false,
              settings: null,
              activeSessionChain: null,
              claudePendingWakes: [],
              events: [],
              archivedAt: null,
              pinnedUserProviderHandle: null,
              messages: pausedQueue
                ? []
                : [
                    {
                      role: "user",
                      messageId: initial.messageId,
                      sender: { type: "user", userId },
                      timestamp: at,
                      sessionAnchor: null,
                      message: {
                        kind: "user",
                        content: initial.content,
                        browserAnnotations: [],
                      },
                    },
                  ],
            },
            access: { role: "owner", ownerUserId: userId, canAct: true },
            messageDelivery: preparingDelivery
              ? {
                  messageId: initial.messageId,
                  revision: 1,
                  state: { phase: "preparing" },
                  worktreeIntent: null,
                }
              : null,
            queue: pausedQueue
              ? {
                  status: "paused",
                  pausedReason: "stopped",
                  items: [
                    {
                      kind: "prompt",
                      queueItemId: "queue-opening",
                      messageId: initial.messageId,
                      message: {
                        kind: "user",
                        content: initial.content,
                        browserAnnotations: [],
                      },
                      sender: { type: "user", userId },
                      settings: initial.settings,
                      accountContext: initial.accountContext,
                      sentFromHostId: initial.sentFromHostId,
                      delivery: "next_turn",
                      status: "paused",
                      targetTurnId: null,
                      steerRequest: null,
                      fallbackReason: null,
                      createdAt: at,
                      updatedAt: at,
                    },
                  ],
                }
              : { status: "idle", items: [] },
            runStatus: pausedQueue ? "idle" : "running",
            turnInProgress: !pausedQueue,
            sendWouldQueue: false,
            activeTurn: null,
            pendingRequests: [],
            pendingApprovals: [],
            pendingInterviews: [],
            worktreeBinding: null,
            missingWorktreePaths: [],
            pendingFileEditApprovals: [],
            accumulatedFileChanges: [],
            managedCommands: [],
            heldUpdates: [],
            portForwards: [],
          },
        });
      });
      return {
        sendAction: (frame) => {
          if (frame.kind === "send")
            sentTexts.push(
              extractPlainTextFromComposerJSONContent(frame.content),
            );
        },
        sameTurnSteeringProtocolSupported: () => true,
        queuedWorktreeIntentProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        close: () => undefined,
      };
    });
    return { roomInfo: null, initialTurnStarted: true };
  },
};

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `new-draft-shortcut-${String(++requestCounter)}`,
    handlers,
  });

export function SignedIn(props: {
  readonly children: ReactNode;
}): ReactElement {
  const authStatus = useAuthStore((state) => state.status);
  useEffect(() => {
    if (authStatus === "signed-in") return;
    useAuthStore.getState().setSignedIn(
      {
        userId: FIXTURE_USER_ID,
        userName: "Shortcut User",
        email: "shortcut@example.invalid",
      },
      { userId: FIXTURE_USER_ID, username: "Shortcut User" },
      ownerTeam ? TEAM_SHAREABLE : [],
    );
  }, [authStatus]);
  return <>{props.children}</>;
}

/**
 * Every ownership read this window starts stays in flight until a spec
 * settles it. Only the authn round trip is replaced: the era the read is
 * taken under names the fixture's signed-in user, as a verified session's
 * would.
 */
function holdOwnershipReads(auth: AuthService, userId: string): void {
  const liveEra = auth.currentAuthEra.bind(auth);
  auth.currentAuthEra = () => ({ ...liveEra(), identity: userId });
  auth.readHostOwnership = () =>
    new Promise<HostOwnershipResult>((resolve) => {
      heldOwnershipReads.push(resolve);
    });
}

/** Set once the window's ownership answer is in place; the app mounts after. */
const useOwnershipPrepared = create<boolean>(() => false);

/**
 * The local host's ownership: cached, as a window that has opened a Start
 * Page before holds it, or (`?ownership=held`) read afresh by every composer
 * and held in flight.
 */
export function OwnershipAnswer(props: {
  readonly children: ReactNode;
}): ReactElement | null {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const prepared = useOwnershipPrepared();
  useLayoutEffect(() => {
    if (prepared || auth === null || userId === null) return;
    if (ownershipHeld) {
      holdOwnershipReads(auth, userId);
    } else if (ownerTeam) {
      queryClient.setQueryData(
        authQueryKeys.hostOwnership(auth, userId, localHost.hostId),
        {
          hostId: localHost.hostId,
          owner: TEAM_OWNER,
          kind: "team",
        },
      );
    } else {
      queryClient.setQueryData(
        authQueryKeys.hostOwnership(auth, userId, localHost.hostId),
        {
          hostId: localHost.hostId,
          owner: { kind: "user", id: userId },
          kind: "personal",
        },
      );
    }
    useOwnershipPrepared.setState(true, true);
  }, [auth, prepared, userId]);
  return prepared ? <>{props.children}</> : null;
}

interface NewDraftShortcutApi {
  readonly activeSurface: () => string | null;
  /** What the active draft is marked as: `task`, `factory`, or `null` unmarked. */
  readonly activeDraftIntro: () => string | null;
  /** What the stored draft behind `surface` is marked as: `task`, `factory`, or `null` unmarked. */
  readonly introOf: (surface: string) => string | null;
  /** The environment id the active draft's intro is marked under, or `null`. */
  readonly activeDraftEnvironmentId: () => string | null;
  readonly editorText: (surface: string) => string | null;
  /** What the stored draft behind `surface` holds, drawn or not. */
  readonly storedText: (surface: string) => string | null;
  /** Whether the stored draft behind `surface` is closed on this device. */
  readonly closedHere: (surface: string) => boolean;
  /** Ownership reads in flight (`?ownership=held`). */
  readonly heldOwnershipReads: () => number;
  /** Answers every read in flight: the person owns it, or authn is unreachable. */
  readonly settleOwnershipReads: (
    outcome: "personal" | "network-error",
  ) => void;
  readonly createRequests: () => number;
}

declare global {
  interface Window {
    __newDraftShortcut?: NewDraftShortcutApi;
  }
}

window.__newDraftShortcut = {
  activeSurface: () => {
    const surface = document.querySelector(
      '[data-surface-kind="draft"][data-focused="true"]',
    );
    return surface?.getAttribute("data-surface-ref") ?? null;
  },
  activeDraftIntro: () => {
    const { activeDraftId, drafts } = useLandingDraftStore.getState();
    return (
      drafts.find((draft) => draft.id === activeDraftId)?.intro?.kind ?? null
    );
  },
  introOf: (surface) =>
    useLandingDraftStore
      .getState()
      .drafts.find((candidate) => `draft:${candidate.id}` === surface)?.intro
      ?.kind ?? null,
  activeDraftEnvironmentId: () => {
    const { activeDraftId, drafts } = useLandingDraftStore.getState();
    return (
      drafts.find((draft) => draft.id === activeDraftId)?.intro?.environment
        .id ?? null
    );
  },
  editorText: (surface) => {
    const editor = document.querySelector(
      `[data-surface-ref="${surface}"] [data-testid="composer-editor"]`,
    );
    return editor?.textContent ?? null;
  },
  storedText: (surface) => {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((candidate) => `draft:${candidate.id}` === surface);
    return draft === undefined
      ? null
      : extractPlainTextFromComposerJSONContent(draft.content);
  },
  closedHere: (surface) =>
    useLandingDraftStore
      .getState()
      .drafts.find((candidate) => `draft:${candidate.id}` === surface)
      ?.closedOnThisDevice === true,
  heldOwnershipReads: () => heldOwnershipReads.length,
  settleOwnershipReads: (outcome) => {
    const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
    const result: HostOwnershipResult =
      outcome === "personal" && userId !== null
        ? {
            kind: "ok",
            host: {
              hostId: localHost.hostId,
              owner: { kind: "user", id: userId },
              kind: "personal",
              sharingGeneration: null,
              environmentId: null,
            },
          }
        : { kind: "network-error" };
    for (const resolve of heldOwnershipReads.splice(0)) resolve(result);
  },
  createRequests: () => createRequests,
};

function seedStartPage(): string {
  const draftId = useLandingDraftStore.getState().createDraft(null);
  const layout: PersistedTabStripLayout = {
    version: 2,
    items: [
      {
        kind: "tab",
        id: tabItemId({ kind: "draft", id: draftId }),
        ref: { kind: "draft", id: draftId },
      },
    ],
    activeItemId: tabItemId({ kind: "draft", id: draftId }),
    activationHistory: [],
    systemTabs: { history: null, settings: null },
  };
  useTabsStore.setState((state) => ({
    ...state,
    ...layout,
    stripOrder: [{ kind: "draft", id: draftId }],
  }));
  return draftId;
}

const firstDraftId = seedStartPage();
if (pendingMode) {
  useLandingDraftStore.getState().setDraftIntro(firstDraftId, {
    kind: "task",
    environment: {
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    },
    badgeColor: null,
    openedAt: Date.now(),
    accountId: "new-draft-shortcut-user",
    hostId: localHost.hostId,
  });
}

useSettingsStore.setState({ uiFontSize: 16 });

const SIGN_IN_TOKEN = "new-draft-shortcut-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: FIXTURE_USER_ID },
  teamSubscriptions: ownerTeam ? [TEAM_SUBSCRIPTION] : [],
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: new MockTraycerCli(),
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "new-draft-shortcut-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

export function RoutedKeybindings(props: {
  readonly children: ReactNode;
}): ReactElement {
  const router = useRouter();
  return (
    <KeybindingProvider router={router}>{props.children}</KeybindingProvider>
  );
}

/** The app column's content viewport, inside the shell's focus coordinator. */
export function AppSurface(): ReactElement {
  return (
    <PrimaryFocusCoordinatorProvider>
      <div className="flex h-safe-dvh flex-col">
        <div className="relative flex min-h-0 flex-1 overflow-clip">
          <DndContext>
            <TopLevelSurfaceActivationProvider>
              <TopLevelTabHost />
            </TopLevelSurfaceActivationProvider>
          </DndContext>
          <LandingTerminalHost />
        </div>
      </div>
    </PrimaryFocusCoordinatorProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <ThemeProvider>
            <TooltipProvider>
              <RoutedKeybindings>
                <HostRuntimeProvider
                  registry={hostRpcRegistry}
                  messengerFactory={messengerFactory}
                  invalidator={null}
                  requestId={null}
                  remoteFetcher={() =>
                    Promise.resolve({ kind: "hosts", entries: [] })
                  }
                  fallback={<div data-testid="new-draft-shortcut-fallback" />}
                >
                  <WindowsBridgeContext.Provider value={windowsBridgeValue}>
                    <SignedIn>
                      {openingMode ? <EpicSessionControllerBridge /> : null}
                      <TabNavigationRouteBridge />
                      <NewTaskActionHost />
                      <OwnershipAnswer>
                        <AppSurface />
                      </OwnershipAnswer>
                    </SignedIn>
                  </WindowsBridgeContext.Provider>
                </HostRuntimeProvider>
              </RoutedKeybindings>
            </TooltipProvider>
          </ThemeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const draftRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/draft/$draftId",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, draftRoute, epicRoute]),
    history: createMemoryHistory({
      initialEntries: [`/draft/${firstDraftId}`],
    }),
  });
}

const root = document.querySelector("#root");
if (root === null) throw new Error("new draft shortcut fixture root missing");
createRoot(root).render(<RouterProvider router={buildRouter()} />);
