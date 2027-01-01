import { OpeningIntentStreams } from "@/providers/opening-intent-streams";
import { useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { focusedChatTile } from "@/lib/composer/focused-chat-tile";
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
import { setMessageButtonPositionFromLocation } from "./chat-tree-fixture-session";
import { sendableCodexHandlers } from "./landing-sendable-host";
import {
  installNewTaskRealScreen,
  stackTerminalsUnderBots,
} from "./new-task-real-screen-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { LandingTerminalHost } from "@/components/home/terminal-panel/landing-terminal-host";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { TopLevelSurfaceActivationProvider } from "@/components/layout/top-level-surface-activation-provider";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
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
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { taskReservationsSnapshot } from "@/stores/home/pending-task";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { RemoteStreamClient } from "@traycer-clients/shared/host-transport/remote/remote-stream-client";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { tabItemId, type PersistedTabStripLayout } from "@/stores/tabs/layout";
import { setDefaultDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  DESKTOP_RETENTION_PROFILE,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import "@/index.css";

/**
 * NEW TASK FROM THE KEYBOARD: the shortcut, then typing at once.
 *
 * `KeybindingProvider` dispatches `epic.new`. `TopLevelTabHost` mounts the
 * Start Page and the shell's primary focus coordinator handles editor focus.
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
const openingIntentProtocol =
  new URLSearchParams(window.location.search).get("opening") === "1";

recordNegotiatedHostManifest(localHost.hostId, {
  "drafts.putBlob": { major: 1, minor: 2 },
  "epic.create": { major: 1, minor: openingIntentProtocol ? 7 : 2 },
});

// A model and a folder already chosen on this computer, as a returning
// person's Start Page opens with, so Send is reachable once a word is typed.
useComposerRunSettingsStore
  .getState()
  .setGlobalRunSettings(localHost.hostId, PICKED_SETTINGS, Date.now());
// `?folders=none`: a Start Page whose draft has chosen no folder.
const noFolder =
  new URLSearchParams(window.location.search).get("folders") === "none";
if (!noFolder) {
  useWorkspaceFoldersStore.getState().addResolvedFolders(localHost.hostId, [
    {
      path: "/home/fixture/project",
      name: "project",
      repoIdentifier: null,
      hostId: localHost.hostId,
    },
  ]);
}

// `?view=detailed`: this device's default view is Detailed.
if (new URLSearchParams(window.location.search).get("view") === "detailed") {
  setDefaultDetailedView(true);
}

// `?kept=1`: only the shown tab stays mounted, so every switch builds the
// arriving task's surface, as the app does for a tab past the ones it keeps.
if (new URLSearchParams(window.location.search).get("kept") === "1") {
  setRetentionProfile({
    ...DESKTOP_RETENTION_PROFILE,
    retainedTopLevelSurfaces: 1,
  });
}
// `?strip=left`: the task list beside the tasks, as the app's shell draws it.
const sideStrip =
  new URLSearchParams(window.location.search).get("strip") === "left";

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
/** Each `epic.create`'s opening message as plain text (null when it named none), in arrival order. */
const createdMessages: Array<string | null> = [];

/** A stream the page opened: its method, its params as JSON, and who opened it. */
interface StreamOpen {
  readonly method: string;
  readonly params: string;
  readonly opener: string;
}
const streamOpens: StreamOpen[] = [];

/**
 * Records every stream the app opens, which `MockHostMessenger.calls` does not
 * see: they go through the durable stream transport's clients. The leaf
 * clients are wrapped where a session is created, so a wrapper client that
 * delegates is not counted twice.
 */
Error.stackTraceLimit = 60;
function recordStreamOpens(prototype: object, names: readonly string[]): void {
  for (const name of names) {
    const original: unknown = Reflect.get(prototype, name);
    if (typeof original !== "function") continue;
    Reflect.set(
      prototype,
      name,
      function recorded(this: object, ...args: unknown[]) {
        const [method, ...rest] = args;
        const params = rest.map((arg): unknown => {
          if (typeof arg !== "function") return arg;
          try {
            return Reflect.apply(arg, undefined, []);
          } catch {
            return null;
          }
        });
        streamOpens.push({
          method: String(method),
          params: JSON.stringify(params),
          opener: (new Error().stack ?? "")
            .split("\n")
            .slice(2, 40)
            .map((line) => line.trim())
            .join(" | "),
        });
        const session: unknown = Reflect.apply(original, this, args);
        return session;
      },
    );
  }
}
recordStreamOpens(WsStreamClient.prototype, [
  "subscribeWithParamsProviderInternal",
]);
recordStreamOpens(RemoteStreamClient.prototype, [
  "subscribeAtVersion",
  "subscribeWithParamsProvider",
  "subscribeWithParamsProviderAtVersion",
]);
declare global {
  interface Window {
    __recordedStreams?: () => readonly StreamOpen[];
  }
}
window.__recordedStreams = () => streamOpens;
/** Every messenger the app built: their request logs are the page's own. */
const messengers: MockHostMessenger<HostRpcRegistry>[] = [];

const pendingMode =
  new URLSearchParams(window.location.search).get("pending") === "1";
const heldUploads = Promise.withResolvers<void>();
let uploadCount = 0;
let uploadReleased = false;
/** In `?pending=1`, the held `epic.create`'s answer, settled by the spec. */
const pendingCreate = Promise.withResolvers<{
  readonly roomInfo: null;
  readonly refusal?: {
    readonly kind: "local-store-unavailable";
    readonly message: string;
    readonly remedy: string;
  };
}>();
let createSettled = false;
interface InstantTaskSendApi {
  readonly uploads: () => number;
  readonly released: () => boolean;
  readonly release: () => void;
  /** Answers the held `epic.create` as the host does once the task exists. */
  readonly resolveCreate: () => void;
  /** Answers the held `epic.create` with a refusal. */
  readonly failCreate: () => void;
  /** The draft's task reservation, as its Send fixed it. */
  readonly reservation: () => {
    readonly draftId: string;
    readonly epicId: string;
    readonly chatId: string;
    readonly tabId: string;
    readonly state: "reserved" | "adopted";
  } | null;
  /** Requests of `method` whose params name `epicId`, over every messenger. */
  readonly requestsFor: (method: string, epicId: string) => number;
  /** Every request (`method`) and stream (`stream:method`) naming any of `ids`, in order. */
  readonly methodsFor: (ids: readonly string[]) => readonly string[];
  /** The name the strip would draw for the tab of `ref` (`draft:<id>`, `epic:<id>`). */
  readonly headerTabName: (ref: string) => string | null;
}
declare global {
  interface Window {
    __instantTaskSend?: InstantTaskSendApi;
  }
}
/** Requests and stream opens whose params name any of `ids`, streams as `stream:<method>`. */
function callsFor(...ids: readonly string[]): readonly string[] {
  const names = (params: string): boolean =>
    ids.some((id) => params.includes(id));
  return [
    ...messengers.flatMap((messenger) =>
      messenger.calls
        .filter((call) => names(JSON.stringify(call.params)))
        .map((call) => call.method),
    ),
    ...streamOpens
      .filter((open) => names(open.params))
      .map((open) => `stream:${open.method}`),
  ];
}
if (pendingMode) {
  window.__instantTaskSend = {
    uploads: () => uploadCount,
    released: () => uploadReleased,
    release: () => {
      uploadReleased = true;
      heldUploads.resolve();
    },
    resolveCreate: () => {
      createSettled = true;
      pendingCreate.resolve({ roomInfo: null });
    },
    failCreate: () => {
      createSettled = true;
      pendingCreate.resolve({
        roomInfo: null,
        refusal: {
          kind: "local-store-unavailable",
          message: "Unable to create epic.",
          remedy: "Retry.",
        },
      });
    },
    reservation: () => {
      const [reservation = null] = taskReservationsSnapshot().values();
      return reservation === null
        ? null
        : {
            draftId: reservation.draftId,
            epicId: reservation.epicId,
            chatId: reservation.chatId,
            tabId: reservation.tabId,
            state: reservation.state,
          };
    },
    requestsFor: (method, epicId) =>
      callsFor(epicId).filter((candidate) => candidate === method).length,
    methodsFor: (ids) => callsFor(...ids),
    headerTabName: (ref) =>
      getHeaderTabs().find((tab) => `${tab.kind}:${tab.id}` === ref)?.name ??
      null,
  };
}

// `?ack=held`: the create is answered by the spec (`window.__newTaskRealScreen`).
const ackHeld =
  new URLSearchParams(window.location.search).get("ack") === "held";
if (new URLSearchParams(window.location.search).get("stack") === "terminals") {
  stackTerminalsUnderBots();
}
const heldCreate = ackHeld
  ? installNewTaskRealScreen({
      hostId: localHost.hostId,
      userId: FIXTURE_USER_ID,
      snapshotArtifact:
        new URLSearchParams(window.location.search).get("artifact") === "1",
      priorDraft: new URLSearchParams(window.location.search).get("prior"),
      noFolder,
    })
  : null;

let requestCounter = 0;
const handlers: MockHandlerMap<HostRpcRegistry> = {
  ...sendableCodexHandlers,
  // The accepted chat checks for inherited folders after its own empty
  // binding arrives. This task has none and the host is reachable.
  ...(noFolder
    ? {
        "worktree.listBindingsForEpic": () => ({
          rows: [],
          folderlessCwd: null,
        }),
      }
    : {}),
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
  ...(heldCreate === null
    ? {}
    : {
        "epic.readChatAttachment": heldCreate.readChatAttachmentHandler,
        "epic.listTaskHosts": () => ({ hosts: [] }),
        "epic.listCollaborators": () => ({
          collaborators: [],
          collaboratorsAvailable: true,
        }),
      }),
  "epic.create": (request) => {
    const initialMessage = request.chat?.initialMessage ?? null;
    createdMessages.push(
      initialMessage === null
        ? null
        : extractPlainTextFromComposerJSONContent(initialMessage.content),
    );
    if (heldCreate !== null) return heldCreate.createHandler(request);
    if (pendingMode && !createSettled) return pendingCreate.promise;
    return new Promise<never>(() => undefined);
  },
};

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `new-draft-shortcut-${String(++requestCounter)}`,
    handlers,
  });
  messengers.push(messenger);
  return messenger;
};

/**
 * Use the signed-in user's identity for the auth era, as a verified session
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

// Remount the tab host with the selected task as the window's startup chat.
// The live sessions and the tab store survive, as they do on a warm return.
const useRestore = create<{ readonly id: string | null }>(() => ({ id: null }));

interface NewDraftShortcutApi {
  readonly holdWorktree: (suspended: boolean) => void;
  readonly syncDraft: () => void;
  readonly backToFirst: () => void;
  readonly beginMove: () => void;
  readonly returnDraft: () => void;
  readonly writerAttached: () => boolean;
  readonly restoreFocusedTask: () => void;
  readonly activeSurface: () => string | null;
  /** What the active draft is marked as: `task`, `factory`, or `null` unmarked. */
  readonly activeDraftIntro: () => string | null;
  /** What the stored draft behind `surface` is marked as: `task`, `factory`, or `null` unmarked. */
  readonly introOf: (surface: string) => string | null;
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
  readonly createdMessages: () => ReadonlyArray<string | null>;
  readonly setComputerState: (
    state: "online" | "disconnected" | "offline",
  ) => void;
}

declare global {
  interface Window {
    __newDraftShortcut?: NewDraftShortcutApi;
  }
}

let moving: LandingDraftTab | undefined;
let computers: SelectionAuthorityFixture | null = null;

window.__newDraftShortcut = {
  holdWorktree: (suspended) => {
    const key = {
      surface: "landing" as const,
      hostId: localHost.hostId,
      draftId: firstDraftId,
    };
    const staging = useWorktreeIntentStagingStore.getState();
    if (!suspended) {
      staging.setSuspendedWorkspacePaths(key, []);
      return;
    }
    const workspacePath = "/home/fixture/project";
    staging.stageIntent(key, {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "new-branch",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    });
    staging.setSuspendedWorkspacePaths(key, [workspacePath]);
  },
  backToFirst: () => router.history.push(`/draft/${firstDraftId}`),
  syncDraft: () => {
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    const row = drafts.find((draft) => draft.id === activeDraftId);
    if (row === undefined) throw new Error("Expected an active draft");
    // An echo from another device replaces the row but leaves the local
    // selection and the live writer in charge of the editor.
    const content = structuredClone(row.content);
    draftRuntimeRegistry.applyHostDocument(row.id, content, null, false);
    useLandingDraftStore.setState({
      drafts: drafts.map((draft) =>
        draft === row ? { ...draft, content } : draft,
      ),
    });
  },
  beginMove: () => {
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    moving = drafts.find((draft) => draft.id === activeDraftId);
    if (
      moving?.intro === undefined ||
      !draftRuntimeRegistry.getOrHydrate(moving.id)?.holdForMove()
    )
      throw new Error("Expected a movable New task draft");
  },
  // Main returns the original row. If the restore notice came first, the
  // renderer retires the source and restores that row in the same turn.
  returnDraft: () => {
    const row = moving;
    if (row === undefined) throw new Error("No draft in transit");
    const runtime = draftRuntimeRegistry.getOrHydrate(row.id);
    if (
      runtime === null ||
      !draftRuntimeRegistry.transferSource(runtime, runtime.store.getState())
    )
      throw new Error("Expected the writer that started the move");
    useLandingDraftStore.setState(({ drafts }) => ({
      drafts: drafts.filter((draft) => draft.id !== row.id),
      activeDraftId: null,
    }));
    draftRuntimeRegistry.finishTransfer(runtime);
    useLandingDraftStore.setState(({ drafts }) => ({
      drafts: [...drafts, { ...row, ownershipEpoch: "returned" }],
      activeDraftId: row.id,
    }));
    runtime.releaseMove();
  },
  writerAttached: () =>
    moving !== undefined &&
    draftRuntimeRegistry.getOrHydrate(moving.id)?.attached() === true,
  restoreFocusedTask: () => {
    const tile = focusedChatTile();
    if (tile === null) throw new Error("A focused chat is required");
    useRestore.setState({ id: tile.tileInstanceId });
  },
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
  setComputerState: (state) => {
    const { hostId } = localHost;
    const other = "another-computer";
    if (computers === null) {
      computers = mountTestSelectionAuthority({
        hosts: [
          { hostId, kind: "local", teamOwned: false, route: "direct" },
          { hostId: other, kind: "remote", teamOwned: false, route: "relay" },
        ],
        accountId: FIXTURE_USER_ID,
        localHostId: hostId,
        readyComputers: [hostId, other],
        authenticatedSessions: true,
        pool: "disabled",
      });
      computers.publishRegistry([hostId, other]);
    }
    if (state === "disconnected") {
      const lost = computers.loseSession(hostId);
      if (
        lost.effectiveHostId !== hostId ||
        lost.leases.find((lease) => lease.hostId === hostId)?.status !==
          "connecting"
      )
        throw new Error("Expected a reconnect before failover");
    } else if (state === "offline") {
      computers.goCold(hostId);
      computers.stopComputer(hostId, "snapshot");
      computers.finishReturnDamping();
      if (
        computers.snapshot().servingPeer?.kind !== "computer" ||
        computers.snapshot().effectiveHostId !== other
      )
        throw new Error("The other computer did not take over");
    } else if (!computers.hasLiveTransport(hostId)) {
      computers.connectComputer(hostId);
      computers.advance(RETURN_TO_TARGET_STABILITY_MS);
      if (computers.snapshot().effectiveHostId !== hostId)
        throw new Error("Local computer did not return");
    }
  },
  createRequests: () => createdMessages.length,
  createdMessages: () => createdMessages,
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

// Signed in before any draft is made: landing drafts are per account, and a
// sign-in after the seeding below would reset them as an account change.
useAuthStore.getState().setSignedIn(
  {
    userId: FIXTURE_USER_ID,
    userName: "Shortcut User",
    email: "shortcut@example.invalid",
  },
  { userId: FIXTURE_USER_ID, username: "Shortcut User" },
  ownerTeam ? TEAM_SHAREABLE : [],
);
// `?dock=chips`: the rows above the message box folded into its line's chips.
// After sign-in: the layout is kept per account.
if (new URLSearchParams(window.location.search).get("dock") === "chips") {
  useLayoutStore.getState().applyPreset("compact");
}
setMessageButtonPositionFromLocation();
const firstDraftId = seedStartPage();
// Start with saved content so the editor's first undo step is the user's edit.
if (new URLSearchParams(location.search).has("saved")) {
  useLandingDraftStore.getState().setDraftContent(
    firstDraftId,
    {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "seed" }] },
      ],
    },
    null,
  );
}
if (pendingMode || ackHeld) {
  useLandingDraftStore.getState().setDraftIntro(firstDraftId, {
    kind: "task",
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

// The mock messenger has no socket to report the local session to the authority.
transportEvidenceRelay.sessionEstablished(
  localHost.hostId,
  "new-draft-shortcut-local",
  "local-ws",
  null,
);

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

/** Let the test read layout after the tab change, before the slot presents. */
function ReadLayoutOnSwitch() {
  const active = useTabsStore((state) => state.activeItemId);
  useLayoutEffect(() => {
    void document.body.offsetWidth;
    document.dispatchEvent(new Event("task-tab-layout"));
  }, [active]);
  return null;
}

/** The app column's content viewport, inside the shell's focus coordinator. */
export function AppSurface(): ReactElement {
  const restored = useRestore((state) => state.id);
  return (
    <PrimaryFocusCoordinatorProvider>
      <div className="flex h-safe-dvh flex-col">
        <div className="relative flex min-h-0 flex-1 overflow-clip">
          <DndContext>
            {sideStrip ? (
              <SideTabStrip edge="left" ownsTitleBar={false} />
            ) : null}
            <TopLevelSurfaceActivationProvider>
              <TopLevelTabHost key={restored} />
              {restored !== null && <ReadLayoutOnSwitch />}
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
            {openingIntentProtocol ? <Toaster /> : null}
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
                    <TabNavigationRouteBridge />
                    <NewTaskActionHost />
                    <OpeningIntentStreams navigate={router.navigate} />
                    <EpicSessionControllerBridge />
                    <OwnershipAnswer>
                      <AppSurface />
                    </OwnershipAnswer>
                  </WindowsBridgeContext.Provider>
                </HostRuntimeProvider>
              </RoutedKeybindings>
            </TooltipProvider>
          </ThemeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const routes = [
    "/",
    "/draft/$draftId",
    "/epics/$epicId",
    "/epics/$epicId/$tabId",
  ].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({
      initialEntries: [`/draft/${firstDraftId}`],
    }),
  });
}

const root = document.querySelector("#root");
if (root === null) throw new Error("new draft shortcut fixture root missing");
const router = buildRouter();
createRoot(root).render(<RouterProvider router={router} />);
