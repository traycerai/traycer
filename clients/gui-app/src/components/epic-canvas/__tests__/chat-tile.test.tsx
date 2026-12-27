import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
// First, so that it takes the mocked `useHostBinding` below: loaded from inside
// the runtime's own mock, through the runtime provider, it would get the real one.
import "@/hooks/use-write-press";
import { subscribeTeamMemberRemovedClose } from "@traycer-clients/shared/host-transport/team-member-removed-close";
import { appHostDoorObserver } from "@/lib/host/host-door-observer";
import {
  FirstChatPane,
  FirstChatScope,
  FirstChatSurface,
} from "../first-chat-wait";
import { useFirstChatPending } from "../first-chat-pending";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { HIDDEN_FLUSH_INTERVAL_MS } from "@/stores/chats/stream-flush-coordinator";
import { resetPendingHydrationRestoreForTesting } from "@/stores/chats/chat-tab-pending-hydration-restore";
import { resetReadingPositionServiceForTests } from "@/lib/reading-position";
import { REVEAL_PAINT_HOLD_CAP_MS } from "@/components/epic-canvas/renderers/chat-tile-reveal-paint-hold";
import { CHAT_LOAD_DEADLINE_MS } from "@/components/epic-canvas/renderers/chat-pre-content";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import * as courierChatModule from "@/components/courier/use-courier-chat";
import * as backgroundTranscriptModule from "@/hooks/chats/use-background-transcript";
import * as chatCloneModule from "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch";
import {
  readUnsentMessage,
  useUnsentMessageStore,
} from "@/stores/chats/unsent-message-store";
import {
  retryClosedChatSessions,
  subscribeChatSessionWakeRetry,
} from "@/lib/chats/chat-session-wake-retry";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import * as chatMessagesModule from "@/components/chat/chat-messages";
import { toast } from "sonner";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { EnvironmentHostRead } from "@/hooks/environment/use-environment-host-read-query";
import { createReferenceHostClient } from "@/components/chat/__tests__/agent-reference-chip-support";
import { AgentFocusRequestEffects } from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import {
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { AgentReferenceChip } from "@/components/chat/agent-reference-chip";
import { SwitcherLastTileRow } from "@/components/epic-canvas/mobile/switcher-last-tile-row";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import {
  chatPlacementAuthority,
  markOwnerlessReferenceTile,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  NegotiatingChatClient,
  type WireOpen,
} from "@/lib/registries/__tests__/negotiating-chat-wire";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  clearLandedInitialChats,
  markInitialChatLanded,
  useInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import {
  setAppSuspended,
  holdChatNotificationPresence,
} from "@/lib/notifications/notification-presence";
import {
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import { sandboxQueryKeys } from "@/lib/query-keys/sandbox-query-keys";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";
import type { AuthService } from "@/lib/auth/auth-service";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxCreateRequest,
} from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCreateFetchResult,
  SandboxLifecycleVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  type RenderResult,
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { modLabel } from "@/lib/keybindings/platform";
import { appLogger } from "@/lib/logger";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  forgetChatGreeting,
  readChatGreeting,
  recordChatGreeting,
} from "@/stores/task-bots/chat-greeting-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";

interface SenderTestPerson {
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

const teamDirectoryPeople = new Map<string, SenderTestPerson>();

function resolveTeamDirectoryPerson(userId: string): SenderTestPerson | null {
  return teamDirectoryPeople.get(userId) ?? null;
}

interface ForkCreateRequest {
  readonly parentId: string | null;
  readonly forkSource: {
    readonly sourceChatId: string;
    readonly interviewBlockId: string | null;
  };
}

const loadingSurfaceTestState = vi.hoisted(() => ({
  unresolvedWorkspaceRenderCount: 0,
}));
const workspaceSelectorTestState = vi.hoisted<{
  hostIds: string[];
  ownerIds: string[];
  inFlightWorktreeIntent: WorktreeIntent | null;
  failedWorktreePaths: readonly string[];
  isOwnerActive: boolean | null;
  hasActiveTurn: boolean | null;
  moveToHost: ((hostId: string) => void) | null;
}>(() => ({
  hostIds: [],
  ownerIds: [],
  inFlightWorktreeIntent: null,
  failedWorktreePaths: [],
  isOwnerActive: null,
  hasActiveTurn: null,
  moveToHost: null,
}));
const workspaceRpcTestState = vi.hoisted(() => ({
  methods: [] as string[],
  calls: [] as Array<{
    readonly hostId: string;
    readonly method: string;
    readonly params: object | undefined;
  }>,
  /** How the host answers a settings write; `null` takes it at once. */
  answerSettingsWrite: null as (() => Promise<{ updated: boolean }>) | null,
  /** How the host answers `drafts.findFiles`; `null` answers none missing. */
  answerFindFiles: null as
    | (() => Promise<{
        readonly missing: string[];
        readonly unread: string[];
      }>)
    | null,
  settingsWrites: [] as Array<{
    readonly hostId: string;
    readonly chatId: string;
  }>,
  writtenRunSettings: [] as ChatRunSettings[],
  prestartSettings: [] as ChatRunSettings[],
}));
const forkCreateTestState = vi.hoisted(() => ({
  mutate: vi.fn<(input: ForkCreateRequest, options: object) => void>(),
  reset: vi.fn<() => void>(),
}));
const cloudChatListTestState = vi.hoisted(() => ({
  knownChatIds: new Set<string>(),
  rowOverrides: new Map<string, Partial<CloudChatSummaryV14>>(),
  creatorUserId: null as string | null,
  ownerUserId: null as string | null,
  /**
   * The owner host of a COLLABORATOR's row listing every known id, or `null`
   * for the viewer's own rows on this suite's host.
   */
  collaboratorRowHostId: null as string | null,
  /** Another person's row of every known id, listed ahead of the row above. */
  namesakeOwnerUserId: null as string | null,
  /** A read that is not enabled answers nothing, as the real query does. */
  honorsEnabled: false,
  fetchStatus: "idle" as "idle" | "fetching" | "paused",
  revision: 0,
  listeners: new Set<() => void>(),
  refetch: vi.fn<(...args: Array<unknown>) => Promise<unknown>>(),
}));
/** Hosts the app has a session with, apart from the authority's computers. */
const remoteSessionTestState = vi.hoisted(() => ({
  hostIds: new Set<string>(),
  listeners: new Set<() => void>(),
}));
const poolChatRoutingTestState = vi.hoisted(() => ({
  authority: null as SelectionAuthorityFixture | null,
  sandboxSessionReady: false,
  enabled: false,
  namedHostClientsEnabled: false,
  directoryEnabled: false,
  directoryConcluded: false,
  directoryEntryHostId: null as string | null,
  /** The hosts a ready session is open to, beside the authority's own. */
  readySessions: new Set<string>(),
}));
const poolDirectoryListeners = vi.hoisted(() => new Set<() => void>());
const poolComposerActionsTestState = vi.hoisted(() => {
  const account = { user: null as AuthenticatedUser | null };
  class SignedInAuth {}
  return {
    account,
    directoryEntry: null as HostDirectoryEntry | null,
    teamAttachCalls: [] as Array<{
      readonly epicId: string;
      readonly teamId: string;
    }>,
    // A class instance, as the app's auth is: query keys hold it.
    auth: Object.assign(new SignedInAuth(), {
      environmentCloud: () => ({ onOriginSignIn: () => true }),
      fetchAuthenticatedUser: () => Promise.resolve(account.user),
      getTeamEnvironment:
        vi.fn<(teamId: string) => Promise<TeamEnvironmentFetchResult>>(),
      revalidateCurrentContext: () =>
        Promise.resolve({ kind: "valid" as const }),
      // Nobody for the connector settings, which then read nothing.
      currentAuthEra: () => ({ identity: null, credentialGeneration: 1 }),
      getRequestContextProvider: () => ({
        onChange: () => () => undefined,
        onBearerRotated: () => () => undefined,
      }),
      createSandbox:
        vi.fn<
          (input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
        >(),
      listSandboxes: vi.fn<AuthService["listSandboxes"]>(),
      runSandboxVerb: vi.fn<AuthService["runSandboxVerb"]>(),
      supportsCapacityWait: vi.fn<() => boolean>(),
      chosenSignIn: vi.fn<AuthService["chosenSignIn"]>(),
      signInCurrent: vi.fn<AuthService["signInCurrent"]>(),
      getAccountGeneration: () => 0,
    }),
    openTransport:
      vi.fn<(hostId: string) => AttributableDurableStreamTransport>(),
  };
});
const nextConversationCreateTestState = vi.hoisted(() => ({
  useRealMutation: false,
  calls: [] as Array<{
    readonly hostId: string;
    readonly input: unknown;
  }>,
}));
const chatLocateTestState = vi.hoisted(() => ({
  requests: [] as Array<{
    readonly hostId: string;
    readonly target: RequestOfMethod<
      HostRpcRegistry,
      "chat.locateRow"
    >["target"];
    readonly respond: (ordinal: number) => Promise<void>;
  }>,
}));

/**
 * The queue dock's own cases run in a chat that is not drawn as a bot's or a
 * thread's conversation (a chat of another kind, or a bot's in the Detailed
 * view), where a person's queued message stays a row in the dock. The
 * conversation view draws it as a sent message in the transcript instead (the
 * cases that say so use the real answer).
 */
const dockChat = vi.hoisted(() => ({ forced: false }));

// The real wake, watched: a case that asks what starts a sandbox answers it.
vi.mock(import("@/lib/sandboxes/sandbox-wake"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, startSandboxWake: vi.fn(actual.startSandboxWake) };
});
vi.mock("@/components/courier/use-courier-chat", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/courier/use-courier-chat")
    >();
  return {
    ...actual,
    useCourierChatSkin: (chatId: string): boolean => {
      const real = actual.useCourierChatSkin(chatId);
      return dockChat.forced ? false : real;
    },
  };
});

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        poolChatRoutingTestState.enabled
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        remoteSessionTestState.hostIds.has(hostId) ||
        poolChatRoutingTestState.sandboxSessionReady ||
        poolChatRoutingTestState.authority?.hasLiveTransport(hostId) ||
        poolChatRoutingTestState.readySessions.has(hostId) ||
        actual.hasReadyRemoteSession(hostId),
      subscribeRemoteSessionReadiness: (listener: () => void) => {
        remoteSessionTestState.listeners.add(listener);
        const unsubscribe = actual.subscribeRemoteSessionReadiness(listener);
        return () => {
          remoteSessionTestState.listeners.delete(listener);
          unsubscribe();
        };
      },
    };
  },
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/agent/use-host-reachability")
    >();
  return {
    ...actual,
    useRemoteSessionPollReadiness: (hostId: string) => {
      const actualReady = actual.useRemoteSessionPollReadiness(hostId);
      return (
        poolChatRoutingTestState.authority?.hasLiveTransport(hostId) ||
        poolChatRoutingTestState.readySessions.has(hostId) ||
        actualReady
      );
    },
  };
});

const senderIdentityTestState = vi.hoisted(() => ({
  withholdResolvedIdentity: false,
}));
// The tile's own next-step/compact/implement-plan sends read this catalog to
// clamp a sticky `auto` permission to what the selected harness row actually
// honors (chat-tile.tsx's `nextStepSettings`). `MOCK_HOST_CLIENT.request`
// below never resolves, so the real `agent.gui.listHarnesses` query is
// permanently pending - this test state is the only way to hand the tile a
// settled row. Left empty, it reproduces the suite's pre-existing "catalog
// never answers" default for every other test in this file.
const harnessCatalogTestState = vi.hoisted<{
  harnesses: ReadonlyArray<GuiHarnessCatalogEntry>;
  toolbarModelsReady: boolean;
  pendingModelsProfileId: string | null;
  failedModelsProfileId: string | null;
}>(() => ({
  harnesses: [],
  toolbarModelsReady: false,
  pendingModelsProfileId: null,
  failedModelsProfileId: null,
}));
// The one host this suite runs on. The mocked binding/directory, the tile
// fixtures, and the per-host run-settings buckets all key off it, so they
// cannot drift apart into a fixture that tests a host the tile never sees.
// Hoisted because the module mocks below read it from their factories.
const { HOST_ID } = vi.hoisted(() => ({ HOST_ID: "host-test" }));

vi.mock("@/hooks/identity/use-person-identity", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/identity/use-person-identity")
    >();
  return {
    ...actual,
    usePersonIdentityResolver: () => {
      const resolve = actual.usePersonIdentityResolver();
      return senderIdentityTestState.withholdResolvedIdentity
        ? () => null
        : resolve;
    },
  };
});

const EMPTY_BROWSER_SESSIONS_STATE: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: true,
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 0,
  items: [],
  viewports: {},
  setViewport: () => Promise.reject(new Error("not used")),
  reportViewport: () => undefined,
  errorMessage: null,
  retry: () => undefined,
  openTab: () => Promise.reject(new Error("not used")),
  prepareOpenTab: () => {
    throw new Error("not used");
  },
  closeTab: () => Promise.resolve(),
  attachTab: () => Promise.reject(new Error("not used")),
  moveTab: () => Promise.reject(new Error("not used")),
};

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: (props: {
      readonly surface: {
        readonly hostId: string;
        readonly ownerId: string;
        readonly bindingResolved: boolean;
        readonly inFlightWorktreeIntent: WorktreeIntent | null;
        readonly failedWorktreePaths: readonly string[];
        readonly isOwnerActive: boolean;
        readonly hasActiveTurn: boolean;
        readonly onMoveToHost: ((hostId: string) => void) | null;
        readonly folderless: boolean;
      };
    }) => {
      workspaceSelectorTestState.hostIds.push(props.surface.hostId);
      workspaceSelectorTestState.ownerIds.push(props.surface.ownerId);
      workspaceSelectorTestState.inFlightWorktreeIntent =
        props.surface.inFlightWorktreeIntent;
      workspaceSelectorTestState.failedWorktreePaths =
        props.surface.failedWorktreePaths;
      workspaceSelectorTestState.isOwnerActive = props.surface.isOwnerActive;
      workspaceSelectorTestState.hasActiveTurn = props.surface.hasActiveTurn;
      workspaceSelectorTestState.moveToHost = props.surface.onMoveToHost;
      if (!props.surface.bindingResolved) {
        loadingSurfaceTestState.unresolvedWorkspaceRenderCount += 1;
      }
      return (
        <div
          data-testid="host-workspace-selector"
          data-binding-resolved={String(props.surface.bindingResolved)}
          data-folderless={String(props.surface.folderless)}
        />
      );
    },
    ActiveHostWorkspaceControls: () => null,
  }),
);

vi.mock("@/components/home/host-workspace-selector/chat-host-picker", () => ({
  ChatHostPicker: (props: {
    readonly hostId: string;
    readonly onMoveToHost: ((hostId: string) => void) | null;
  }) => (
    <button
      type="button"
      data-testid="chat-host-picker"
      data-host={props.hostId}
      onClick={() => props.onMoveToHost?.("host-next")}
    />
  ),
}));

interface HostRequestParams {
  readonly chatId?: string;
  readonly settings?: ChatRunSettings;
}

function requestFromHost(
  hostId: string,
  method: string,
  params: HostRequestParams | undefined,
) {
  workspaceRpcTestState.calls.push({ hostId, method, params });
  workspaceRpcTestState.methods.push(method);
  if (method === "chat.prestartRuntime" && params?.settings !== undefined) {
    workspaceRpcTestState.prestartSettings.push(params.settings);
  }
  if (method === "epic.createChat") {
    nextConversationCreateTestState.calls.push({ hostId, input: params });
    return Promise.resolve({
      chatId: params?.chatId,
      initialTurnStarted: true,
    });
  }
  if (method === "epic.updateChatRunSettings" && params?.chatId !== undefined) {
    workspaceRpcTestState.settingsWrites.push({
      hostId,
      chatId: params.chatId,
    });
    if (params.settings !== undefined) {
      workspaceRpcTestState.writtenRunSettings.push(params.settings);
    }
    return (
      workspaceRpcTestState.answerSettingsWrite?.() ??
      Promise.resolve({ updated: true })
    );
  }
  return new Promise(() => {});
}

/** Has every file it is asked about, and takes one. Anything else, a provider's models too, is refused. */
function locateFromHost(
  hostId: string,
  params: HostRequestParams | undefined,
): Promise<ChatLocateRowResponse> {
  const locateParams = params as RequestOfMethod<
    HostRpcRegistry,
    "chat.locateRow"
  >;
  return new Promise<ChatLocateRowResponse>((resolve) => {
    chatLocateTestState.requests.push({
      hostId,
      target: locateParams.target,
      respond: (ordinal) => {
        resolve({ found: true, ordinal, epoch: 1 });
        return Promise.resolve();
      },
    });
  });
}

function requestWithOptionsFromHost(
  hostId: string,
  method: string,
  params: HostRequestParams | undefined,
): Promise<unknown> {
  if (method === "chat.locateRow") return locateFromHost(hostId, params);
  if (method === "drafts.findFiles")
    return (
      workspaceRpcTestState.answerFindFiles?.() ??
      Promise.resolve({ missing: [], unread: [] })
    );
  if (method !== "drafts.putBlob")
    return Promise.reject(new Error(`${method} is not answered here`));
  void requestFromHost(hostId, method, params);
  return Promise.resolve({ ok: true });
}

const MOCK_HOST_CLIENT = {
  request: (method: string, params: HostRequestParams | undefined) =>
    requestFromHost(HOST_ID, method, params),
  requestWithOptions: (method: string, params: HostRequestParams | undefined) =>
    requestWithOptionsFromHost(HOST_ID, method, params),
  requestWithSignal: <Method extends keyof HostRpcRegistry & string>(
    method: Method,
    _params: RequestOfMethod<HostRpcRegistry, Method>,
    _signal: AbortSignal | undefined,
  ) => {
    workspaceRpcTestState.methods.push(method);
    return new Promise<never>(() => {});
  },
  createRequesterForHostId: (hostId: string) => ({
    ...MOCK_HOST_CLIENT,
    request: (method: string, params: HostRequestParams | undefined) =>
      requestFromHost(hostId, method, params),
    requestWithOptions: (
      method: string,
      params: HostRequestParams | undefined,
    ) => requestWithOptionsFromHost(hostId, method, params),
    requestWithSignal: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      signal: AbortSignal | undefined,
    ) => {
      if (method === "chat.locateRow")
        return locateFromHost(hostId, params as HostRequestParams);
      return MOCK_HOST_CLIENT.requestWithSignal(method, params, signal);
    },
    getActiveHostId: () => hostId,
    getActiveHost: () => {
      if (poolChatRoutingTestState.authority !== null) {
        return readAuthorityDirectoryEntry(hostId);
      }
      return hostId === POOL_HOST_ID ? poolEntry : MOCK_HOST_ENTRY;
    },
  }),
  getActiveHostId: () => HOST_ID,
  // The merged render tree reaches `client?.getActiveHost()` (owner-identity /
  // stream-runtime seam x #1227's in-tile fork dialog) - a partial client
  // mock fails every case in this file at once through the error boundary.
  getActiveHost: () => MOCK_HOST_ENTRY,
  getRequestContext: () => null,
  // The account a queued handoff was made for.
  getRequestContextUserId: () => "owner-1",
  onChange: () => () => undefined,
};
interface NamedChatTileRequester extends Omit<
  typeof MOCK_HOST_CLIENT,
  "requestWithSignal" | "getActiveHost"
> {
  readonly requestWithSignal: <Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    signal: AbortSignal | undefined,
  ) => Promise<ChatLocateRowResponse>;
  readonly getActiveHost: () => HostDirectoryEntry | null;
}

const namedHostRequesters = new Map<string, NamedChatTileRequester>();
function requesterForNamedDirectoryHost(hostId: string | null) {
  if (hostId === null) return null;
  if (hostId === HOST_ID) return MOCK_HOST_CLIENT;
  if (
    !poolChatRoutingTestState.namedHostClientsEnabled ||
    MOCK_HOST_DIRECTORY.findById(hostId) === null
  ) {
    return null;
  }
  const existing = namedHostRequesters.get(hostId);
  if (existing !== undefined) return existing;
  const requester = MOCK_HOST_CLIENT.createRequesterForHostId(hostId);
  namedHostRequesters.set(hostId, requester);
  return requester;
}
const MOCK_HOST_ENTRY = {
  hostId: HOST_ID,
  label: "Test host",
  kind: "local" as const,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  streamUrl: "ws://127.0.0.1:1/stream",
  version: null,
  transportDialability: "dialable" as const,
};
function readAuthorityDirectoryEntry(
  hostId: string,
): HostDirectoryEntry | null {
  const authority = poolChatRoutingTestState.authority;
  if (authority === null) return null;
  if (hostId === POOL_HOST_ID) return poolEntry;
  const computer = authority
    .fleetComputers()
    .find((host) => host.hostId === hostId);
  if (computer === undefined) return null;
  const entry = remoteEntry(hostId, null);
  const listed =
    poolComposerActionsTestState.directoryEntry?.hostId === hostId
      ? poolComposerActionsTestState.directoryEntry
      : directoryListTestState.entries?.find((row) => row.hostId === hostId);
  const metadata = listed ?? entry;
  const dead = authority
    .snapshot()
    .leases.some((lease) => lease.hostId === hostId && lease.status === "dead");
  return {
    ...entry,
    ...metadata,
    label:
      listed?.label ??
      (hostId === MOCK_HOST_ENTRY.hostId
        ? MOCK_HOST_ENTRY.label
        : metadata.label),
    transportDialability:
      listed?.transportDialability ??
      (dead ? "not-dialable" : metadata.transportDialability),
    ...(dead
      ? { remoteStatus: { ...entry.remoteStatus, connectivity: "offline" } }
      : {}),
  };
}

const MOCK_HOST_DIRECTORY = {
  onChange: (listener: () => void) => {
    poolDirectoryListeners.add(listener);
    return { dispose: () => poolDirectoryListeners.delete(listener) };
  },
  findById: (hostId: string) => {
    if (poolChatRoutingTestState.authority !== null) {
      return readAuthorityDirectoryEntry(hostId);
    }
    if (poolComposerActionsTestState.directoryEntry?.hostId === hostId) {
      return poolComposerActionsTestState.directoryEntry;
    }
    if (hostId === poolChatRoutingTestState.directoryEntryHostId) {
      return remoteEntry(hostId, null);
    }
    if (hostId === POOL_HOST_ID) return poolEntry;
    if (hostId === MOCK_HOST_ENTRY.hostId) return MOCK_HOST_ENTRY;
    return null;
  },
  knownHostIds: () =>
    (
      poolChatRoutingTestState.authority?.fleetComputers() ??
      directoryListTestState.entries
    )?.map((host) => host.hostId) ?? null,
  hasConcludedDiscovery: () =>
    poolChatRoutingTestState.directoryEnabled
      ? poolChatRoutingTestState.directoryConcluded
      : poolChatRoutingTestState.enabled,
  awaitsFirstListing: () => false,
  hasFailedDiscovery: () => false,
  getLocalHostId: () => MOCK_HOST_ENTRY.hostId,
  getLocalEntry: () => MOCK_HOST_ENTRY,
  refresh: () => Promise.resolve(),
};

function publishPoolDirectoryChange(): void {
  for (const listener of [...poolDirectoryListeners]) listener();
}

const MOCK_HOST_BINDING = {
  auth: poolComposerActionsTestState.auth,
  directory: MOCK_HOST_DIRECTORY,
  hostClient: {
    ...MOCK_HOST_CLIENT,
    resolveHostById: (hostId: string) => MOCK_HOST_DIRECTORY.findById(hostId),
  },
};

// The directory list the reachability hook reads. `null` leaves the real hook
// in charge (this file mounts no host binding, so it answers nothing); a case
// that needs the directory to name a host sets it and `afterEach` clears it.
// What the task says of the chat's host, and the viewer's sandbox list, when
// a case sets them; otherwise the real reads answer.
const taskSandboxTestState = vi.hoisted(
  (): {
    task: TaskSandboxHost | null;
    sandboxes: SandboxSummary[] | null;
    personalEnvironmentId: string | null;
  } => ({
    task: null,
    sandboxes: null,
    personalEnvironmentId: null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: (...args: Parameters<typeof actual.useSandboxList>) => {
      const real = actual.useSandboxList(...args);
      const sandboxes = taskSandboxTestState.sandboxes;
      return sandboxes === null
        ? real
        : { ...real, data: { sandboxes }, isLoading: false };
    },
    useSandboxRow: (...args: Parameters<typeof actual.useSandboxRow>) => {
      const real = actual.useSandboxRow(...args);
      const [field, id] = args;
      const sandboxes = taskSandboxTestState.sandboxes;
      return sandboxes === null
        ? real
        : sandboxes.find((row) => row[field] === id);
    },
    useSandboxHostListed: (hostId: string) => {
      const real = actual.useSandboxHostListed(hostId);
      return (
        taskSandboxTestState.sandboxes?.some((row) => row.hostId === hostId) ??
        real
      );
    },
    useSandboxListSelection: <T,>(
      ...args: Parameters<typeof actual.useSandboxListSelection<T>>
    ) => {
      const real = actual.useSandboxListSelection(...args);
      const [select] = args;
      const sandboxes = taskSandboxTestState.sandboxes;
      return sandboxes === null
        ? real
        : { ...real, data: select({ sandboxes }) };
    },
  };
});
vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-chat-sandbox-state")
    >();
  return {
    ...actual,
    useChatSandboxState: actual.useChatSandboxState,
  };
});
vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-subscription", () => ({
  useSandboxSetupSubscription: (
    _hostId: string,
    _epicId: string,
    _enabled: boolean,
  ) => ({ lastEvent: null }),
}));
/** What the chat answered the setup card's ask. */
const setupAsk = vi.hoisted(() => ({
  answer: undefined as boolean | Promise<boolean> | undefined,
}));
// The setup card's own cases cover the card; here it only asks its chat to send.
vi.mock("@/components/sandbox-setup/stamped-sandbox-setup-proposal", () => ({
  StampedSandboxSetupProposal: (props: {
    readonly nextStepActions: NextStepActionHandler | null;
  }) => (
    <button
      type="button"
      onClick={() => {
        setupAsk.answer = props.nextStepActions?.onSend({
          id: "fix",
          prompt: "Fix the setup.",
          file: { attrs: SETUP_BUILD_LOG, bytes: SETUP_BUILD_LOG_BYTES },
        });
      }}
    >
      Ask with a file
    </button>
  ),
}));
vi.mock("@/hooks/epic/use-task-sandbox-end", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-sandbox-end")>();
  return {
    ...actual,
    useTaskSandboxHost: (epicId: string, hostId: string | null) => {
      const real = actual.useTaskSandboxHost(epicId, hostId);
      return taskSandboxTestState.task ?? real;
    },
  };
});

const PERSONAL_SANDBOX_ENVIRONMENT = "env-personal";

const directoryListTestState = vi.hoisted(() => ({
  entries: null as readonly HostDirectoryEntry[] | null,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/host/use-host-directory-list-query")
    >();
  const useHostDirectoryList = () => {
    const real = actual.useHostDirectoryList();
    const entries = directoryListTestState.entries;
    if (entries === null) return real;
    return { ...real, data: entries, fetchStatus: "idle" as const };
  };
  return {
    ...actual,
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

// Where the tab's host keeps its settings, which decides whether an approval
// offers "Allow from now on…". The harness's host never answers
// `environment.status`, so the real read stays `pending`; a case that needs a
// settled placement names it here.
const environmentHostReadTestState = vi.hoisted<{
  override: EnvironmentHostRead | null;
}>(() => ({ override: null }));

vi.mock(
  "@/hooks/environment/use-environment-host-read-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-environment-host-read-query")
      >();
    return {
      ...actual,
      useEnvironmentHostReadQuery: (
        ...args: Parameters<typeof actual.useEnvironmentHostReadQuery>
      ) => {
        const real = actual.useEnvironmentHostReadQuery(...args);
        return environmentHostReadTestState.override ?? real;
      },
    };
  },
);

// The teams in the viewer's list of environments, and whether a read of the
// list is under way; `null` teams leaves the list unread unless the viewer's
// own environment is named.
const teamListTestState = vi.hoisted(() => ({
  teamIds: null as ReadonlyArray<string> | null,
  fetchStatus: "idle" as "idle" | "fetching",
  revision: 0,
  listeners: new Set<() => void>(),
}));
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const React = await import("react");
  return {
    useEnvironmentListQuery: () => {
      React.useSyncExternalStore(
        (listener) => {
          teamListTestState.listeners.add(listener);
          return () => teamListTestState.listeners.delete(listener);
        },
        () => teamListTestState.revision,
        () => teamListTestState.revision,
      );
      const { personalEnvironmentId } = taskSandboxTestState;
      const { teamIds, fetchStatus } = teamListTestState;
      return {
        data:
          personalEnvironmentId === null && teamIds === null
            ? undefined
            : {
                environments: [
                  ...(personalEnvironmentId === null
                    ? []
                    : [
                        {
                          environmentId: personalEnvironmentId,
                          ownerKind: "user",
                        },
                      ]),
                  ...(teamIds ?? []).map((environmentId) => ({
                    environmentId,
                    ownerKind: "organization",
                  })),
                ],
              },
        fetchStatus,
        error: null,
        isError: false,
        refetch: () => Promise.resolve(),
      };
    },
  };
});

// Which environment each host stands in; `null` leaves the real reads, which no
// host here answers.
const hostBindingsTestState = vi.hoisted(() => ({
  byHostId: null as ReadonlyMap<string, EnvironmentHostBinding> | null,
}));
vi.mock(
  "@/hooks/environment/use-host-environment-bindings-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-host-environment-bindings-query")
      >();
    return {
      ...actual,
      useHostEnvironmentBindings: (
        ...args: Parameters<typeof actual.useHostEnvironmentBindings>
      ) => {
        const real = actual.useHostEnvironmentBindings(...args);
        const { byHostId } = hostBindingsTestState;
        return byHostId === null ? real : { ...real, byHostId };
      },
    };
  },
);

// ENUMERATES deliberately - do NOT convert to an `importOriginal` spread.
// `@/lib/host` is a barrel of provider-coupled hooks, so the un-overridden
// residue is not inert: spreading leaks the real `useAuthService` into
// `EpicSessionProvider` -> `useStreamAuthRevalidator`, which throws "Host
// runtime hooks must be used inside a <HostRuntimeProvider>" from deep inside
// an unrelated component (~55 tests across these files). Enumeration fails the
// useful way instead: vitest names the missing export and the module.
// The cloud catalogue: the real read, unless a test says what it answered.
const sandboxCatalogueTestState = vi.hoisted(() => ({
  catalogue: null as SandboxCatalogue | null,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
      >();
    return {
      ...actual,
      useSandboxCatalogue: (enabled: boolean) => {
        const result = actual.useSandboxCatalogue(enabled);
        return sandboxCatalogueTestState.catalogue === null
          ? result
          : { ...result, data: sandboxCatalogueTestState.catalogue };
      },
    };
  },
);

// Spy on the sanitising markup parser every file icon runs on render, so a
// test can count how many rows re-rendered without reading component internals.
const trustedMarkupSpy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/trusted-markup", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/trusted-markup")>();
  return {
    ...actual,
    trustedMarkupToReactNodes: (
      ...args: Parameters<typeof actual.trustedMarkupToReactNodes>
    ) => {
      trustedMarkupSpy.calls += 1;
      return actual.trustedMarkupToReactNodes(...args);
    },
  };
});

// Same idea for the dock's todo rows: they draw one pending-status icon each.
const pendingTodoIconSpy = vi.hoisted(() => ({ renders: 0 }));
vi.mock("lucide-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react")>();
  const ActualCircleDashed = actual.CircleDashed;
  return {
    ...actual,
    CircleDashed: (props: ComponentProps<typeof ActualCircleDashed>) => {
      pendingTodoIconSpy.renders += 1;
      return <ActualCircleDashed {...props} />;
    },
  };
});

/** Whether a press takes the sign-in it was made under, as in the app. */
const writePressTestState = vi.hoisted(() => ({ takesSignIn: false }));
// A registered handoff goes out only on the account the window dials as, which
// the binding's client names; the driver reads the binding from here.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    writePressTestState.takesSignIn ||
    Object.keys(useInitialChatHandoffStore.getState().handoffs).length > 0
      ? MOCK_HOST_BINDING
      : null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    poolChatRoutingTestState.directoryEnabled ||
    poolChatRoutingTestState.enabled
      ? MOCK_HOST_BINDING
      : null,
  useOptionalHostClient: () => null,
  useHostDirectory: () => MOCK_HOST_DIRECTORY,
  useAuthService: () => poolComposerActionsTestState.auth,
  useHostClient: () => MOCK_HOST_CLIENT,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => MOCK_HOST_CLIENT,
}));

vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/use-durable-stream-transport")
  >()),
  useDurableStreamTransportFactory: () =>
    poolComposerActionsTestState.openTransport,
}));
vi.mock(
  "@/hooks/epic/use-epic-attach-environment-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-attach-environment-mutation")
    >()),
    useEpicAttachEnvironment: () => ({
      mutateAsync: (input: {
        readonly epicId: string;
        readonly teamId: string;
      }) => {
        poolComposerActionsTestState.teamAttachCalls.push({
          epicId: input.epicId,
          teamId: input.teamId,
        });
        return Promise.resolve({ environmentId: "team-env" });
      },
      isPending: false,
    }),
  }),
);

// useEpicCreateChatForHost (called inside ChatForkDialog) uses
// useTabHostClient, which calls useHostClient from @/lib/host/runtime
// directly (bypassing the barrel mock above). Mocking the hook directly avoids
// having to replicate the full @/lib/host/runtime export surface.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => MOCK_HOST_CLIENT,
}));

// The plan card's modal reads the resolved theme; this tree mounts no
// ThemeProvider. Same stub as plan-segment's own suite.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

// The composer's send button places Stop beside Send on a phone-width
// viewport; jsdom is desktop-width, so the phone case flips this explicitly.
const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.mobile,
}));

// The tile subscribes to the command catalog itself, because its next-step /
// compact / implement-plan sends bypass the composer and its picker store. The
// mocked host client above never resolves a request, so without this the
// catalog would stay loading forever and every `$` prompt would (correctly) be
// left as prose. Serve one skill so the gated conversion has something to
// resolve; unknown names still fall through to the ungated `/` fallback.
vi.mock("@/hooks/composer/use-slash-commands", async (importOriginal) => {
  const served = () => ({
    data: [
      {
        harnessId: "claude",
        name: "traycer-implement",
        description: "Implement a ticket",
        argumentHint: null,
        kind: "skill",
        metadata: { path: "/repo/.agents/skills/traycer-implement/SKILL.md" },
        source: "provider",
        preview: {
          kind: "text",
          primary: "Implement a ticket",
          secondary: null,
          mono: false,
        },
      },
    ],
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(undefined),
  });
  return {
    // Spread the real module rather than listing exports: the tile also imports
    // `NO_LOCAL_SLASH_COMMANDS` from here, and a hand-listed factory silently
    // breaks every test in this file the next time an export is added.
    ...(await importOriginal<
      typeof import("@/hooks/composer/use-slash-commands")
    >()),
    useSlashCommands: served,
    useSlashCommandsRead: served,
  };
});

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/epic/use-epic-chat-mutations")>();
  return {
    ...actual,
    useEpicCreateChatForHost: () => ({
      mutate: forkCreateTestState.mutate,
      isPending: false,
    }),
    // The fork dialog creates on the SELECTED host's client, not the tab's, so
    // the tab-scoped wrapper above no longer intercepts its submit. Stubbing
    // only that wrapper left the spread's REAL client hook in place: the fork
    // ran for real, the spy recorded nothing, and the assertion read `[0]` off
    // an undefined call.
    //
    // Unlike the wrapper above - which the tile tree reads for `mutate` and
    // `isPending` alone - this hook has consumers that call `reset()` and read
    // the result channel, so the stub carries the WHOLE `UseMutationResult`
    // surface. A partial one type-checks (the factory is untyped) and then
    // fails every case in the file at once on a member the test never mentions.
    useEpicCreateChatForHostClient: (
      client: HostClient<HostRpcRegistry> | null,
    ) =>
      nextConversationCreateTestState.useRealMutation
        ? actual.useEpicCreateChatForHostClient(client)
        : {
            mutate: forkCreateTestState.mutate,
            isPending: false,
            reset: forkCreateTestState.reset,
            error: null,
            variables: null,
            data: null,
            isError: false,
            isSuccess: false,
            isIdle: true,
            status: "idle",
            failureCount: 0,
            failureReason: null,
            isPaused: false,
            submittedAt: 0,
            context: null,
            mutateAsync: () => Promise.resolve({ initialTurnStarted: false }),
          },
  };
});

// HarnessModelPickerImpl (mounted inside the tile tree via the composer
// toolbar) resolves the create-profile gate's client through
// useHostClientForHostId, which unconditionally calls useHostClientFor,
// which calls useHostClient from @/lib/host/runtime directly (same barrel
// bypass as useTabHostClient above). Stub the hook directly, mirroring
// harness-model-picker.test.tsx's convention for this exact hook - null is a
// production-legitimate value (useProvidersListForClient/useHostQuery own the
// client === null disabled gate) so no consumer downstream needs a real
// client here.
//
// The fork dialog is the exception, and only since it began creating on the
// SELECTED host's client: its submit reads `getActiveHostId()` back off that
// client and RETURNS EARLY when it cannot resolve one, so a blanket `null`
// turned every fork submit in this file into a silent no-op. This suite's own
// host therefore resolves; every other id still answers null, leaving the
// gate's downstream queries disabled exactly as before.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: (hostId: string | null) =>
    requesterForNamedDirectoryHost(hostId),
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === null ? null : MOCK_HOST_DIRECTORY.findById(hostId),
}));

// The chat registry now OWNS its transport (built in its factory) and drives
// tests through the `__setChatStreamClientFactoryForTests` override, so it no
// longer consumes these per-tile hooks. They're stubbed only so any other
// consumer in the tile tree never builds a real socket under jsdom.
vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

// Dictation reads the person's selected host through its own surface binding;
// these tiles do not exercise it.
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  // No stream client means nothing has been negotiated yet, which is what
  // `null` says - the tile's Shells menu reads this and stays quiet.
  useStreamMethodSupport: () => null,
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...actual,
    useEffectiveHostId: () => {
      const effectiveHostId = actual.useEffectiveHostId();
      return poolChatRoutingTestState.authority === null
        ? "host-test"
        : effectiveHostId;
    },
    useDerivedEffectiveHostId: () => {
      const effectiveHostId = actual.useEffectiveHostId();
      return poolChatRoutingTestState.authority === null
        ? "host-test"
        : effectiveHostId;
    },
  };
});

// The tile's record gate consults `epic.listCloudChats` for a chat with no
// local doc record (post-sweep that is the ordinary
// state of a healthy owned chat, so the published row is the only local
// evidence left that it exists). Driven from test state at the hook boundary
// so a test can put this suite's chat in or out of the cloud list; `data` is
// always DEFINED so "not cloud-known" is a settled answer rather than a
// pending one.
//
// Rows are built as WHOLE `CloudChatSummary` values: the consumer reads
// `isOwnedByViewer` as well as `identity`, and an enumerating factory answers
// `undefined` for whatever it forgot - which a boolean predicate reads as
// "not the viewer's", silently re-closing the gate this exists to open. The
// return annotation is the gate: the next field the row gains fails
// `compile` here instead of quietly turning these tests red in CI.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importActual) => {
  const React = await import("react");
  return {
    ...(await importActual<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >()),
    useCloudChatList: (args: { readonly enabled: boolean }) => {
      React.useSyncExternalStore(
        (listener) => {
          cloudChatListTestState.listeners.add(listener);
          return () => cloudChatListTestState.listeners.delete(listener);
        },
        () => cloudChatListTestState.revision,
        () => cloudChatListTestState.revision,
      );
      const rows = [...cloudChatListTestState.knownChatIds].map(
        (chatId): CloudChatSummaryV14 => ({
          identity: {
            taskId: EPIC_ID,
            chatId,
            ownerUserId:
              cloudChatListTestState.ownerUserId ??
              (cloudChatListTestState.collaboratorRowHostId === null
                ? "owner-1"
                : "collaborator-1"),
          },
          ownerHostId: cloudChatListTestState.collaboratorRowHostId ?? HOST_ID,
          createdAt: 1,
          visibility: "task",
          title: null,
          isTitleEditedByUser: false,
          parentChatId: null,
          isArchived: false,
          runSettingsSummary: null,
          metadataUpdatedAt: 1,
          headSha256: null,
          publishedAt: null,
          throughRecordSeq: null,
          isOwnedByViewer:
            cloudChatListTestState.collaboratorRowHostId === null,
          ...(cloudChatListTestState.creatorUserId === null
            ? {}
            : { creatorUserId: cloudChatListTestState.creatorUserId }),
          ...cloudChatListTestState.rowOverrides.get(chatId),
        }),
      );
      const namesake = cloudChatListTestState.namesakeOwnerUserId;
      const listed =
        namesake === null
          ? rows
          : rows.flatMap((row) => [
              { ...row, identity: { ...row.identity, ownerUserId: namesake } },
              row,
            ]);
      return {
        data:
          cloudChatListTestState.honorsEnabled && !args.enabled
            ? undefined
            : { chats: listed },
        isError: false,
        isPending: false,
        isFetching: cloudChatListTestState.fetchStatus === "fetching",
        isEnabled: true,
        fetchStatus: cloudChatListTestState.fetchStatus,
        refetch: (...args: Array<unknown>) =>
          cloudChatListTestState.refetch(...args),
      };
    },
  };
});

// The composer's client-scoped `providers.list`. `null` leaves the real query,
// which `MOCK_HOST_CLIENT` never answers.
const composerProvidersTestState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    providers: null as ReadonlyArray<ProviderCliState> | null,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** A new list answer for tiles already mounted. */
    publish: (providers: ReadonlyArray<ProviderCliState>): void => {
      state.providers = providers;
      listeners.forEach((listener) => listener());
    },
  };
  return state;
});
const draftImageResolverTestState = vi.hoisted(() => ({
  hash: null as string | null,
  pending: null as Promise<ImageBytes | null> | null,
  bytes: null as ImageBytes | null,
  calls: [] as string[],
}));
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >();
    const { useSyncExternalStore } = await import("react");
    const removedProfiles: [] = [];
    return {
      ...actual,
      useProvidersListForClient: (
        client: Parameters<typeof actual.useProvidersListForClient>[0],
        activity: Parameters<typeof actual.useProvidersListForClient>[1],
      ) => {
        const query = actual.useProvidersListForClient(client, activity);
        const providers = useSyncExternalStore(
          composerProvidersTestState.subscribe,
          () => composerProvidersTestState.providers,
        );
        if (providers === null) return query;
        return {
          ...query,
          data: { providers },
          isLoading: false,
          status: "success" as const,
          isStale: false,
          fetchStatus: "idle" as const,
        };
      },
      useFollowedAccounts: (
        client: Parameters<typeof actual.useFollowedAccounts>[0],
        follows: boolean,
      ) => {
        const accounts = actual.useFollowedAccounts(client, follows);
        const providers = useSyncExternalStore(
          composerProvidersTestState.subscribe,
          () => composerProvidersTestState.providers,
        );
        return providers === null ? accounts : { providers, removedProfiles };
      },
    };
  },
);
vi.mock("@/lib/drafts/resolve-draft-image-bytes", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/drafts/resolve-draft-image-bytes")
    >();
  return {
    ...actual,
    resolveDraftImageBytes: (
      hash: string,
      target: Parameters<typeof actual.resolveDraftImageBytes>[1],
    ) => {
      if (hash !== draftImageResolverTestState.hash) {
        return actual.resolveDraftImageBytes(hash, target);
      }
      draftImageResolverTestState.calls.push(hash);
      return (
        draftImageResolverTestState.pending ??
        Promise.resolve(draftImageResolverTestState.bytes)
      );
    },
  };
});

// `useGuiHarnessCatalogForClient` supplies the lower next-step surfaces. The
// composer toolbar's host/model query stays pending unless a test explicitly
// supplies a settled target catalog below.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >();
  return {
    ...actual,
    useGuiHarnessCatalogForClient: () => ({
      harnesses: harnessCatalogTestState.harnesses,
      harnessesLoading: false,
      harnessesError: null,
      modelsLoading: false,
    }),
    useGuiHarnessesQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessesQueryForClient>[0],
      activity: Parameters<typeof actual.useGuiHarnessesQueryForClient>[1],
    ) => {
      const query = actual.useGuiHarnessesQueryForClient(client, activity);
      if (!harnessCatalogTestState.toolbarModelsReady) return query;
      return {
        ...query,
        data: { harnesses: harnessCatalogTestState.harnesses },
        isLoading: false,
        isPending: false,
        isError: false,
        error: null,
      };
    },
    useGuiHarnessModelsQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[0],
      harnessId: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[1],
      workingDirectory: Parameters<
        typeof actual.useGuiHarnessModelsQueryForClient
      >[2],
      activity: Parameters<typeof actual.useGuiHarnessModelsQueryForClient>[3],
    ) => {
      const query = actual.useGuiHarnessModelsQueryForClient(
        client,
        harnessId,
        workingDirectory,
        activity,
      );
      if (!harnessCatalogTestState.toolbarModelsReady) return query;
      if (
        harnessCatalogTestState.pendingModelsProfileId !== null &&
        harnessCatalogTestState.pendingModelsProfileId === activity.profileId
      ) {
        return {
          ...query,
          data: undefined,
          isPending: true,
          isError: false,
          error: null,
        };
      }
      if (
        harnessCatalogTestState.failedModelsProfileId !== null &&
        harnessCatalogTestState.failedModelsProfileId === activity.profileId
      ) {
        return {
          ...query,
          data: undefined,
          isPending: false,
          isError: true,
          error: null,
        };
      }
      const modelCatalog = harnessCatalogTestState.harnesses.find(
        (row) => row.id === harnessId,
      );
      // A row whose models are still loading has no list yet.
      const unlisted = modelCatalog === undefined || modelCatalog.modelsLoading;
      return {
        ...query,
        data: unlisted ? undefined : { harnessId, models: modelCatalog.models },
        isLoading: unlisted,
        isPending: unlisted,
        isError: false,
        error: null,
      };
    },
  };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { isAppFullscreenBlocked } from "@/lib/sandbox/overlay-owner";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import {
  hostRefusesEpicStore,
  recordHostOlderThanDataRefusal,
  clearHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetQueuedPromptBlobRepairForTests } from "@/hooks/chats/use-queued-prompt-blob-repair";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { ChatLocateRowResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ListEpicCollaboratorsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { epicCollaboratorsQueryKey } from "@/hooks/epics/epic-collaborators-query-key";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import { createAppQueryClient } from "@/lib/query-client";
import { useChatAccessDenial } from "@/components/epic-canvas/renderers/use-chat-computer-return";
import {
  ChatTile,
  ChatTileSessionView,
} from "@/components/epic-canvas/renderers/chat-tile";
import { parseTileRef } from "@/stores/epics/canvas/tile-schema";
import { PoolChatHandshakeChanged } from "@traycer-clients/shared/host-transport/chat-stream-client";
import * as sessionConnectivity from "@/lib/host/session-connectivity";
import * as hostConnectionRegistry from "@traycer-clients/shared/host-client/host-connection-registry";
import * as chatPrewarmHandoff from "@/components/epic-canvas/chat-prewarm-handoff";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type {
  ProviderCliState,
  ProviderManagedInstallState,
} from "@traycer/protocol/host/provider-schemas";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import {
  chatTranscriptEventRowId,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpRequest,
} from "@/stores/chats/chat-transcript-jump-store";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { useSubagentOpenStore } from "@/stores/chats/subagent-open-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { scopedChatOpenId } from "@/stores/chats/open-store-scope";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  ChatTileCompositionContext,
  reportChatTileComposing,
  useChatTileComposing,
} from "@/components/chat/composer/composer-composition";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { chatRow } from "@/components/task-bots/chat-rows";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks/classify-task-chat";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  beginChatLiveMove,
  clearChatLiveMove,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  getChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TestEpicSessionWrapper } from "./test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "./test-epic-session-harness";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatSessionStoreHandle,
  ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatAccessVerdict,
  ChatActiveTurn,
  ChatApprovalState,
  ChatPendingInterviewState,
  ChatPublicationFact,
  ChatQueuedItem,
  ChatQueuedPromptItem,
  ChatRoleFact,
  ChatRunSettings,
  ChatRunStatus,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  effectiveChatAccessVerdict,
  unconfirmedSendActionIdsOf,
} from "@/stores/chats/chat-session-store";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type {
  WorktreeBinding,
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/senders";
import type {
  ChatKind,
  ChatRecordSummaryV18,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  getFocusedComposerControls,
  resetFocusedComposerControlsForTests,
} from "@/lib/commands/composer-controls-registry";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  agentGuiListHarnessesV91,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import {
  buildIncompatibleReason,
  deriveUpgradeGuidance,
  missingMethodDetail,
} from "@traycer/protocol/framework/compat-helpers";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  userSubscription,
  teamSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import type { TaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { openMessageSchema } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import {
  computer,
  offline,
  openMovedChatTab,
  personalBinding,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { useSandboxPageRequestStore } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  closeChangeHost,
  useChangeHostDialogStore,
} from "@/stores/chats/change-host-dialog-store";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  reissueCheckedChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  readMountedChatTileBinding,
  useChatTileCopySurface,
} from "@/lib/chats/chat-tile-surface-owner";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";

import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";

import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { __chainCountForTests } from "@/lib/chats/chat-run-settings-write-queue";
import {
  convertReplicaChat,
  createPublishedChatSessionHandle,
} from "@/lib/chats/published-chat-session";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  isTileSurfacePaintHeld,
  publishTileSurfaceEnvironment,
  resetTileSurfaceEnvironmentRegistryForTesting,
  subscribeTileSurfacePaintHold,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import { useTabsStore } from "@/stores/tabs/store";
import {
  group as canvasGroup,
  pane as canvasPane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { messageFiles, readDeviceFile } from "@/lib/composer/message-files";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { buildComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import { fileTransfer } from "@/lib/composer/__tests__/file-drop-fixtures";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";
import { forgetListedSandboxStates } from "@/stores/sandboxes/listed-sandbox-states-store";
import type { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";

const EPIC_ID = "epic-chat-tile";
const CHAT_TILE_TAB_ID = "tab-test";
const THREAD_FORK_SURFACE = `chat-fork:${EPIC_ID}:${CHAT_TILE_TAB_ID}`;
const NEXT_CONVERSATION_TAB_ID = "chat-tile-next-conversation-tab";
const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: HOST_ID,
};
interface ChatTileTestNode {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
  readonly ownerUserId: string;
}

/** These routing cases keep the task on a computer while its named chat owner is cold. */
function mountColdNamedChatOwner(
  ownerHostId: string,
  ownerListed: boolean,
): SelectionAuthorityFixture {
  const appComputer = "app-serving-computer";
  const authority = mountTestSelectionAuthority({
    hosts: [
      fleetHost(appComputer, "remote"),
      ...(ownerListed ? [fleetHost(ownerHostId, "remote")] : []),
    ],
    readyComputers: [appComputer],
    pool: poolChatRoutingTestState.enabled ? "ready" : "disabled",
  });
  if (ownerListed) authority.goCold(ownerHostId);
  poolChatRoutingTestState.authority = authority;
  return authority;
}

// The list fixture advances Date and timers but leaves performance.now real.
// For waits without a clock correction, run both clocks at the same speed.
function advanceElapsedTimeWithListClock(): void {
  const origin = Date.now();
  const elapsed = vi
    .spyOn(performance, "now")
    .mockImplementation(() => Date.now() - origin);
  onTestFinished(() => {
    elapsed.mockRestore();
  });
}

function startChatTileLossAuthority(
  ownerHostId: string,
): SelectionAuthorityFixture {
  const authority = mountTestSelectionAuthority({
    hosts: [fleetHost(ownerHostId, "remote")],
    readyComputers: [ownerHostId],
  });
  poolChatRoutingTestState.authority = authority;
  const snapshot = authority.snapshot();
  expect(snapshot.targetHostId).toBeNull();
  expect(snapshot.effectiveHostId).toBe(ownerHostId);
  expect(snapshot.servingPeer).toEqual({
    kind: "computer",
    hostId: ownerHostId,
  });
  expect(
    snapshot.leases.find((lease) => lease.hostId === ownerHostId)?.status,
  ).toBe("ready");
  return authority;
}

function mountReadyNamedChatOwnerWithPool(): SelectionAuthorityFixture {
  const authority = mountTestSelectionAuthority({
    hosts: [fleetHost(HOST_ID, "remote")],
    readyComputers: [HOST_ID],
    pool: "ready",
  });
  poolChatRoutingTestState.authority = authority;
  return authority;
}

function mountConnectingChatOwner(
  ownerHostId: string,
  evidencePath: "never-proven-pool" | "short-refusal-computer",
): void {
  const alreadyServed = evidencePath === "short-refusal-computer";
  const authority = mountTestSelectionAuthority({
    hosts: [fleetHost(ownerHostId, alreadyServed ? "local" : "remote")],
    localHostId: alreadyServed ? ownerHostId : null,
    readyComputers: alreadyServed ? [ownerHostId] : [],
  });
  if (alreadyServed) {
    authority.loseSession(ownerHostId);
    authority.refuseDial(ownerHostId);
  }
  poolChatRoutingTestState.authority = authority;
}

function loseComputerAndMoveTaskToPool(
  authority: SelectionAuthorityFixture,
): void {
  act(() => {
    authority.loseSession(HOST_ID);
    const snapshot = authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(
      snapshot.leases.find((lease) => lease.hostId === HOST_ID)?.status,
    ).toBe("dead");
    expect(snapshot.targetHostId).toBeNull();
    expect(snapshot.servingPeer).toEqual({ kind: "pool" });
    chatHarness.callbacksAt(0).onConnectionStatus("closed", null, null, null);
  });
}

/** The chat's draft as plain text, so a doubled or partial word fails. */
function chatDraftPlainText(): string {
  const content =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content;
  return content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

let pendingTabShellMounts = 0;

function PendingMoveTabShell() {
  const [mountId] = useState(() => {
    pendingTabShellMounts += 1;
    return pendingTabShellMounts;
  });
  return (
    <div data-testid="pending-move-tab-shell" data-mount-id={mountId}>
      <ChatTile
        node={CHAT_ARTIFACT}
        viewTabId="tab-test"
        tileId="pane-test"
        isActive
      />
    </div>
  );
}
const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
const RESTING_COPY_SANDBOX = {
  kind: "resting" as const,
  sandbox: sandboxSummaryFixture({
    id: "sbx-resting-copy",
    hostId: "owner-sandbox-host",
    state: "stopped",
    displayName: "resting-copy",
  }),
  configuration: { kind: "personal" as const },
};
const QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Queued prompt" }],
    },
  ],
};
const SECOND_QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Second queued prompt" }],
    },
  ],
};
const PENDING_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "pending message" }],
    },
  ],
};
const MOBILE_SEND_IMAGE_HASH = "f".repeat(64);
const MOBILE_SEND_IMAGE_DRAFT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "mobile-send-image",
            fileName: "mobile.png",
            hash: MOBILE_SEND_IMAGE_HASH,
            b64content: null,
            mimeType: "image/png",
            size: 4,
            byHashEligible: true,
          },
        },
        { type: "text", text: "mobile first draft" },
      ],
    },
  ],
};
const QUEUED_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "queued-model",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const UPDATED_QUEUE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-live",
  permissionMode: "full_access",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const INITIAL_HANDOFF_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Initial landing prompt" }],
    },
  ],
};
const INITIAL_HANDOFF_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-handoff",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const LATE_LINE =
  "Auto isn’t on yet. This chat may still run with Full access.";
const SESSION_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-live",
  permissionMode: "full_access",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
// `SESSION_SETTINGS` twin with `permissionMode: "auto"`, for the next-step
// clamp cases. Installed as the CHAT'S OWN persisted settings (rather than
// set through the composer toolbar) so a later snapshot carrying the same
// tuple never trips `authoritativeSettingsChanged` in the session store and
// silently overwrites it with an unrelated value.
const AUTO_SESSION_SETTINGS: ChatRunSettings = {
  ...SESSION_SETTINGS,
  permissionMode: "auto",
};

interface ChatHarness {
  readonly sent: ChatSubscribeClientFrame[];
  install(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
  ): void;
  installWithSettings(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
  ): void;
  installWithMessages(messages: ReadonlyArray<Message>): void;
  /**
   * `installWithSettings` plus the chat's own event log. The composer seeds
   * itself off the FIRST snapshot, so a fact carried by an event - import
   * provenance is the one that matters here - has to be in that snapshot;
   * re-emitting it later tests a chat that was already seeded without it.
   */
  installWithEvents(
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
    events: ReadonlyArray<ChatEvent>,
  ): void;
  installDeferred(): void;
  usePersonWriteFrames(): void;
  streamCreations(): number;
  resnapshotRequests(): number;
  callbacks(): ChatStreamCallbacks;
  callbacksAt(index: number): ChatStreamCallbacks;
  teardown(): void;
}

const harness = createEpicSessionTestHarness(EPIC_ID);
const chatHarness = createChatHarness();

const SEED: EpicHarnessSeed = {
  title: "Epic Chat Tile",
  artifactRecords: [],
  chats: [
    listedChatRecord({
      chatId: CHAT_ARTIFACT.id,
      title: CHAT_ARTIFACT.name,
      parentChatId: null,
      ownerUserId: "owner-1",
      originHostId: HOST_ID,
      docResident: true,
    }),
  ],
};

function createChatHarness(): ChatHarness {
  const sent: ChatSubscribeClientFrame[] = [];
  let resnapshotRequests = 0;
  let accessPublication = true;
  let callbacks: ChatStreamCallbacks | null = null;
  const callbacksByStream: ChatStreamCallbacks[] = [];
  let streamCreations = 0;
  const installStream = (
    snapshot: {
      readonly access: "owner" | "viewer";
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly settings: ChatRunSettings | null;
      readonly events: ReadonlyArray<ChatEvent>;
      readonly messages: ReadonlyArray<Message>;
    } | null,
  ): void => {
    __setChatStreamClientFactoryForTests(
      (_epicId, _chatId, nextCallbacks, servingHostId) => {
        callbacks = nextCallbacks;
        callbacksByStream.push(nextCallbacks);
        streamCreations += 1;
        if (snapshot !== null) {
          const isPoolStream = servingHostId === POOL_HOST_ID;
          setTimeout(() => {
            nextCallbacks.onConnectionStatus("open", null, null, null);
            emitChatSnapshotWithMessages({
              callbacks: nextCallbacks,
              access: isPoolStream ? "viewer" : snapshot.access,
              queueItems: snapshot.queueItems,
              settings: snapshot.settings,
              events: snapshot.events,
              messages: snapshot.messages,
              activeTurn: null,
              ...(isPoolStream
                ? {
                    canAct: false,
                    accessVerdict: {
                      kind: "refused",
                      code: "read-only-pool",
                    },
                  }
                : {}),
            });
          }, 0);
        }
        const client: ChatStreamClientHandle = {
          sendAction: (frame) => {
            sent.push(frame);
          },
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          accessPublicationProtocolSupported: () => accessPublication,
          autoPermissionModeProtocolSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => {
            resnapshotRequests += 1;
          },
          heldRecordsLine: () => null,
          close: () => undefined,
        };
        return client;
      },
    );
  };
  const installWithEvents = (
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
    events: ReadonlyArray<ChatEvent>,
  ): void => {
    installStream({
      access,
      queueItems,
      settings,
      events,
      messages: [hostUserMessage()],
    });
  };
  const installWithSettings = (
    access: "owner" | "viewer",
    queueItems: ReadonlyArray<ChatQueuedItem>,
    settings: ChatRunSettings | null,
  ): void => {
    installWithEvents(access, queueItems, settings, []);
  };
  return {
    sent,
    install: (access, queueItems) => {
      installWithSettings(access, queueItems, null);
    },
    installWithSettings,
    installWithEvents,
    installWithMessages: (messages) => {
      installStream({
        access: "owner",
        queueItems: [],
        settings: null,
        events: [],
        messages,
      });
    },
    installDeferred: () => installStream(null),
    usePersonWriteFrames: () => {
      accessPublication = false;
    },
    streamCreations: () => streamCreations,
    resnapshotRequests: () => resnapshotRequests,
    callbacks: () => {
      if (callbacks === null) throw new Error("expected chat callbacks");
      return callbacks;
    },
    callbacksAt: (index) => {
      if (index < 0 || index >= callbacksByStream.length) {
        throw new Error(`expected callbacks for stream ${index}`);
      }
      return callbacksByStream[index];
    },
    teardown: () => {
      __setChatStreamClientFactoryForTests(null);
      __getChatSessionRegistryForTests().disposeAll();
      sent.length = 0;
      resnapshotRequests = 0;
      accessPublication = true;
      callbacks = null;
      callbacksByStream.length = 0;
      streamCreations = 0;
    },
  };
}

function emitChatSnapshot(
  callbacks: ChatStreamCallbacks,
  access: "owner" | "viewer",
  queueItems: ReadonlyArray<ChatQueuedItem>,
  settings: ChatRunSettings | null,
): void {
  emitChatSnapshotWithMessages({
    callbacks,
    access,
    queueItems,
    settings,
    messages: [hostUserMessage()],
    activeTurn: null,
  });
}

function runStatusForActiveTurn(
  activeTurn: ChatActiveTurn | null,
): ChatRunStatus {
  if (activeTurn === null) return "idle";
  if (activeTurn.status === "stopping") return "stopping";
  return "running";
}

function emitChatSnapshotWithMessages(input: {
  readonly callbacks: ChatStreamCallbacks;
  readonly chatId?: string;
  readonly chatParentId?: string | null;
  readonly access: "owner" | "viewer";
  readonly accessOwnerUserId?: string;
  readonly queueItems: ReadonlyArray<ChatQueuedItem>;
  readonly settings: ChatRunSettings | null;
  readonly messages: ReadonlyArray<Message>;
  readonly events?: ReadonlyArray<ChatEvent>;
  readonly accumulatedFileChanges?: ReadonlyArray<ChatAccumulatedFileChange>;
  readonly activeTurn: ChatActiveTurn | null;
  readonly pendingInterviews?: ReadonlyArray<ChatPendingInterviewState>;
  readonly managedCommands?: ReadonlyArray<ManagedCommand>;
  readonly messageDelivery?: ChatMessageDeliveryV142 | null;
  readonly worktreeBinding?: WorktreeBinding | null;
  /** Whether the person may act; by default, only an owner may. */
  readonly canAct?: boolean;
  readonly chatRole?: ChatRoleFact;
  readonly accessVerdict?: ChatAccessVerdict;
  readonly publication?: ChatPublicationFact;
}): void {
  const effectiveCanAct = input.canAct ?? input.access === "owner";
  input.callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: input.chatId ?? CHAT_ARTIFACT.id,
    snapshot: {
      chat: {
        id: input.chatId ?? CHAT_ARTIFACT.id,
        parentId: input.chatParentId ?? null,
        userId: "owner-1",
        hostId: HOST_ID,
        title: CHAT_ARTIFACT.name,
        createdAt: 0,
        updatedAt: 0,
        isTitleEditedByUser: false,
        settings: input.settings,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [...input.messages],
        events: [...(input.events ?? [])],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: {
        role: input.access,
        ownerUserId: input.accessOwnerUserId ?? "owner-1",
        canAct: effectiveCanAct,
      },
      chatRole: input.chatRole ?? { kind: "bot" },
      accessVerdict:
        input.accessVerdict ??
        (effectiveCanAct
          ? { kind: "allowed" }
          : { kind: "refused", code: "not-owner" }),
      publication: input.publication ?? { kind: "published" },
      queue: { status: "idle", items: [...input.queueItems] },
      runStatus: runStatusForActiveTurn(input.activeTurn),
      activeTurn: input.activeTurn,
      pendingApprovals: [],
      pendingInterviews: [...(input.pendingInterviews ?? [])],
      pendingRequests: [],
      worktreeBinding:
        input.worktreeBinding === undefined
          ? testWorktreeBinding()
          : input.worktreeBinding,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [...(input.accumulatedFileChanges ?? [])],
      managedCommands: [...(input.managedCommands ?? [])],
      heldUpdates: [],
      portForwards: [],
      messageDelivery: input.messageDelivery,
    },
  });
}

/** Opens the dock's Sandboxes row, which starts collapsed. */
async function expandDockSandboxes(): Promise<void> {
  fireEvent.click(
    within(await screen.findByTestId("sandboxes-panel")).getByRole("button", {
      expanded: false,
    }),
  );
}

/** Opens the transcript's line for the sandboxes its agent made to their tiles. */
async function expandSandboxLine(): Promise<void> {
  onTestFinished(() =>
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId),
  );
  fireEvent.click(
    within(await screen.findByTestId("sandbox-group-card")).getByRole("button"),
  );
}

function testWorktreeBinding(): WorktreeBinding {
  return {
    entries: [
      {
        workspacePath: "/Users/test/project",
        mode: "local",
        repoIdentifier: null,
        worktreePath: null,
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
  };
}

function userSenderMessage(
  messageId: string,
  sender: UserMessageSender,
  text: string,
): Message {
  return {
    role: "user",
    messageId,
    sender,
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

function collaboratorResponse(
  displayName: string,
  avatarUrl: string,
): ListEpicCollaboratorsResponse {
  return collaboratorResponseFor("sender-collaborator", displayName, avatarUrl);
}

function collaboratorResponseFor(
  userId: string,
  displayName: string,
  avatarUrl: string,
): ListEpicCollaboratorsResponse {
  return {
    collaborators: [collaboratorEntry(userId, { displayName, avatarUrl })],
    collaboratorsAvailable: true,
  };
}

function publishCollaboratorQueryError(
  queryClient: QueryClient,
  viewerUserId: string,
  code: "E_CLOUD_REQUEST_REFUSED" | "FORBIDDEN",
): void {
  const query = queryClient.getQueryCache().find({
    queryKey: epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, viewerUserId),
    exact: true,
  });
  if (query === undefined) {
    throw new Error("expected the tile's collaborator query entry");
  }
  query.setState({
    error: new HostRpcError({
      code,
      requestId: "chat-tile-collaborators",
      method: "epic.listCollaborators",
      message: "Synthetic collaborator read failure",
      fatalDetails: null,
    }),
    status: "error",
    fetchStatus: "idle",
  });
}

async function renderChatTileWithAccountACollaborator(): Promise<QueryClient> {
  // A task's top-level chat draws as a conversation unless this device shows
  // it in Detailed view; these cases read the transcript's rows, so they
  // switch it on (the shared cleanup switches it off).
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  senderIdentityTestState.withholdResolvedIdentity = true;
  chatHarness.teardown();
  chatHarness.installWithMessages([
    hostUserMessage(),
    userSenderMessage(
      "cached-collaborator-sender",
      { type: "user", userId: "sender-collaborator" },
      "Cached collaborator message",
    ),
  ]);
  const queryClient = createAppQueryClient();
  onTestFinished(() => queryClient.clear());
  const accountAKey = epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, "owner-1");
  render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
  await waitForChatTileLoaded();
  await screen.findByText("Cached collaborator message");
  act(() => {
    queryClient.setQueryData(
      accountAKey,
      collaboratorResponse(
        "Grace account A",
        "https://images.example.test/grace-account-a.png",
      ),
    );
  });
  await screen.findByText("Grace account A");
  return queryClient;
}

function chatStarterRecord(
  starterUserId: string | null,
): ChatRecordSummaryV18 & { readonly ownerEpoch: 0 } {
  return {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: "owner-1",
    originHostId: HOST_ID,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    head: null,
    ...(starterUserId === null ? {} : { starterUserId }),
  };
}

function installHostDirectory(rows: ReadonlyArray<HostDirectoryEntry>): void {
  const byId = new Map(rows.map((row) => [row.hostId, row]));
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => byId.get(hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

function publishChatStarter(starterUserId: string | null): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  act(() => {
    handle.store
      .getState()
      .applyChatRecords([chatStarterRecord(starterUserId)], null);
  });
}

function hostUserMessage(): Message {
  return {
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
  };
}

function poolWindowedSnapshot(
  input:
    | {
        readonly ownerUserId?: string;
        readonly hostId?: string;
        readonly messageId?: string;
        readonly epoch?: number;
        readonly indexRevision?: number | null;
        readonly messageText?: string;
        readonly canAct?: boolean;
        readonly additionalMessages?: ReadonlyArray<OpenMessage>;
        readonly chatRole?: ChatRoleFact;
        readonly accessVerdict?: ChatAccessVerdict;
        readonly publication?: ChatPublicationFact;
      }
    | undefined,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const {
    ownerUserId = "owner-1",
    hostId = HOST_ID,
    messageId,
    epoch = 1,
    indexRevision = 1,
    messageText = "Windowed pool message",
    canAct = false,
    additionalMessages = [],
    chatRole = { kind: "bot" },
    accessVerdict,
    publication = { kind: "published" },
  } = input ?? {};
  const resolvedMessageId =
    messageId ??
    (input?.messageText === undefined ? "pool-window-message" : messageText);
  const message = poolWindowedUserMessage(
    ownerUserId,
    resolvedMessageId,
    messageText,
  );
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    snapshot: {
      chat: {
        id: CHAT_ARTIFACT.id,
        parentId: null,
        userId: ownerUserId,
        hostId,
        title: "Chat 1",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId, canAct },
      chatRole,
      accessVerdict:
        accessVerdict ??
        (canAct
          ? { kind: "allowed" }
          : { kind: "refused", code: "read-only-pool" }),
      publication,
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: epoch,
      rowCount: 1 + additionalMessages.length,
      indexRevision,
      tail: {
        fromOrdinal: 0,
        messages: [message, ...additionalMessages],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}

function poolWindowedUserMessage(
  ownerUserId: string,
  messageId: string,
  messageText: string,
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: ownerUserId },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: messageText }],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

function sentOpenMessage(
  frame: Extract<ChatSubscribeClientFrame, { readonly kind: "send" }>,
): OpenMessage {
  return {
    role: "user",
    messageId: frame.messageId,
    sender: frame.sender,
    message: {
      kind: "user",
      content: frame.content,
      browserAnnotations: frame.browserAnnotations,
    },
    timestamp: 2,
    sessionAnchor: null,
  };
}

function expectMountedChatTileHandle(
  instanceId: string,
  handle: ChatSessionStoreHandle | undefined,
): void {
  expect(readMountedChatTileBinding(instanceId)?.handle).toBe(handle);
}

function poolSkeletonChunk(
  snapshot: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
  epoch: number,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    chunk: {
      epoch,
      fromOrdinal: 0,
      entries: [
        ...buildRowSkeleton(
          {
            messages: snapshot.snapshot.tail.messages,
            events: snapshot.snapshot.tail.events,
            activeTurnId: null,
            chatId: CHAT_ARTIFACT.id,
          },
          transcriptPreviewProjection,
          null,
        ),
      ],
      isFinal: true,
    },
  };
}

function poolLocatedAssistantMessage(): OpenMessage {
  return {
    role: "assistant",
    messageId: "assistant-pool-locate",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "pool-located-block",
        status: "completed",
        timestamp: 2,
        text: "Pool located assistant text",
        providerNotice: null,
      },
    ],
    startedAt: 1,
    timestamp: 2,
    turnId: "turn-pool-locate",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function poolLocatedSentMessageAssistant(): OpenMessage {
  return openMessageSchema.parse({
    role: "assistant",
    messageId: "assistant-pool-sent-message",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: "pool-located-send",
        status: "completed",
        timestamp: 2,
        toolName: "traycer_send_message",
        agentMessageSend: {
          receiverAgentId: "agent-recipient-test",
          message: "Made-up sent body for locate coverage",
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt: null,
        error: null,
      },
    ],
    startedAt: 1,
    timestamp: 2,
    turnId: "turn-pool-sent-message",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

function poolIndexClose(
  code: "CHAT_INDEX_BUILD_FAILED" | "CHAT_INDEX_UNAVAILABLE",
): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `${code}: this chat could not be read right now.`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function incompatibleChatSubscribeClose(): StreamCloseReason {
  const missingMethod = missingMethodDetail(
    "chat.subscribe",
    "client",
    chatSubscribeV18.schemaVersion,
    null,
    "theirs",
  );
  const incompatibleMethods = [missingMethod];
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "INCOMPATIBLE",
      reason: buildIncompatibleReason(incompatibleMethods),
      incompatibleMethods,
      upgradeGuidance: deriveUpgradeGuidance(incompatibleMethods),
    },
  };
}

const EDIT_IMAGE_HASH = "e".repeat(64);
const EDIT_IMAGE_BYTES = 3 * 1024 * 1024;

/**
 * The fixture message, carrying one hash-only image the edit will inherit.
 *
 * Spelled out rather than spread over {@link hostUserMessage}: `Message` is a
 * union discriminated on `role`, and a spread-then-override object literal is
 * checked against the whole union at once, which resolves to the assistant
 * member and rejects `message`. The discriminant has to be written here.
 */
function hostUserMessageWithImage(): Message {
  return {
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
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "edit-img-1",
                  fileName: "shot.png",
                  hash: EDIT_IMAGE_HASH,
                  b64content: null,
                  mimeType: "image/png",
                  size: EDIT_IMAGE_BYTES,
                  byHashEligible: true,
                },
              },
              { type: "text", text: "Host chat content" },
            ],
          },
        ],
      },
      browserAnnotations: [],
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

/**
 * Free space in the image byte budget, to the byte.
 *
 * Binary-searched through the only observable the module exposes - what it
 * will and will not admit - because the answer has to be a DELTA here: this
 * tile mounts a real composer, and asserting an absolute figure would pin
 * whatever else that composer happens to be holding. Every probe releases, so
 * measuring never changes the thing measured.
 */
function measureFreeImageBytes(): number {
  let admissible = 0;
  let refused = LANDING_IMAGE_BUDGET_BYTES + 1;
  while (refused - admissible > 1) {
    const mid = Math.floor((admissible + refused) / 2);
    const reservation = tryReserveLandingImageBudget([
      { hash: null, bytes: mid },
    ]);
    if (reservation === null) {
      refused = mid;
      continue;
    }
    reservation.release();
    admissible = mid;
  }
  return admissible;
}

// Neither this suite's remembered pair (Claude) nor its default provider
// (Codex), so a settings tuple that names it can only have come from the
// import provenance.
const IMPORTED_SOURCE_PROVIDER = "opencode";

/**
 * The provenance session import writes as an imported chat's first event. It is
 * the only record of which provider the transcript came from - such a chat's own
 * `ChatRunSettings` stays null whenever the source listed no model at import
 * time, which is exactly when the composer has to fall back to something.
 */
function chatImportedEvent(): ChatEvent {
  return {
    eventId: "event-imported",
    type: "chat.imported",
    timestamp: 1,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {
      sourceProvider: IMPORTED_SOURCE_PROVIDER,
      nativeSessionId: "native-session-1",
      importedAt: 1,
      sourceCwd: "/Users/test/project",
    },
  };
}

const DELIVERED_A2A_MESSAGE_ID = "message-delivered-a2a";

/**
 * The shape a communication-graph `gui_message` origin ref points at: an A2A
 * message delivered into the RECEIVING chat, which lands as a user row.
 */
function deliveredA2aUserMessage(): Message {
  return {
    ...hostUserMessage(),
    messageId: DELIVERED_A2A_MESSAGE_ID,
    timestamp: 5,
  };
}

/**
 * A `agent.gui.listHarnesses` row shaped for `harnessCatalogTestState`,
 * filling in every field the schema requires with a value that never
 * constrains anything this suite tests except `supportedPermissionModes`.
 */
function harnessCatalogRow(overrides: {
  readonly id: GuiHarnessCatalogEntry["id"];
  readonly supportedPermissionModes: GuiHarnessCatalogEntry["supportedPermissionModes"];
}): GuiHarnessCatalogEntry {
  return {
    id: overrides.id,
    label: overrides.id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: overrides.supportedPermissionModes,
    nativeAutoJudge: false,
    availabilityPending: false,
    models: [],
    modelsLoading: false,
    modelsError: null,
  };
}

function modelCatalogRow(
  harnessId: GuiHarnessCatalogEntry["id"],
  slug: string,
): GuiHarnessCatalogEntry["models"][number] {
  return guiAgentModelOptionSchema.parse({
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: ["low", "medium", "high"].map((id) => ({
      id,
      label: id,
      description: null,
    })),
    metadata: {},
  });
}

function codexModelWithRunOptions(
  slug: string,
  effortIds: ReadonlyArray<string>,
  defaultReasoningEffort: string,
  serviceTierIds: ReadonlyArray<string>,
): GuiHarnessCatalogEntry["models"][number] {
  return {
    ...modelCatalogRow("codex", slug),
    defaultReasoningEffort,
    supportedReasoningEfforts: effortIds.map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: serviceTierIds[0] ?? null,
    supportedServiceTiers: serviceTierIds.map((id) => ({
      id,
      label: id,
      description: null,
    })),
  };
}

function replaceCodexModels(models: GuiHarnessCatalogEntry["models"]): void {
  harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
    (row) => (row.id === "codex" ? { ...row, models } : row),
  );
}

function installResolvedToolbarCatalog(): void {
  harnessCatalogTestState.toolbarModelsReady = true;
  harnessCatalogTestState.harnesses = [
    {
      ...harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: ["supervised", "full_access"],
      }),
      models: [modelCatalogRow("claude", "claude-live")],
    },
    {
      ...harnessCatalogRow({
        id: "codex",
        supportedPermissionModes: ["supervised"],
      }),
      models: [modelCatalogRow("codex", "queued-model")],
    },
  ];
}

// The first paint waits for the controls. These short transcripts fit in
// one viewport, unlike the default 400-row virtual scroll fixture.
function prepareShortChat(): void {
  setLegendListScrollContainerScrollHeightOverride(700);
  installResolvedToolbarCatalog();
  composerProvidersTestState.providers = [];
  // Default geometry gives every non-row element the entire viewport,
  // including the composer. Leave space for the message above it.
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const rect = bounds.getMockImplementation();
  if (!rect) throw new Error("missing viewport");
  bounds.mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-chat-lower-surfaces-overlay"))
      return new DOMRect(0, 560, 800, 140);
    return rect.call(this);
  });
}

function nextStepsAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "next-steps-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "next-steps-block",
        text: [
          "<TRAYCER_NEXT_STEPS>",
          "Implementation is complete.",
          "",
          "- [] /implementation-validation all",
          "</TRAYCER_NEXT_STEPS>",
        ].join("\n"),
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    timestamp: 2,
    turnId: "turn-next-steps",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/**
 * A finished turn whose one tool call sends the person a message, which the
 * bot's view draws (and announces when the turn ends).
 */
function sendToPersonAssistantMessage(): Message {
  const base = nextStepsAssistantMessage();
  if (base.role !== "assistant") throw new Error("expected an assistant row");
  const send = {
    receiverAgentId: COURIER_PERSON_RECIPIENT,
    message: "All done.",
    responseId: null,
    expectReply: false,
  };
  const blocks = accumulateEvent(
    accumulateEvent([], {
      type: "tool_call.started" as const,
      blockId: "send-to-person-block",
      timestamp: 2,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      input: {
        receiverAgentId: COURIER_PERSON_RECIPIENT,
        message: "All done.",
      },
      agentMessageSend: send,
    }),
    {
      type: "tool_call.completed" as const,
      blockId: "send-to-person-block",
      timestamp: 3,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: send,
      imageResults: [],
    },
  );
  return {
    ...base,
    messageId: "send-to-person-msg",
    blocks,
    turnId: "turn-send-to-person",
  };
}

const SETUP_BUILD_LOG_BYTES = new TextEncoder().encode("npm ci\n");
const SETUP_BUILD_LOG = {
  id: "setup-build-log",
  hash: "5e".repeat(32),
  fileName: "build-log.txt",
  mediaType: "text/plain",
  size: SETUP_BUILD_LOG_BYTES.length,
  uploadState: null,
};

/** A finished turn that proposed a sandbox setup. */
function setupProposalAssistantMessage(): Message {
  const base = nextStepsAssistantMessage();
  if (base.role !== "assistant") throw new Error("expected an assistant row");
  return {
    ...base,
    blocks: [
      toolCallBlockSchema.parse({
        type: "tool_call",
        blockId: "propose-block",
        status: "completed",
        timestamp: 2,
        startedAt: 1,
        toolName: "Propose",
        error: null,
        sandboxSetupProposal: sandboxSetupProposalStamp,
      }),
    ],
  };
}

const AGENT_PROSE = "Let me look at the repo before I answer.";

/** A finished turn whose only output is the agent's own prose. */
function proseAssistantMessage(): Message {
  // `Message` is a union on `role`: narrow before overriding its fields.
  const base = nextStepsAssistantMessage();
  if (base.role !== "assistant") throw new Error("expected an assistant row");
  return {
    ...base,
    messageId: "prose-msg",
    blocks: [
      {
        type: "text",
        blockId: "prose-block",
        text: AGENT_PROSE,
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    turnId: "turn-prose",
  };
}

/** One of several records one assistant turn folds together. */
function foldedTurnRecord(messageId: string, timestamp: number): Message {
  return {
    role: "assistant",
    messageId,
    startedAt: timestamp,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `text-${messageId}`,
        text: `Output of ${messageId}`,
        status: "completed",
        timestamp,
        providerNotice: null,
      },
    ],
    timestamp,
    turnId: "turn-folded",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

const SUBAGENT_BLOCK_ID = "subagent-block-1";

/** An assistant turn holding one subagent card with a conversation of its own. */
function subagentAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "subagent-msg",
    startedAt: 1,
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
        type: "subagent",
        blockId: SUBAGENT_BLOCK_ID,
        agentType: null,
        name: "Mendel",
        task: "Investigate the lifecycle.",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp: 2,
        startedAt: 2,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
      {
        type: "text",
        blockId: "subagent-child-text",
        parentBlockId: SUBAGENT_BLOCK_ID,
        text: "Words only the subagent said.",
        status: "completed",
        timestamp: 3,
        providerNotice: null,
      },
    ],
    timestamp: 3,
    turnId: "turn-subagent",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function runningBashAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "assistant-live",
    startedAt: 2,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      toolCallBlockSchema.parse({
        type: "tool_call",
        blockId: "bash-live",
        status: "streaming",
        timestamp: 3,
        startedAt: 3,
        toolName: "Bash",
        error: null,
        agentMessageSend: null,
        agentMessageReceipt: null,
      }),
    ],
    timestamp: 3,
    turnId: "turn-active",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function sandboxCreateAssistantMessage(
  sandboxIds: ReadonlyArray<string>,
): Message {
  return {
    role: "assistant",
    messageId: "sandbox-create-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: sandboxIds.map((sandboxId) =>
      toolCallBlockSchema.parse({
        type: "tool_call",
        blockId: `create-${sandboxId}`,
        status: "completed",
        timestamp: 2,
        toolName: "traycer_sandbox_create",
        error: null,
        agentMessageSend: null,
        agentMessageReceipt: null,
        sandbox: {
          sandboxId,
          hostId: `host-${sandboxId}`,
          name: sandboxId,
          os: "linux",
          cpus: 4,
          memoryMb: 8192,
        },
      }),
    ),
    timestamp: 3,
    turnId: "turn-sandbox-create",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function planAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "plan-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "plan",
        blockId: "plan:block-1",
        status: "completed",
        timestamp: 2,
        planStatus: "ready",
        planId: "plan-1",
        harnessId: "codex",
        source: {
          harnessId: "codex",
          sessionId: "session-1",
          turnId: "turn-plan",
          kind: "structured",
        },
        title: "Renderer plan",
        summary: "Preview-only plan body",
        markdownPreview: "## Preview-only plan body",
        fullContentRef: null,
        approvalId: null,
        supersededByPlanId: null,
        metadata: null,
        steps: [
          {
            id: "step-1",
            text: "Wire it",
            status: "pending",
            activeForm: null,
          },
        ],
        actions: [],
      },
    ],
    timestamp: 2,
    turnId: "turn-plan",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

// The `$` sibling of the fixture above. Kept separate rather than parameterized
// because every other next-step case asserts against the `/` prompt text.
function skillNextStepsAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "next-steps-msg",
    startedAt: 1,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "next-steps-block",
        text: [
          "<TRAYCER_NEXT_STEPS>",
          "Implementation is complete.",
          "",
          "- [] $traycer-implement Implement the runtime ticket.",
          "</TRAYCER_NEXT_STEPS>",
        ].join("\n"),
        status: "completed",
        timestamp: 2,
        providerNotice: null,
      },
    ],
    timestamp: 2,
    turnId: "turn-next-steps",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function streamingInterviewAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "streaming-interview-msg",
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
            question: "Which path should we take?",
            header: null,
            options: [
              { label: "Option A", description: null, preview: null },
              { label: "Option B", description: null, preview: null },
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
    turnId: "turn-interview",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function answeredInterviewAssistantMessage(): Message {
  const message = streamingInterviewAssistantMessage();
  if (message.role !== "assistant") {
    throw new Error("expected assistant interview fixture");
  }
  return {
    ...message,
    blocks: [
      {
        type: "interview",
        blockId: "question-1",
        status: "completed",
        timestamp: 4,
        toolName: "AskUserQuestion",
        title: "Need input",
        description: "One decision is required.",
        questions: [
          {
            questionId: null,
            question: "Which path should we take?",
            header: null,
            options: [
              { label: "Option A", description: null, preview: null },
              { label: "Option B", description: null, preview: null },
            ],
            multiSelect: false,
            allowsCustomAnswer: null,
          },
        ],
        answers: [
          {
            questionId: null,
            question: "Which path should we take?",
            values: ["Option A"],
            notes: null,
            selection: null,
          },
        ],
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
    timestamp: 4,
    turnId: "turn-active",
  };
}

function skippedInterviewAssistantMessage(): Message {
  const message = answeredInterviewAssistantMessage();
  if (message.role !== "assistant") {
    throw new Error("expected assistant interview fixture");
  }
  return {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === "interview"
        ? {
            ...block,
            status: "errored" as const,
            answers: [],
            error: "Skipped by user",
          }
        : block,
    ),
  };
}

function runningActiveTurn(): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId: "turn-active",
    status: "running",
    harnessId: "codex",
    model: "gpt-live",
    profileId: null,
    userMessageId: "message-1",
    startedAt: 3,
    updatedAt: 3,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function stoppingActiveTurn(): ChatActiveTurn {
  return {
    ...runningActiveTurn(),
    status: "stopping",
  };
}

function approvalState(
  approvalId: string,
  kind: ChatApprovalState["kind"],
): ChatApprovalState {
  return {
    kind,
    approvalId,
    toolName: kind === "plan" ? "plan" : "bash",
    description: "Review action",
    input: null,
    planId: kind === "plan" ? "plan-1" : null,
    actions: [],
    requestedAt: 4,
    reason: null,
    reviewing: null,
  };
}

function signInProfile(
  profileId: string,
  kind: "ambient" | "managed",
  authStatus: "authenticated" | "unauthenticated",
) {
  return legacyProfile({
    profileId,
    label: kind === "ambient" ? "Terminal account" : profileId,
    kind,
    enabled: true,
    authStatus,
  });
}

function signedOutTerminalProvider(
  providerId: "claude-code" | "codex",
  accountIds: readonly string[],
): ProviderCliState {
  return providerState({
    providerId,
    authStatus: "unauthenticated",
    profiles: [
      signInProfile("ambient", "ambient", "unauthenticated"),
      ...accountIds.map((profileId) =>
        signInProfile(profileId, "managed", "authenticated"),
      ),
    ],
  });
}

function installSignedOutCodexAccounts(): void {
  installResolvedToolbarCatalog();
  composerProvidersTestState.providers = [
    signedOutTerminalProvider("codex", [
      "profile-work",
      "profile-home",
      "profile-team",
      "profile-lab",
    ]),
  ];
}

function signedInTerminalCodex(): ProviderCliState {
  return providerState({
    providerId: "codex",
    authStatus: "authenticated",
    profiles: [
      signInProfile("ambient", "ambient", "authenticated"),
      signInProfile("profile-work", "managed", "authenticated"),
      signInProfile("profile-home", "managed", "authenticated"),
    ],
  });
}

async function pickSignedOutLocalCodexAccount(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^queued-model/ }));
  fireEvent.keyDown(await screen.findByRole("button", { name: / profile: / }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Local sign-in/ }),
  );
  expect(
    await screen.findByRole("button", {
      name: / profile: Local sign-in/,
    }),
  ).not.toBeNull();
}

interface HydratedChat {
  readonly settings: ChatRunSettings | null;
  readonly messages: ReadonlyArray<Message>;
  readonly queueItems: ReadonlyArray<ChatQueuedItem>;
}

const BLANK_CHAT: HydratedChat = {
  settings: null,
  messages: [],
  queueItems: [],
};

/** Mounts the tile on a new session whose first snapshot is `chat`. */
async function openHydratedChat(chat: HydratedChat) {
  chatHarness.teardown();
  chatHarness.installDeferred();
  const rendered = renderChatTile();
  await advanceLegendListTime(0);
  act(() => {
    chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    emitChatSnapshotWithMessages({
      callbacks: chatHarness.callbacks(),
      access: "owner",
      queueItems: chat.queueItems,
      settings: chat.settings,
      messages: chat.messages,
      activeTurn: null,
    });
  });
  await settleLegendList();
  return rendered;
}

/** Replaces every local draft with the suite's typed one, and nothing else. */
function seedTypedDraft(): void {
  useComposerDraftStore.setState({
    drafts: {
      [chatDraftKey(CHAT_ADDRESS)]: {
        content: PENDING_DRAFT_CONTENT,
        selection: null,
        browserAnnotations: [],
        resetEpoch: 0,
        revision: 0,
        draftId: null,
        hostRevision: 0,
        lastTouchedAt: 0,
        generation: 0,
        syncedGeneration: 0,
        ownerHostId: null,
        origin: null,
        publication: null,
        supersedes: null,
        chatTitle: null,
        epicTitle: null,
      },
    },
  });
}

/** Presses Send and returns the settings on the outgoing frame. */
async function sendDraft(): Promise<ChatRunSettings> {
  const send = await screen.findByRole("button", { name: "Send" });
  await waitFor(() => expect(send).toHaveProperty("disabled", false));
  fireEvent.click(send);
  const frame = chatHarness.sent.find((sent) => sent.kind === "send");
  if (frame === undefined) throw new Error("expected send frame");
  return frame.settings;
}

function renderChatTile() {
  return renderChatTileWithNode(CHAT_ARTIFACT);
}

async function renderCloudOnlyThreadTile(input: {
  readonly chatParentId: string | null;
  readonly cloudThreadRow: boolean;
  readonly openByAddress?: boolean;
}): Promise<void> {
  directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
  harness.teardown();
  chatHarness.teardown();
  harness.install(null, "editor");
  chatHarness.install("owner", []);
  if (input.cloudThreadRow) {
    cloudChatListTestState.knownChatIds.add("thread-Y");
    cloudChatListTestState.rowOverrides.set("thread-Y", {
      parentChatId: "thread-X",
      threadOf: "bot-B",
    });
  }
  if (input.openByAddress === true) {
    const filing = installChatOpenExpectation(
      { epicId: EPIC_ID, chatId: "thread-Y", hostId: HOST_ID },
      { ownerUserId: "owner-1", publicId: null },
      "thread-Y",
    );
    if (filing.kind !== "filed") {
      throw new Error("expected an open-by-address expectation");
    }
  }
  renderChatTileWithNode({
    ...CHAT_ARTIFACT,
    id: "thread-Y",
    name: "thread-Y",
  });
  await waitFor(() => expect(chatHarness.streamCreations()).toBe(1));
  act(() => {
    emitChatSnapshotWithMessages({
      callbacks: chatHarness.callbacks(),
      chatId: "thread-Y",
      chatParentId: input.chatParentId,
      chatRole: { kind: "thread" },
      access: "owner",
      queueItems: [],
      settings: null,
      messages: [hostUserMessage(), nextStepsAssistantMessage()],
      activeTurn: null,
    });
  });
  await screen.findByText("Implementation is complete.");
}

interface CapturedPoolTaskCallbacks {
  status: EpicStatusStreamCallbacks | null;
  state: EpicStateStreamCallbacks | null;
}

function installCompletePoolTaskWorker(): CapturedPoolTaskCallbacks[] {
  const sessions: CapturedPoolTaskCallbacks[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const session: CapturedPoolTaskCallbacks = { status: null, state: null };
    sessions.push(session);
    return createInProcessEpicRuntimeWorker({
      laneSelection: {
        support: () => "supported",
        subscribeSupport: () => () => undefined,
        stateStreamClientFactory: (_epicId, callbacks) => {
          session.state = callbacks;
          return { close: () => undefined };
        },
        statusStreamClientFactory: (_epicId, callbacks) => {
          session.status = callbacks;
          return { close: () => undefined };
        },
        artifactStreamClientFactory: () => ({
          applyUpdate: () => undefined,
          awareness: () => undefined,
          close: () => undefined,
        }),
        unaries: absentLaneUnaries(),
      },
    }).createWorker();
  });
  return sessions;
}

function mountColdPoolTask(): {
  readonly authority: SelectionAuthorityFixture;
  readonly taskTransport: PoolTaskTransportSpy;
} {
  poolChatRoutingTestState.enabled = true;
  poolChatRoutingTestState.directoryEnabled = true;
  poolChatRoutingTestState.directoryConcluded = true;
  const authority = startChatTileLossAuthority(HOST_ID);
  authority.goCold(HOST_ID);
  return {
    authority,
    taskTransport: installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST),
  };
}

function offerPersonalSandbox(
  authority: SelectionAuthorityFixture,
  sandboxHostId: string,
  sandboxId: string,
): void {
  sandboxCatalogueTestState.catalogue = readinessCatalogue({
    warm: 0,
    coldCreateMeasuredMs: 60_000,
  });
  poolComposerActionsTestState.account.user = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    [],
  );
  poolComposerActionsTestState.auth.createSandbox.mockImplementation(() => {
    poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
      sandboxHostId,
      null,
    );
    authority.publishFleet(
      [
        ...authority.fleetComputers(),
        {
          hostId: sandboxHostId,
          kind: "sandbox",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      null,
    );
    authority.connectComputer(sandboxHostId);
    publishPoolDirectoryChange();
    return Promise.resolve({
      kind: "ok",
      accepted: {
        sandboxId,
        hostId: sandboxHostId,
        sandbox: sandboxSummaryFixture({
          id: sandboxId,
          hostId: sandboxHostId,
          state: "creating",
          wakeBudgetMs: 60_000,
        }),
      },
    });
  });
}

async function completePoolTask(
  taskTransport: PoolTaskTransportSpy,
): Promise<void> {
  const controller = getEpicSessionController();
  await waitFor(() => {
    expect(taskTransport.sessions[0]?.status).not.toBeNull();
    expect(taskTransport.sessions[0]?.state).not.toBeNull();
    expect(taskTransport.sessions).toHaveLength(1);
  });
  expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).not.toBe(
    POOL_HOST_ID,
  );
  const task = taskTransport.sessions[0];
  assertPoolTaskLanes(task, "expected the T8 pool task lanes");
  act(() => {
    task.status.onConnectionStatus("open", null, null, null);
    task.state.onConnectionStatus("open", null, null, null);
    task.status.onSnapshot(poolStatusLaneSnapshot("pool-chat-epoch"), true);
    task.state.onSnapshot(
      poolStateLaneSnapshot("pool-chat-epoch", "Task served by pool"),
    );
  });
  await waitFor(() =>
    expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
      POOL_HOST_ID,
    ),
  );
}

function poolTaskStatusSnapshot(authorityEpoch: string) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (frame.kind !== "snapshot") throw new Error("expected status snapshot");
  return frame;
}

function poolTaskStateSnapshot(authorityEpoch: string) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: {
      revision: 0,
      meta: { title: "Task served by pool", updatedAt: 1 },
    },
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

function renderChatTileWithNode(node: {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
  readonly ownerUserId?: string;
}) {
  return renderChatTileWithOptions(node, CHAT_ARTIFACT.hostId, false);
}

function renderChatTileWithOptions(
  node: {
    readonly id: string;
    readonly instanceId: string;
    readonly type: "chat";
    readonly name: string;
    readonly hostId: string;
    readonly ownerUserId?: string;
  },
  tabHostId: string,
  probeTabHost: boolean,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = render(
    chatTileTestTreeWithOptions(queryClient, true, node, {
      tabHostId,
      probeTabHost,
    }),
  );
  return { ...view, queryClient };
}

function renderSwitchableChatTile() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
  return {
    ...rendered,
    setChatVisible: (visible: boolean) => {
      rendered.rerender(chatTileTestTree(queryClient, visible, CHAT_ARTIFACT));
    },
  };
}

function chatTileTestTree(
  queryClient: QueryClient,
  chatVisible: boolean,
  node: {
    readonly id: string;
    readonly instanceId: string;
    readonly type: "chat";
    readonly name: string;
    readonly hostId: string;
    readonly ownerUserId?: string;
  },
) {
  return chatTileTestTreeWithOptions(queryClient, chatVisible, node, {
    tabHostId: CHAT_ARTIFACT.hostId,
    probeTabHost: false,
  });
}

function chatTileTestTreeWithOptions(
  queryClient: QueryClient,
  chatVisible: boolean,
  node: {
    readonly id: string;
    readonly instanceId: string;
    readonly type: "chat";
    readonly name: string;
    readonly hostId: string;
    readonly ownerUserId?: string;
  },
  options: { readonly tabHostId: string; readonly probeTabHost: boolean },
) {
  return chatTileProviders(
    queryClient,
    chatVisible ? (
      <>
        {options.probeTabHost ? <TabHostIdProbe /> : null}
        <ChatTile
          node={node}
          viewTabId={CHAT_TILE_TAB_ID}
          tileId="pane-test"
          isActive
        />
        <ChangeHostDialogMount tabId={CHAT_TILE_TAB_ID} />
      </>
    ) : null,
    options.tabHostId,
  );
}

function chatTileLocatePairTree(
  queryClient: QueryClient,
  nodes: ReadonlyArray<ChatTileTestNode>,
) {
  return chatTileProviders(
    queryClient,
    <>
      {nodes.map((node, index) => (
        <div data-testid={`chat-tile-${node.instanceId}`} key={node.instanceId}>
          <ChatTile
            node={node}
            viewTabId={`tab-${node.instanceId}`}
            tileId={`pane-${node.instanceId}`}
            isActive={index === 0}
          />
        </div>
      ))}
    </>,
    CHAT_ARTIFACT.hostId,
  );
}

function TabHostIdProbe() {
  return <output data-testid="bound-tab-host-id">{useTabHostId()}</output>;
}

/** Where a session view reads its chat, and where the chat lives. */
interface SessionViewHosts {
  readonly tabHostId: string;
  /** Named apart from the tab's host by a published copy. */
  readonly ownerHostId: string | undefined;
}

const READ_ON_ITS_HOST: SessionViewHosts = {
  tabHostId: CHAT_ARTIFACT.hostId,
  ownerHostId: undefined,
};

function chatTileSessionViewTestTree(
  queryClient: QueryClient,
  handle: ChatSessionStoreHandle,
  isLiveSession: boolean,
  hosts: SessionViewHosts,
) {
  return chatTileProviders(
    queryClient,
    <ChatTileSessionView
      handle={handle}
      node={CHAT_ARTIFACT}
      viewTabId="tab-resting-copy-test"
      tileId="pane-resting-copy-test"
      isActive
      currentEpicId={EPIC_ID}
      ownerHostId={hosts.ownerHostId}
      restingSandbox={RESTING_COPY_SANDBOX}
      sandboxLine={null}
      readOnlyNotice={null}
      isLiveSession={isLiveSession}
      preContent={null}
    />,
    hosts.tabHostId,
  );
}

function renderRestingCopy(
  handle: ChatSessionStoreHandle,
  hosts: SessionViewHosts,
) {
  return render(restingCopyTestTree(handle, hosts));
}

/** Settles `handle` as a resting copy and returns that copy's tile. */
function restingCopyTestTree(
  handle: ChatSessionStoreHandle,
  hosts: SessionViewHosts,
) {
  act(() => {
    handle.store.setState({
      access: { role: "owner", ownerUserId: "owner-1", canAct: false },
      worktreeBinding: null,
      missingWorktreePaths: ["/Users/test/project"],
    });
  });
  workspaceSelectorTestState.hostIds.length = 0;
  workspaceSelectorTestState.ownerIds.length = 0;
  workspaceRpcTestState.methods.length = 0;
  workspaceRpcTestState.settingsWrites.length = 0;
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clearAll();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return chatTileSessionViewTestTree(queryClient, handle, false, hosts);
}

/**
 * The live tile of a chat whose sandbox rests: a tab opened while the sandbox
 * was awake stays bound to it, and the pool serves the stream at rest. The
 * tab's host answers nothing, so its workspace reads never settle.
 */
function renderServedAtRest(handle: ChatSessionStoreHandle) {
  // A sandbox task starts with no workspace folders and binds none.
  act(() => {
    handle.store.setState({ worktreeBinding: null, missingWorktreePaths: [] });
  });
  workspaceRpcTestState.methods.length = 0;
  workspaceRpcTestState.settingsWrites.length = 0;
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clearAll();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    chatTileSessionViewTestTree(queryClient, handle, true, READ_ON_ITS_HOST),
  );
}

function AuthorityChatTileDirectory(props: { readonly children: ReactNode }) {
  const leases = useSelectionAuthorityStore((state) => state.leases);
  const entries = leases
    .map((lease) => readAuthorityDirectoryEntry(lease.hostId))
    .filter((entry) => entry !== null);
  return (
    <HostDirectoryReadingContext value={{ entries, loading: false }}>
      {props.children}
    </HostDirectoryReadingContext>
  );
}

function chatTileProviders(
  queryClient: QueryClient,
  content: ReactNode,
  tabHostId: string,
) {
  const directoryEntries = directoryListTestState.entries;
  const contentWithDirectory =
    directoryEntries === null ? (
      content
    ) : (
      <HostDirectoryReadingContext
        value={{ entries: directoryEntries, loading: false }}
      >
        {content}
      </HostDirectoryReadingContext>
    );
  const contentWithTestDirectory =
    poolChatRoutingTestState.authority === null ? (
      contentWithDirectory
    ) : (
      <AuthorityChatTileDirectory>{content}</AuthorityChatTileDirectory>
    );
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <BrowserSessionsContext.Provider value={EMPTY_BROWSER_SESSIONS_STATE}>
            <TooltipProvider>
              <TestEpicSessionWrapper epicId={EPIC_ID}>
                <TabHostProvider hostId={tabHostId}>
                  <PersonMembersContext.Provider
                    value={resolveTeamDirectoryPerson}
                  >
                    {contentWithTestDirectory}
                  </PersonMembersContext.Provider>
                </TabHostProvider>
              </TestEpicSessionWrapper>
            </TooltipProvider>
          </BrowserSessionsContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function waitForChatTileLoaded(): Promise<void> {
  await waitFor(() => {
    // One body covers the whole wait, before and after the session handle
    // (`ChatTilePreContent`). The tests below assert it on screen, so this
    // absence is not vacuous.
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
  });
  // LegendList needs a few frames (plus its scroll-finish fallback) to
  // bootstrap its initial scroll position and measure rows in jsdom before
  // any message content actually mounts - see legend-list-test-environment.ts.
  await settleLegendList();
  await waitFor(() => {
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });
}

/** The button is no dead one: a press sends nothing and says why. */
function expectPressSays(button: HTMLButtonElement, reason: string): void {
  const toastsBefore = toastTexts().length;
  const sentBefore = chatHarness.sent.length;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(chatHarness.sent).toHaveLength(sentBefore);
  expect(toastTexts().slice(toastsBefore)).toEqual([reason]);
}

/**
 * Edits or deletes the person's own message where it is offered: the Detailed
 * view's message menu. A bot's conversation offers neither, so a case that
 * uses this renders the tile in its Detailed view.
 */
async function chooseOwnMessageAction(
  messageId: string,
  action: "Edit" | "Delete",
): Promise<void> {
  const trigger = await waitFor(() => {
    // The minimap's tick for the message carries its id too.
    const found = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[data-message-id="${messageId}"]`,
      ),
    )
      .flatMap((element) =>
        within(element).queryAllByRole("button", { name: "Message actions" }),
      )
      .at(0);
    if (found === undefined) {
      throw new Error(`Expected the message menu of ${messageId}`);
    }
    return found;
  });
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.keyDown(screen.getByRole("menuitem", { name: action }), {
    key: "Enter",
  });
}

function getButtonByAriaLabel(label: string): HTMLButtonElement {
  const button = queryButtonByAriaLabel(label);
  if (button === null) {
    throw new Error(`Expected a button labelled ${label}`);
  }
  return button;
}

function queryButtonByAriaLabel(label: string): HTMLButtonElement | null {
  const button = document.querySelector(`button[aria-label="${label}"]`);
  if (button === null) return null;
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${label} to resolve to a button`);
  }
  return button;
}

function pasteInlineEditText(text: string): void {
  fireEvent.paste(screen.getByRole("textbox", { name: "Edit message" }), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

function getButtonContainingText(text: string): HTMLButtonElement {
  const button = screen.getByText(text).closest("button");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${text} to be inside a button`);
  }
  return button;
}

function toastTexts(): string[] {
  return toast
    .getToasts()
    .flatMap((entry) =>
      "title" in entry && typeof entry.title === "string" ? [entry.title] : [],
    );
}

/**
 * The toolbar's left group (`ComposerToolbarLeft`) has no test id of its own,
 * so this locates it structurally: the smallest ancestor containing both the
 * attach-image button and the permission picker's trigger, which are the two
 * controls that div renders. Scoping matters here because an unrelated
 * `output[aria-live="polite"]` already exists elsewhere in the composer (the
 * unsupported-images message), so a document-wide query would prove nothing
 * about the retired "New mode applies to the next turn" note.
 */
function getComposerToolbarLeftGroup(): HTMLElement {
  const attachButton = getButtonByAriaLabel("Attach");
  const permissionButton = getButtonByAriaLabel("Full access");
  let node: HTMLElement | null = attachButton.parentElement;
  while (node !== null && !node.contains(permissionButton)) {
    node = node.parentElement;
  }
  if (node === null) {
    throw new Error("expected a common ancestor for the toolbar left group");
  }
  return node;
}

function registerWaitingChatHandoff(): void {
  const scope = {
    hostId: HOST_ID,
    userId: "owner-1",
    epicId: EPIC_ID,
  };
  const store = useInitialChatHandoffStore.getState();
  store.register({
    ...scope,
    chatId: CHAT_ARTIFACT.id,
    content: INITIAL_HANDOFF_CONTENT,
    settings: INITIAL_HANDOFF_SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "msg-test",
    clientActionId: "cai-test",
    createdAt: 1,
  });
  store.markChatCreated(scope, CHAT_ARTIFACT.id);
  store.markWaitingChat(scope);
}

function streamingAssistantMessage(): Message {
  return {
    role: "assistant",
    messageId: "assistant-live",
    startedAt: 2,
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "codex",
      displayName: "Codex",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "reasoning",
        blockId: "think-live",
        status: "streaming",
        timestamp: 3,
        content: "Weighing the options.",
        startedAt: 3,
      },
    ],
    timestamp: 3,
    turnId: "turn-active",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function deliverBlockEvent(
  event: Parameters<ChatStreamCallbacks["onBlockDelta"]>[0]["event"],
): void {
  act(() => {
    chatHarness.callbacks().onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      event,
    });
  });
}

function expectPoolActionsAbsent(): void {
  expect(screen.queryByRole("button", { name: "Start a sandbox" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Connect a computer" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Host: none selected" }),
  ).toBeNull();
}

describe("<ChatTile />", () => {
  beforeEach(() => {
    // The person made the fixture chat in this window, so it is open before
    // its host states a kind.
    noteChatCreatedHere(CHAT_ARTIFACT.id);
    // These cases read the dock's rows, which Default folds into chips.
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      overrides: {
        changedFiles: { size: "full" },
        sandboxes: { size: "full" },
        todo: { size: "full" },
      },
    });
    environmentHostReadTestState.override = null;
    poolChatRoutingTestState.authority = null;
    poolChatRoutingTestState.enabled = false;
    poolChatRoutingTestState.namedHostClientsEnabled = false;
    poolChatRoutingTestState.directoryEnabled = false;
    poolChatRoutingTestState.directoryConcluded = false;
    poolChatRoutingTestState.directoryEntryHostId = null;
    poolChatRoutingTestState.readySessions.clear();
    useListedSandboxStatesStore.setState({ byHostId: null });
    poolDirectoryListeners.clear();
    sandboxCatalogueTestState.catalogue = null;
    poolComposerActionsTestState.account.user = null;
    poolComposerActionsTestState.directoryEntry = null;
    poolComposerActionsTestState.teamAttachCalls.length = 0;
    nextConversationCreateTestState.calls.length = 0;
    nextConversationCreateTestState.useRealMutation = false;
    poolComposerActionsTestState.auth.createSandbox.mockReset();
    poolComposerActionsTestState.auth.createSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "fake failure",
    });
    poolComposerActionsTestState.auth.getTeamEnvironment.mockReset();
    poolComposerActionsTestState.auth.getTeamEnvironment.mockResolvedValue({
      kind: "not-a-member",
    });
    poolComposerActionsTestState.openTransport.mockReset();
    resetFakeDurableStreamTransports();
    poolComposerActionsTestState.openTransport.mockImplementation(
      fakeDurableStreamTransports().opener,
    );
    useDesktopDialogStore.getState().setReportIssueAvailable(false);
    stubImmediateImage();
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
    seedTypedDraft();
    useComposerRunSettingsStore.getState().resetForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    loadingSurfaceTestState.unresolvedWorkspaceRenderCount = 0;
    workspaceSelectorTestState.hostIds.length = 0;
    workspaceSelectorTestState.ownerIds.length = 0;
    workspaceSelectorTestState.inFlightWorktreeIntent = null;
    workspaceSelectorTestState.failedWorktreePaths = [];
    workspaceSelectorTestState.isOwnerActive = null;
    workspaceSelectorTestState.hasActiveTurn = null;
    workspaceRpcTestState.methods.length = 0;
    workspaceRpcTestState.calls.length = 0;
    workspaceRpcTestState.settingsWrites.length = 0;
    chatLocateTestState.requests.length = 0;
    workspaceRpcTestState.writtenRunSettings.length = 0;
    workspaceRpcTestState.prestartSettings.length = 0;
    forkCreateTestState.mutate.mockReset();
    forkCreateTestState.reset.mockReset();
    // The composer gates Send on a resolved (non-empty) model slug. Without a
    // host binding the catalog never resolves the empty default, so seed a
    // concrete default model so the composer reaches a sendable state.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "gpt-5-codex",
        profileId: null,
      },
    });
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    useInitialChatHandoffStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSurfaceHostSelectionStore.getState().resetForTests();
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.getState().resetForTests();
    useEpicCanvasStore.getState().discardTabState(NEXT_CONVERSATION_TAB_ID);
    resetFocusedComposerControlsForTests();
    cloudChatListTestState.knownChatIds.clear();
    cloudChatListTestState.rowOverrides.clear();
    cloudChatListTestState.collaboratorRowHostId = null;
    cloudChatListTestState.namesakeOwnerUserId = null;
    cloudChatListTestState.honorsEnabled = false;
    cloudChatListTestState.fetchStatus = "idle";
    cloudChatListTestState.refetch.mockReset();
    cloudChatListTestState.revision += 1;
    cloudChatListTestState.listeners.clear();
    teamDirectoryPeople.clear();
    senderIdentityTestState.withholdResolvedIdentity = false;
    harnessCatalogTestState.harnesses = [];
    harnessCatalogTestState.toolbarModelsReady = false;
    harnessCatalogTestState.pendingModelsProfileId = null;
    harnessCatalogTestState.failedModelsProfileId = null;
    composerProvidersTestState.providers = null;
    draftImageResolverTestState.hash = null;
    draftImageResolverTestState.pending = null;
    draftImageResolverTestState.bytes = null;
    draftImageResolverTestState.calls.length = 0;
    resetNegotiatedManifests();
  });

  describe("switch receipts", () => {
    const first = CHAT_ARTIFACT;
    const second = { ...first, id: "chat-2", instanceId: "inst-chat-2" };
    const chats = [first, second];

    beforeEach(() => {
      prepareShortChat();
      const reads = useThreadReadStore.getState();
      const canvas = useEpicCanvasStore.getState();
      onTestFinished(() => {
        useThreadReadStore.setState(reads, true);
        useEpicCanvasStore.setState(canvas, true);
      });
      useThreadReadStore.setState({
        byChatId: {},
        byViewer: {},
        viewerId: "owner-1",
      });
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      for (const node of chats) {
        const tabId = node.id;
        canvas.openEpicTabWithId(tabId, EPIC_ID, node.name);
        useEpicCanvasStore.setState((s) => ({
          canvasByTabId: {
            ...s.canvasByTabId,
            [tabId]: {
              root: canvasPane("pane", [node.instanceId]),
              activePaneId: "pane",
              tilesByInstanceId: { [node.instanceId]: node },
              sizesByGroupId: {},
            },
          },
        }));
      }
      canvas.setActiveTab(first.id);
    });

    function stampFor(
      at: number | { readonly first: number; readonly second: number },
      id: string,
    ): number {
      if (typeof at === "number") return at;
      return id === first.id ? at.first : at.second;
    }

    function publishRole(
      at: number | { readonly first: number; readonly second: number },
      role: {
        readonly chatKind: "bot" | "thread" | "agent";
        readonly threadOf: string | undefined;
      },
    ): void {
      const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (!epic) throw new Error("missing task session");
      const rows = chats.map(({ id }) =>
        chatProjection(id, {
          hostId: HOST_ID,
          userId: "owner-1",
          chatKind: role.chatKind,
          threadOf: role.threadOf,
          oldHistory: { version: 1, state: "new" },
          updatedAt: stampFor(at, id),
        }),
      );
      epic.store.setState({
        chats: {
          allIds: rows.map((row) => row.id),
          byId: Object.fromEntries(rows.map((row) => [row.id, row])),
        },
      });
    }

    function publish(
      at: number | { readonly first: number; readonly second: number },
    ): void {
      publishRole(at, { chatKind: "bot", threadOf: undefined });
    }

    it("reads only the visible, focused tail before, during and after a switch, preserving the New divider", async () => {
      for (const { id } of chats) {
        noteChatCreatedHere(id);
        onTestFinished(() => forgetChatCreatedHere(id));
      }
      chatHarness.installDeferred();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => client.clear());
      const tree = (visible: string) =>
        chatTileProviders(
          client,
          chats.map((node) => (
            <PaneVisibilityContext key={node.id} value={visible === node.id}>
              <ChatTile
                node={node}
                viewTabId={node.id}
                tileId="pane"
                isActive={visible === node.id}
              />
            </PaneVisibilityContext>
          )),
          HOST_ID,
        );
      const mounted = render(tree(first.id));
      await advanceLegendListTime(0);
      act(() => publish(5));
      await waitFor(() => expect(chatHarness.streamCreations()).toBe(2));
      const reads = () => useThreadReadStore.getState().byChatId;
      // Unloaded sessions never advance the read store.
      expect(reads()).toEqual({});
      const messagesByChat: Record<string, Message[]> = {
        [first.id]: [],
        [second.id]: [],
      };
      function deliverAssistant(chatIndex: number, id: string, at: number) {
        const reply = nextStepsAssistantMessage();
        if (reply.role !== "assistant") throw new Error("expected assistant");
        messagesByChat[id].push({
          ...reply,
          messageId: `${id}-msg-${String(at)}`,
          turnId: `${id}-turn-${String(at)}`,
          startedAt: at,
          timestamp: at,
          blocks: [
            toolCallBlockSchema.parse({
              type: "tool_call",
              blockId: `${id}-block-${String(at)}`,
              status: "completed",
              timestamp: at,
              startedAt: at,
              toolName: "mcp__traycer_a2a__traycer_send_message",
              error: null,
              agentMessageSend: {
                receiverAgentId: "person",
                message: `Reply ${id} at ${String(at)}`,
                responseId: null,
                expectReply: false,
              },
              agentMessageReceipt: null,
            }),
          ],
        });
        const callbacks = chatHarness.callbacksAt(chatIndex);
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks,
          chatId: id,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: messagesByChat[id],
          activeTurn: null,
        });
      }
      function arrive(
        at: number | { readonly first: number; readonly second: number },
      ) {
        chats.forEach(({ id }, index) => {
          deliverAssistant(index, id, stampFor(at, id));
        });
        publish(at);
      }
      act(() => arrive(10));
      expect(reads()).toEqual({});
      await settleLegendList();
      expect(reads()).toEqual({ [first.id]: { lastSeenAt: 10 } });
      // The tab store moves before the hosted surfaces exchange visibility.
      // This hook runs once per session body, including discarded attempts.
      const body = vi.spyOn(courierChatModule, "useDrawnOldHistory");
      act(() => useEpicCanvasStore.getState().setActiveTab(second.id));
      expect(body).not.toHaveBeenCalled();
      act(() => arrive({ first: 25, second: 20 }));
      expect(body).toHaveBeenCalledWith(first.id, true);
      expect(reads()).toEqual({ [first.id]: { lastSeenAt: 10 } });
      const firstHandle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        first.id,
        HOST_ID,
      );
      const secondHandle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        second.id,
        HOST_ID,
      );
      if (!firstHandle || !secondHandle) throw new Error("missing sessions");
      const firstVisibility = vi.spyOn(firstHandle, "setSurfaceVisibility");
      const firstAttention = vi.spyOn(firstHandle, "setSurfaceAttending");
      const visibility = vi.spyOn(secondHandle, "setSurfaceVisibility");
      const attention = vi.spyOn(secondHandle, "setSurfaceAttending");
      body.mockClear();
      mounted.rerender(tree(second.id));
      expect(body).toHaveBeenCalledWith(first.id, true);
      expect(body).toHaveBeenCalledWith(second.id, true);
      // Window blur/focus updates attention without re-rendering the tile body.
      body.mockClear();
      const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
      act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(attention).toHaveBeenLastCalledWith(second.id, false);
      expect(body).not.toHaveBeenCalled();
      hasFocusSpy.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(attention).toHaveBeenLastCalledWith(second.id, true);
      expect(body).not.toHaveBeenCalled();
      hasFocusSpy.mockRestore();
      body.mockRestore();
      await settleLegendList();
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 10 },
        [second.id]: { lastSeenAt: 20 },
      });
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      expect(firstVisibility).toHaveBeenCalledWith(first.id, false);
      expect(firstAttention).toHaveBeenCalledWith(first.id, false);
      expect(visibility).toHaveBeenCalledWith(second.id, true);
      expect(attention).toHaveBeenCalledWith(second.id, true);
      // A live receipt uses projection updatedAt with no per-message cap.
      act(() => publish({ first: 25, second: 30 }));
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 10 },
        [second.id]: { lastSeenAt: 30 },
      });
      // Returning to first draws the New divider above the bubble sent at 25,
      // then marks first seen at 25; the next show clears the divider.
      act(() => useEpicCanvasStore.getState().setActiveTab(first.id));
      mounted.rerender(tree(first.id));
      await settleLegendList();
      const dividers = document.querySelectorAll<HTMLElement>(
        "[data-unread-divider]",
      );
      expect(Array.from(dividers, (node) => node.textContent)).toEqual(["New"]);
      const divider = dividers[0];
      const seenReply = screen.getByText(`Reply ${first.id} at 10`);
      const unseenReply = screen.getByText(`Reply ${first.id} at 25`);
      expect(unseenReply.closest("[data-row-key]")?.contains(divider)).toBe(
        true,
      );
      expect(
        seenReply.compareDocumentPosition(divider) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(
        divider.compareDocumentPosition(unseenReply) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 25 },
        [second.id]: { lastSeenAt: 30 },
      });
      act(() => useEpicCanvasStore.getState().setActiveTab(second.id));
      mounted.rerender(tree(second.id));
      act(() => useEpicCanvasStore.getState().setActiveTab(first.id));
      mounted.rerender(tree(first.id));
      await settleLegendList();
      expect(document.querySelector("[data-unread-divider]")).toBeNull();
      // Blur, hide tile while restoring focus, hide document, and suspend app.
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      act(() => {
        window.dispatchEvent(new Event("blur"));
        publish({ first: 40, second: 30 });
      });
      const beforeGates = {
        [first.id]: { lastSeenAt: 25 },
        [second.id]: { lastSeenAt: 30 },
      };
      expect(reads()).toEqual(beforeGates);
      mounted.rerender(tree("none"));
      act(() => {
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        window.dispatchEvent(new Event("focus"));
        publish({ first: 45, second: 30 });
      });
      expect(reads()).toEqual(beforeGates);
      onTestFinished(() => {
        setAppSuspended(false);
        __setBrowserDocumentHiddenForTests(false);
      });
      act(() => __setBrowserDocumentHiddenForTests(true));
      mounted.rerender(tree(first.id));
      act(() => publish({ first: 50, second: 30 }));
      expect(reads()).toEqual(beforeGates);
      act(() => {
        setAppSuspended(true);
        __setBrowserDocumentHiddenForTests(false);
        publish({ first: 60, second: 30 });
      });
      expect(reads()).toEqual(beforeGates);
      act(() => setAppSuspended(false));
      expect(reads()).toEqual({
        [first.id]: { lastSeenAt: 60 },
        [second.id]: { lastSeenAt: 30 },
      });
    });

    it.each([false, true])(
      "waits for a successful, hydrated tail (Detailed view %s)",
      async (detailed) => {
        setCourierDetailedView(first.id, detailed);
        renderChatTile();
        await waitForChatTileLoaded();
        await settleLegendList();
        act(() =>
          chatHarness
            .callbacks()
            .onWindowedSnapshot(poolWindowedSnapshot({ canAct: true })),
        );
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          first.id,
          HOST_ID,
        );
        if (!handle) throw new Error("missing session");
        const { transcriptWindow } = handle.store.getState();
        const before = useThreadReadStore.getState().byChatId;
        act(() => {
          handle.store.setState({
            transcriptWindow: {
              ...transcriptWindow,
              rowCount: transcriptWindow.rowCount + 1,
            },
          });
          publish(10);
        });
        expect(useThreadReadStore.getState().byChatId).toBe(before);
        act(() => {
          handle.store.setState({
            transcriptWindow,
            fatalClose: {
              code: "CHAT_CLOSED",
              reason: "gone",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
          publish(20);
        });
        expect(useThreadReadStore.getState().byChatId).toBe(before);
        act(() => handle.store.setState({ fatalClose: null }));
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 20 },
        });
        // A thread advances on its updatedAt; a worker/agent chat never marks.
        act(() => {
          publishRole(30, { chatKind: "thread", threadOf: "bot-root" });
        });
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 30 },
        });
        act(() => {
          publishRole(40, { chatKind: "agent", threadOf: undefined });
        });
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 30 },
        });
      },
    );

    it.each(["history", "switch", "blur"] as const)(
      "rechecks live presence after layout invalidation (%s) before passive setup",
      async (invalidation) => {
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        onTestFinished(() => client.clear());
        function InvalidateInLayout() {
          useLayoutEffect(() => {
            if (invalidation === "history") {
              return holdChatNotificationPresence(first.instanceId);
            }
            if (invalidation === "switch") {
              useEpicCanvasStore.getState().setActiveTab(second.id);
              return () => useEpicCanvasStore.getState().setActiveTab(first.id);
            }
            vi.spyOn(document, "hasFocus").mockReturnValue(false);
            return () => {
              vi.spyOn(document, "hasFocus").mockReturnValue(true);
              window.dispatchEvent(new Event("focus"));
            };
          }, []);
          return null;
        }
        const tile = chatTileTestTree(client, true, first);
        const tree = (visible: boolean, blocked: boolean) => (
          <PaneVisibilityContext value={visible}>
            {tile}
            {blocked ? <InvalidateInLayout /> : null}
          </PaneVisibilityContext>
        );
        const mounted = render(tree(true, false));
        await waitForChatTileLoaded();
        await settleLegendList();
        const prior = useThreadReadStore.getState().byChatId;
        mounted.rerender(tree(false, false));
        act(() => publish(12));
        mounted.rerender(tree(true, true));
        expect(useThreadReadStore.getState().byChatId).toBe(prior);
        mounted.rerender(tree(true, false));
        expect(useThreadReadStore.getState().byChatId).toEqual({
          [first.id]: { lastSeenAt: 12 },
        });
      },
    );

    it("preserves per-instance history holds, monotone timestamps, handle swaps and clean unmount across duplicate occurrences", async () => {
      const twin = { ...first, instanceId: "inst-chat-1-twin" };
      const splitCanvas = {
        root: canvasGroup("split", "horizontal", [
          canvasPane("pane-1", [first.instanceId]),
          canvasPane("pane-2", [twin.instanceId]),
        ]),
        activePaneId: "pane-1",
        tilesByInstanceId: {
          [first.instanceId]: first,
          [twin.instanceId]: twin,
        },
        sizesByGroupId: {},
      };
      useEpicCanvasStore.setState((s) => ({
        canvasByTabId: {
          ...s.canvasByTabId,
          [first.id]: splitCanvas,
        },
      }));
      const makeLiveHandle = (stamp: number) => {
        const handle = createPublishedChatSessionHandle({
          epicId: EPIC_ID,
          chatId: first.id,
          ownerUserId: "owner-1",
          title: first.name,
          createdAt: 0,
          updatedAt: stamp,
          conversion: convertReplicaChat(
            [{ ...hostUserMessage(), timestamp: stamp }],
            [],
          ),
        });
        handle.store.setState({
          access: { role: "owner", ownerUserId: "owner-1", canAct: true },
          worktreeBinding: null,
          missingWorktreePaths: [],
        });
        return handle;
      };
      const handleA = makeLiveHandle(1);
      const handleB = makeLiveHandle(2);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => client.clear());
      const splitTree = (
        primaryHandle: ChatSessionStoreHandle,
        mountTwin: boolean,
      ) =>
        chatTileProviders(
          client,
          <>
            <ChatTileSessionView
              handle={primaryHandle}
              node={first}
              viewTabId={first.id}
              tileId="pane-1"
              isActive
              currentEpicId={EPIC_ID}
              ownerHostId={undefined}
              restingSandbox={RESTING_COPY_SANDBOX}
              sandboxLine={null}
              readOnlyNotice={null}
              isLiveSession
              preContent={null}
            />
            {mountTwin ? (
              <ChatTileSessionView
                handle={primaryHandle}
                node={twin}
                viewTabId={first.id}
                tileId="pane-2"
                isActive={false}
                currentEpicId={EPIC_ID}
                ownerHostId={undefined}
                restingSandbox={RESTING_COPY_SANDBOX}
                sandboxLine={null}
                readOnlyNotice={null}
                isLiveSession
                preContent={null}
              />
            ) : null}
          </>,
          HOST_ID,
        );
      const releaseHold = holdChatNotificationPresence(first.instanceId);
      let holdActive = true;
      onTestFinished(() => {
        if (holdActive) releaseHold();
      });
      const mounted = render(splitTree(handleA, true));
      await settleLegendList();
      act(() => publish(15));
      // Active pane-1 holds inst-chat-1, which is reading history.
      expect(useThreadReadStore.getState().byChatId).toEqual({});
      // Selecting pane-2 switches active instance to twin (same chatId, no hold).
      act(() => {
        useEpicCanvasStore.setState((s) => ({
          canvasByTabId: {
            ...s.canvasByTabId,
            [first.id]: {
              ...splitCanvas,
              activePaneId: "pane-2",
            },
          },
        }));
      });
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 15 },
      });
      holdActive = false;
      act(() => releaseHold());
      // Unmount twin and swap the remaining tile's session handle.
      mounted.rerender(splitTree(handleB, false));
      act(() => publish(25));
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      // Older timestamps never write backwards.
      const seenWrites = vi.fn();
      onTestFinished(useThreadReadStore.subscribe(seenWrites));
      act(() => publish(12));
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      expect(seenWrites).not.toHaveBeenCalled();
      // Unmount the last occurrence: no write on unmount and no stale listener.
      mounted.unmount();
      act(() => {
        publish(99);
        window.dispatchEvent(new Event("focus"));
      });
      expect(useThreadReadStore.getState().byChatId).toEqual({
        [first.id]: { lastSeenAt: 25 },
      });
      expect(seenWrites).not.toHaveBeenCalled();
    });

    it.each([
      [0, 50, null],
      [7, 10, 7],
      [17, 10, 10],
    ] as const)(
      "caps a copy at the held tail (%s) and projection (%s)",
      async (tail, updatedAt, seenAt) => {
        const handle = createPublishedChatSessionHandle({
          epicId: EPIC_ID,
          chatId: first.id,
          ownerUserId: "owner-1",
          title: first.name,
          createdAt: 0,
          updatedAt: 1,
          conversion: convertReplicaChat(
            tail ? [{ ...hostUserMessage(), timestamp: tail }] : [],
            [],
          ),
        });
        renderRestingCopy(handle, READ_ON_ITS_HOST);
        await settleLegendList();
        act(() => publish(updatedAt));
        expect(useThreadReadStore.getState().byChatId).toEqual(
          seenAt === null ? {} : { [first.id]: { lastSeenAt: seenAt } },
        );
      },
    );
  });

  it("does not render a thread header for a non-thread live chat tile", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });

  it("renders a direct thread header through a live chat tile", async () => {
    const threadId = CHAT_ARTIFACT.id;
    renderChatTile();
    await waitFor(() => expect(chatHarness.streamCreations()).toBe(1));
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (epic === null) throw new Error("expected the task session");
    const thread = chatProjection(threadId, {
      hostId: HOST_ID,
      userId: "owner-1",
      chatKind: "thread",
      threadOf: "bot-of-thread",
    });
    act(() => {
      epic.store.setState({
        chats: { allIds: [threadId], byId: { [threadId]: thread } },
      });
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        chatId: threadId,
        chatParentId: "bot-of-thread",
        chatRole: { kind: "thread" },
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    await screen.findByTestId("courier-thread-header");

    expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
    expect(
      screen.queryByRole("navigation", { name: "Thread path" }),
    ).toBeNull();
  });

  afterEach(() => {
    assistant.task = false;
    cleanup();
    useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
    resetReadingPositionServiceForTests();
    resetPendingHydrationRestoreForTesting();
    __resetChatOpenExpectationsForTests();
    reportChatTileComposing(CHAT_ARTIFACT.instanceId, false);
    dockChat.forced = false;
    // A task's top-level chat is a bot, drawn as a conversation unless this
    // device shows it in Detailed view. The cases about the full transcript
    // switch that on, and the device keeps it, so each case ends with it off.
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    poolDirectoryListeners.clear();
    teamDirectoryPeople.clear();
    senderIdentityTestState.withholdResolvedIdentity = false;
    viewport.mobile = false;
    restoreLegendListTestClock();
    vi.restoreAllMocks();
    resetFocusedComposerControlsForTests();
    useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
    harness.teardown();
    chatHarness.teardown();
    resetNegotiatedManifests();
    useSelectionAuthorityStore.getState().reset();
    useSurfaceHostSelectionStore.getState().resetForTests();
    useNewConversationModalOpenStore.getState().close();
    useNewConversationModalStore.getState().resetForTests();
    useEpicCanvasStore.getState().discardTabState(NEXT_CONVERSATION_TAB_ID);
    useDesktopDialogStore.getState().setReportIssueAvailable(false);
    directoryListTestState.entries = null;
    taskSandboxTestState.task = null;
    taskSandboxTestState.sandboxes = null;
    taskSandboxTestState.personalEnvironmentId = null;
    teamListTestState.teamIds = null;
    teamListTestState.fetchStatus = "idle";
    hostBindingsTestState.byHostId = null;
    cloudChatListTestState.creatorUserId = null;
    cloudChatListTestState.ownerUserId = null;
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerDraftStore.setState({
      drafts: {},
    });
    useComposerRunSettingsStore.getState().resetForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });

  it("does not open chat.subscribe until the chat record is in the projection", async () => {
    // Re-install the epic session with NO chat seeded so the tile's gate
    // stays closed. This is the local-first subscribe-first race regression:
    // the renderer must not open the epic via `chat.subscribe` before the
    // create has landed. `cloudChatListTestState` is empty here, which is
    // what a create in flight looks like - the owning host publishes long
    // after `epic.createChat` returns, so no cloud row can vouch for it
    // yet.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open before the chat projects");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    // Flush the epic snapshot (fired via setTimeout(0)) + effects.
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("opens a restored chat of this computer as soon as the first record list arrives", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    renderChatTile();
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(0);

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.getState()
        .applyChatRecords([chatStarterRecord(null)], null);
    });
    await advanceLegendListTime(0);

    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("holds a pending tile without a session or fork surfaces, then becomes live in the same tab", async () => {
    pendingTabShellMounts = 0;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store
      .getState()
      .applyChatRecords(
        [{ ...chatStarterRecord(null), pendingMove: true }],
        null,
      );
    expect(
      epicSession.store.getState().chats.byId[CHAT_ARTIFACT.id]?.pendingMove,
    ).toBe(true);
    render(chatTileProviders(queryClient, <PendingMoveTabShell />, HOST_ID));
    await advanceLegendListTime(0);

    const shell = screen.getByTestId("pending-move-tab-shell");
    const mountId = shell.getAttribute("data-mount-id");
    expect(screen.getByTestId("chat-tile-pending-move-chat-1")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(0);
    expect(
      screen.queryByRole("button", { name: /fork|clone|continue/i }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // The lane's result naming this chat and its owner unchecked ends the
    // wait: Report instead of the spinner, still no session or normal actions.
    useDesktopDialogStore.getState().setReportIssueAvailable(true);
    const spinnerId = "chat-tile-pending-move-chat-1-spinner";
    const setUnchecked = (ownerUserId: string | null) => {
      act(() => {
        epicSession.store.setState({
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: {
              runId: 1,
              quiet: false,
              outcome: "updating",
              reason: null,
              kindlessAreUpdating: true,
              chatCreateReadiness: "ready",
              uncheckedChatIds:
                ownerUserId === null
                  ? []
                  : [
                      {
                        chatId: CHAT_ARTIFACT.id,
                        ownerUserId,
                        reason: "no-evidence",
                      },
                    ],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
            },
            lastFinished: null,
          },
        });
      });
    };
    expect(screen.getByTestId(spinnerId)).toBeTruthy();

    setUnchecked("another-owner");
    await advanceLegendListTime(0);
    expect(screen.getByTestId(spinnerId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    setUnchecked("owner-1");
    await advanceLegendListTime(0);
    expect(screen.queryByTestId(spinnerId)).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /fork|clone|continue/i }),
    ).toBeNull();
    expect(chatHarness.streamCreations()).toBe(0);

    setUnchecked(null);
    await advanceLegendListTime(0);
    expect(screen.getByTestId(spinnerId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      epicSession.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: {
            ...chatStarterRecord(null),
            revision: 2,
            pendingMove: false,
          },
        },
      ]);
    });
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    expect(screen.getByTestId("pending-move-tab-shell")).toBe(shell);
    expect(
      screen
        .getByTestId("pending-move-tab-shell")
        .getAttribute("data-mount-id"),
    ).toBe(mountId);
    expect(pendingTabShellMounts).toBe(1);
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("holds a pending tile without a session too where only the chats ahead of the list say so", async () => {
    harness.holdRecordList();
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    const rows = [chatRowAhead(chatStarterRecord(null), { pendingMove: true })];
    const ahead = chatsAheadOf(rows, true, "owner-1", HOST_ID);
    if (ahead === null) throw new Error("the row is the viewer's own");
    epicSession.store.getState().showChatsAhead(ahead, {
      word: () => "open",
      subscribe: () => () => undefined,
    });
    render(
      chatTileProviders(new QueryClient(), <PendingMoveTabShell />, HOST_ID),
    );
    await advanceLegendListTime(0);

    expect(screen.getByTestId("chat-tile-pending-move-chat-1")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(0);

    act(() => {
      epicSession.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: { ...chatStarterRecord(null), revision: 2 },
        },
      ]);
    });
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("mounts the live tile, with its subscription, when the same chat is pending its move only on another host", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          originHostId: "host-elsewhere",
          pendingMove: true,
        },
      ],
      null,
    );
    expect(
      epicSession.store.getState().chats.byId[CHAT_ARTIFACT.id],
    ).toMatchObject({ hostId: "host-elsewhere", pendingMove: true });

    render(chatTileProviders(queryClient, <PendingMoveTabShell />, HOST_ID));
    await advanceLegendListTime(0);
    await waitForChatTileLoaded();

    expect(screen.queryByTestId("chat-tile-pending-move-chat-1")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(1);
  });

  it("seeds settings-less composers from the initial permission mode before remembered settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual({
      ...QUEUED_SETTINGS,
      permissionMode: "full_access",
    });
  });

  it("keeps the remembered composer settings when the row has no initial mode", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store
      .getState()
      .applyChatRecords([chatStarterRecord(null)], null);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], null);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      QUEUED_SETTINGS,
    );
  });

  it("uses persisted chat settings ahead of an initial permission mode", async () => {
    const epicSession = newEmptyEpicSessionForUser(
      EPIC_ID,
      HOST_ID,
      "owner-1",
    ).handle;
    epicSession.store.getState().applyChatRecords(
      [
        {
          ...chatStarterRecord(null),
          initialPermissionMode: "full_access",
        },
      ],
      null,
    );
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();
    await waitForChatTileLoaded();

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(handle.store.getState().currentComposerSettings).toEqual(
      SESSION_SETTINGS,
    );
  });

  it("opens chat.subscribe for a record-less chat that is still cloud-known (ticket 49)", async () => {
    // The post-migration steady state of a HEALTHY chat: publication proven,
    // so `ChatDocEntrySweep` deleted the doc entry and creation
    // never re-projects one. The record gate used to refuse this
    // shape forever, which is why every swept chat opened as the locked
    // published copy on its own connected host.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    await waitForChatTileLoaded();
    expect(screen.getByText("Host chat content")).not.toBeNull();
  });

  it("signals the hosted tile's instance ID, not the view tab ID, after acquiring its chat handle", async () => {
    const handoffSpy = vi.spyOn(
      chatPrewarmHandoff,
      "notifyChatTileSessionAcquired",
    );

    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "actual-tile-instance",
    });

    await waitFor(() => {
      expect(handoffSpy).toHaveBeenCalledWith(
        EPIC_ID,
        HOST_ID,
        CHAT_ARTIFACT.id,
        "actual-tile-instance",
      );
    });
    expect(handoffSpy).not.toHaveBeenCalledWith(
      EPIC_ID,
      HOST_ID,
      CHAT_ARTIFACT.id,
      "tab-test",
    );
  });

  it("opens chat.subscribe for a record-less chat whose only row is a collaborator's on the tab's host", async () => {
    // The tab's host minted this chat id, so a collaborator's row owned by
    // that host is this chat: a collaborator's chat a landing opened live on
    // the host serving the task.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = HOST_ID;

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
  });

  it("stays gated for a record-less chat when the only row is a collaborator's on another host", async () => {
    // `chatId` is host-minted, so the same id on ANOTHER host is a different
    // chat: opening it here would show a collaborator's transcript under
    // this tab.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.collaboratorRowHostId = "host-elsewhere";
    const chatStreamSpy = vi.fn(() => {
      throw new Error("chat.subscribe must not open for another host's row");
    });
    __setChatStreamClientFactoryForTests(chatStreamSpy);

    renderChatTile();
    await advanceLegendListTime(0);

    expect(chatStreamSpy).not.toHaveBeenCalled();
    // The pre-session presentation is the chat's pre-content body, which says
    // which host it is waiting on and stops waiting (invariant 6). The gating
    // claim above is unchanged: no handle, so nothing to retry.
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
  });

  it("opens chat.subscribe for a record-less chat whose create landed on the tab's host", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.install("owner", []);
    clearLandedInitialChats();
    markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    clearLandedInitialChats();
  });

  it.each([
    ["another host", "host-elsewhere", EPIC_ID],
    ["another epic", HOST_ID, "epic-elsewhere"],
  ])(
    "stays gated for a record-less chat whose create landed under %s",
    async (_scope, markedHostId, markedEpicId) => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      clearLandedInitialChats();
      // The same chat id under another host or epic is a different chat.
      markInitialChatLanded(markedHostId, markedEpicId, CHAT_ARTIFACT.id);
      const chatStreamSpy = vi.fn(() => {
        throw new Error("chat.subscribe must not open without a landed create");
      });
      __setChatStreamClientFactoryForTests(chatStreamSpy);

      renderChatTile();
      await advanceLegendListTime(0);

      expect(chatStreamSpy).not.toHaveBeenCalled();
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("false");
      clearLandedInitialChats();
    },
  );

  it("retires the landed marker once the chat's own record is in the projection", async () => {
    clearLandedInitialChats();
    markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);
    const marker = renderHook(() =>
      useInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id),
    );
    expect(marker.result.current).toBe(true);

    renderChatTile();

    await waitFor(() => {
      expect(marker.result.current).toBe(false);
    });
  });

  it("retires a landed marker that arrives after the chat's own record", async () => {
    clearLandedInitialChats();
    renderChatTile();
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    const marker = renderHook(() =>
      useInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id),
    );

    act(() => {
      markInitialChatLanded(HOST_ID, EPIC_ID, CHAT_ARTIFACT.id);
    });

    expect(marker.result.current).toBe(false);
  });

  it("keeps the wait's start when the session handle arrives mid-wait (G2)", async () => {
    // The body renders in two subtrees - before the handle, and inside the
    // session view - so the wait is recorded above both, in `ChatTile`. A body
    // that kept its own would start over here, and a handle that took 40 s
    // would push the buttons out to 100 s.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const rendered = renderSwitchableChatTile();
    await advanceLegendListTime(0);

    const before = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(before.getAttribute("data-has-handle")).toBe("false");
    const began = before.getAttribute("data-wait-began-at");
    expect(began).not.toBeNull();

    await advanceLegendListTime(5_000);
    // The record-less chat becomes cloud-known, which opens the session gate.
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    rendered.setChatVisible(true);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });

    const after = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(after.getAttribute("data-has-handle")).toBe("true");
    expect(after.getAttribute("data-wait-began-at")).toBe(began);
  });

  it("retains the wait on remount of a canvas occurrence and gives another occurrence a fresh wait", async () => {
    const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => {
      elapsed.mockRestore();
    });
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const tabId = "deadline-occurrence-tab";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(tabId);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null)
      throw new Error("missing pane");
    const placement = canvas.placeTileInPaneFromSource(
      tabId,
      paneId,
      CHAT_ARTIFACT,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (placement.kind !== "created") throw new Error("missing tile");
    const node = { ...CHAT_ARTIFACT, instanceId: placement.instanceId };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = (visible: boolean, tile: typeof node) =>
      chatTileProviders(
        queryClient,
        visible ? (
          <ChatTile node={tile} viewTabId={tabId} tileId={paneId} isActive />
        ) : null,
        HOST_ID,
      );
    const rendered = render(tree(true, node));
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const began = Number(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    );
    await advanceLegendListTime(50_000);
    elapsed.mockReturnValue(50_000);
    rendered.rerender(tree(false, node));
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    vi.setSystemTime(Date.now() - 120_000);
    rendered.rerender(tree(true, node));
    await advanceLegendListTime(0);
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began);
    await advanceLegendListTime(9_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    rendered.rerender(tree(false, node));
    const otherTab = "deadline-other-occurrence-tab";
    canvas.openEpicTabWithId(otherTab, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(otherTab);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(otherTab);
    });
    const otherPane =
      useEpicCanvasStore.getState().canvasByTabId[otherTab]?.activePaneId;
    if (otherPane === undefined || otherPane === null)
      throw new Error("missing other pane");
    const otherPlacement = canvas.placeTileInPaneFromSource(
      otherTab,
      otherPane,
      CHAT_ARTIFACT,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (otherPlacement.kind !== "created")
      throw new Error("missing other tile");
    rendered.rerender(
      chatTileProviders(
        queryClient,
        <ChatTile
          node={{ ...CHAT_ARTIFACT, instanceId: otherPlacement.instanceId }}
          viewTabId={otherTab}
          tileId={otherPane}
          isActive
        />,
        HOST_ID,
      ),
    );
    await advanceLegendListTime(0);
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began + 60_000 - 120_000);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("refetches legacy chat evidence before acquiring a missing handle", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    let resolveRefetch: (() => void) | null = null;
    cloudChatListTestState.refetch.mockImplementation(
      (_options: unknown) =>
        new Promise((resolve) => {
          resolveRefetch = () => {
            cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
            cloudChatListTestState.revision += 1;
            for (const listener of cloudChatListTestState.listeners) listener();
            resolve({
              data: {
                chats: [
                  {
                    identity: {
                      taskId: EPIC_ID,
                      chatId: CHAT_ARTIFACT.id,
                      ownerUserId: "owner-1",
                    },
                    ownerHostId: HOST_ID,
                    createdAt: 1,
                    visibility: "task",
                    title: null,
                    isTitleEditedByUser: false,
                    parentChatId: null,
                    isArchived: false,
                    runSettingsSummary: null,
                    metadataUpdatedAt: 1,
                    headSha256: null,
                    publishedAt: null,
                    throughRecordSeq: null,
                    isOwnedByViewer: true,
                  },
                ],
              },
              isError: false,
            });
          };
        }),
    );
    renderChatTile();
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(0);
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
    await advanceLegendListTime(60_000);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(cloudChatListTestState.refetch).toHaveBeenCalledTimes(1);
    });
    expect(cloudChatListTestState.refetch).toHaveBeenCalledWith({
      cancelRefetch: false,
    });
    expect(chatHarness.streamCreations()).toBe(0);
    expect(resolveRefetch).not.toBeNull();
    act(() => {
      resolveRefetch?.();
    });
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("true");
    });
  });

  it("reacquires a missing handle on Try again with unchanged admission", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    let attempts = 0;
    __setChatStreamClientFactoryForTests(() => {
      attempts += 1;
      if (attempts === 1) throw new PoolChatHandshakeChanged();
      const client: ChatStreamClientHandle = {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
      return client;
    });

    renderChatTile();
    await advanceLegendListTime(0);
    expect(attempts).toBe(1);
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("false");
    act(() => {
      expect(() =>
        stageChatWorktreeDraft("/Users/test/worktree"),
      ).not.toThrow();
    });
    await advanceLegendListTime(60_000);
    expect(attempts).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(attempts).toBe(2);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-has-handle"),
      ).toBe("true");
    });
  });

  it("restores a chat with ownerUserId onto its owner stream without opening a pool chat handle", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    poolChatRoutingTestState.authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });

    const restoredRef = parseTileRef({
      ...CHAT_ARTIFACT,
      ownerUserId: "owner-1",
    });
    if (restoredRef?.type !== "chat") {
      throw new Error("expected the serialized chat ref to restore");
    }
    renderChatTileWithNode({ ...restoredRef, type: "chat" });
    await advanceLegendListTime(0);

    const ownerHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    expect(ownerHandle).not.toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(poolDirectoryListeners.size).toBe(0);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        POOL_HOST_ID,
      ),
    ).toBeNull();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Host chat content")).not.toBeNull();
    });
    expect(ownerHandle?.store.getState().connectionStatus).toBe("open");
  });

  it.each([19_000, 50_000, 59_000])(
    "keeps the first-load deadline when the owner hands off to the pool at %i ms",
    async (handoffAt) => {
      const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
      onTestFinished(() => {
        elapsed.mockRestore();
      });
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      const authority = startChatTileLossAuthority(HOST_ID);

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      const startedAt = screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at");
      expect(startedAt).not.toBeNull();

      await advanceLegendListTime(handoffAt);
      elapsed.mockReturnValue(handoffAt);
      if (handoffAt === 50_000) vi.setSystemTime(Date.now() - 120_000);
      if (handoffAt === 19_000) vi.setSystemTime(Date.now() + 120_000);
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      act(() => {
        const snapshot = authority.goCold(HOST_ID);
        expect(snapshot.servingPeer).toEqual({ kind: "pool" });
      });
      await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      const poolHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID);
      expect(poolHandle).toBeDefined();
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-wait-began-at"),
      ).toBe(startedAt);

      await advanceLegendListTime(60_000 - handoffAt - 1);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(1);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(poolHandle?.store.getState().connectionStatus).toBe("open");
      const servingRedial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
      const routeBeforeServingRetry = authority.snapshot();
      const streamsBeforeRetry = chatHarness.streamCreations();
      elapsed.mockReturnValue(60_000);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(servingRedial).toHaveBeenCalledWith(POOL_HOST_ID);
      expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry + 1);
      expect(authority.snapshot().servingPeer).toEqual(
        routeBeforeServingRetry.servingPeer,
      );
      expect(authority.snapshot().targetHostId).toBe(
        routeBeforeServingRetry.targetHostId,
      );
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(59_999);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      await advanceLegendListTime(1);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    },
  );

  it("starts a fresh budget when the user retries a refused owner at 55 seconds", async () => {
    advanceElapsedTimeWithListClock();
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    startChatTileLossAuthority(HOST_ID);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const callbacks = chatHarness.callbacks();
    act(() => callbacks.onConnectionStatus("open", null, null, null));
    await advanceLegendListTime(55_000);
    act(() => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        callbacks.onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "CHAT_OPEN_FAILED",
            reason: "host refused to open this chat",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
          null,
        );
      }
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const streamsBeforeRetry = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry + 1);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(5_000);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(54_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("does not count owner refusals against the pool reader after handoff", async () => {
    advanceElapsedTimeWithListClock();
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = startChatTileLossAuthority(HOST_ID);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await advanceLegendListTime(19_000);
    const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    act(() => {
      authority.goCold(HOST_ID);
    });
    await completePoolTask(poolTask);
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(pool?.store.getState().preSnapshotRetries?.count).toBe(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(41_000);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("retries the eligible original computer without rebuilding the pool reader, even after a clock correction", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(60_000);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const originalRetry = screen.getByRole("button", {
      name: "Retry",
    });
    const streamsBeforeRetry = chatHarness.streamCreations();
    const retryWallTime = Date.now();
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(1);
    expect(redial).toHaveBeenCalledWith(HOST_ID);
    expect(redial).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(reopen).toHaveBeenCalledWith(HOST_ID);
    expect(reopen).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();

    vi.setSystemTime(retryWallTime - 120_000);
    await advanceLegendListTime(60_001);
    expect(originalRetry).toHaveProperty("disabled", false);
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(2);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(chatHarness.streamCreations()).toBe(streamsBeforeRetry);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
  });

  it("allows retrying an eligible original computer even when the pool reader has no handle", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    let poolAttempts = 0;
    __setChatStreamClientFactoryForTests(() => {
      poolAttempts += 1;
      throw new PoolChatHandshakeChanged();
    });
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    expect(poolAttempts).toBe(1);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
    await advanceLegendListTime(60_000);
    expect(
      screen.getByRole("button", { name: "Retry original computer" }),
    ).toBeTruthy();
    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const originalRetry = screen.getByRole("button", {
      name: "Retry original computer",
    });
    fireEvent.click(originalRetry);
    expect(originalRetry).toHaveProperty("disabled", true);
    fireEvent.click(originalRetry);
    expect(redial).toHaveBeenCalledTimes(1);
    expect(redial).toHaveBeenCalledWith(HOST_ID);
    expect(redial).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(reopen).toHaveBeenCalledWith(HOST_ID);
    expect(reopen).not.toHaveBeenCalledWith(POOL_HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const poolAttemptsBeforeServingRetry = poolAttempts;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(poolAttempts).toBe(poolAttemptsBeforeServingRetry + 1);
    });
    expect(redial).toHaveBeenLastCalledWith(POOL_HOST_ID);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);
  });

  it("withdraws original-computer retry when its directory membership is revoked", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const authority = mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(60_000);
    expect(
      screen.queryByRole("button", { name: "Retry original computer" }),
    ).not.toBeNull();

    act(() => {
      authority.publishFleet(
        [fleetHost("app-serving-computer", "remote")],
        null,
      );
      poolChatRoutingTestState.directoryEntryHostId = null;
      publishPoolDirectoryChange();
    });
    expect(
      screen.queryByRole("button", { name: "Retry original computer" }),
    ).toBeNull();
  });

  it.each(["dialable", "removed"] as const)(
    "rechecks cold owner eligibility after directory refresh (%s)",
    async (refreshResult) => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
      const offlineHostEntry = {
        ...remoteEntry(HOST_ID, null),
        transportDialability: "not-dialable" as const,
        relayFuseGrace: false,
        remoteStatus: {
          ...remoteEntry(HOST_ID, null).remoteStatus,
          connectivity: "offline" as const,
        },
      };
      directoryListTestState.entries = [offlineHostEntry];
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      const authority = mountColdNamedChatOwner(HOST_ID, true);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(60_000);

      const refreshWork = Promise.withResolvers<void>();
      const refresh = vi
        .spyOn(MOCK_HOST_DIRECTORY, "refresh")
        .mockReturnValue(refreshWork.promise);
      const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
      const reopened = vi.spyOn(
        hostConnectionRegistry,
        "reopenHostConnectionNow",
      );
      const retry = screen.getByRole("button", {
        name: "Retry original computer",
      });
      fireEvent.click(retry);
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(redial).toHaveBeenCalledTimes(1);
      expect(redial).toHaveBeenCalledWith(HOST_ID);
      expect(reopened).toHaveBeenCalledTimes(1);
      expect(reopened).toHaveBeenCalledWith(HOST_ID);
      expect(
        workspaceRpcTestState.calls.filter(
          (call) => call.method === "host.status",
        ),
      ).toHaveLength(0);
      act(() => {
        if (refreshResult === "dialable") {
          const refreshedDialableHostEntry = {
            ...remoteEntry(HOST_ID, null),
            relayFuseGrace: true,
          };
          directoryListTestState.entries = [refreshedDialableHostEntry];
        } else {
          directoryListTestState.entries = [];
          poolChatRoutingTestState.directoryEntryHostId = null;
          authority.publishFleet(
            [fleetHost("app-serving-computer", "remote")],
            null,
          );
        }
        publishPoolDirectoryChange();
        refreshWork.resolve();
      });

      if (refreshResult === "dialable") {
        await waitFor(() => {
          expect(
            workspaceRpcTestState.calls.filter(
              (call) => call.method === "host.status",
            ),
          ).toEqual([{ hostId: HOST_ID, method: "host.status", params: {} }]);
        });
        expect(
          authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
            ?.status,
        ).toBe("dead");
        expect(redial).toHaveBeenCalledTimes(1);
      } else {
        await advanceLegendListTime(60_001);
        expect(
          workspaceRpcTestState.calls.filter(
            (call) => call.method === "host.status",
          ),
        ).toHaveLength(0);
        expect(redial).toHaveBeenCalledTimes(1);
      }
    },
  );

  it("restores an owner retry guard on the same canvas occurrence and clears it after proof", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    setLegendListScrollContainerScrollHeightOverride(700);
    const authority = mountReadyNamedChatOwnerWithPool();
    const tabId = "owner-retry-remount-tab";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(tabId);
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === undefined || paneId === null)
      throw new Error("missing canvas pane");
    const ownerChatRef = { ...CHAT_ARTIFACT, ownerUserId: "owner-1" };
    const placement = canvas.placeTileInPaneFromSource(
      tabId,
      paneId,
      ownerChatRef,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        authority: undefined,
      },
    ).placement;
    if (placement.kind !== "created")
      throw new Error("missing tile occurrence");
    const node = {
      ...ownerChatRef,
      instanceId: placement.instanceId,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const tree = (visible: boolean) =>
      chatTileProviders(
        queryClient,
        visible ? (
          <ChatTile node={node} viewTabId={tabId} tileId={paneId} isActive />
        ) : null,
        HOST_ID,
      );
    const rendered = render(tree(true));
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const ownerHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "remount-owner-initial",
          messageText: "Host chat content",
          canAct: true,
        }),
      );
    });
    await waitForChatTileLoaded();

    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send")
      throw new Error("expected one unconfirmed message");

    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const firstPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(firstPoolHandle).toBeDefined();
    if (firstPoolHandle === undefined) throw new Error("expected pool handle");
    const firstPoolCallbacks = chatHarness.callbacks();
    act(() => {
      firstPoolCallbacks.onConnectionStatus("open", null, null, null);
      firstPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-before-retry-remount",
          messageText: "Pool copy before remount retry",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy before remount retry")).toBeTruthy();
    });
    await advanceLegendListTime(60_000);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(1);

    const streamsBeforeRemount = chatHarness.streamCreations();
    await advanceLegendListTime(10_000);
    vi.setSystemTime(Date.now() - 120_000);
    rendered.rerender(tree(false));
    expect(registry.listHandles()).not.toContain(firstPoolHandle);
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeRemount + 1);
    });
    const remountedPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(remountedPoolHandle).toBeDefined();
    if (remountedPoolHandle === undefined)
      throw new Error("expected remounted pool handle");
    expect(remountedPoolHandle).not.toBe(firstPoolHandle);
    const remountedPoolCallbacks =
      chatHarness.callbacksAt(streamsBeforeRemount);
    act(() => {
      remountedPoolCallbacks.onConnectionStatus("open", null, null, null);
      remountedPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-after-remount-retry",
          messageText: "Pool copy after remount retry",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy after remount retry")).toBeTruthy();
    });
    expectMountedChatTileHandle(node.instanceId, remountedPoolHandle);
    expect(screen.queryByText("Pool copy before remount retry")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(1);

    await advanceLegendListTime(50_001);
    const retryAfterCorrection = screen.getByRole("button", {
      name: "Retry",
    });
    expect(retryAfterCorrection).toHaveProperty("disabled", false);
    fireEvent.click(retryAfterCorrection);
    expect(retryAfterCorrection).toHaveProperty("disabled", true);

    act(() => {
      authority.connectComputer(HOST_ID);
      ownerCallbacks.onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(60_001);
    expect(retryAfterCorrection).toHaveProperty("disabled", false);
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    rendered.rerender(tree(false));
    expect(registry.listHandles()).not.toContain(remountedPoolHandle);
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);
    const afterExpiry = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    if (afterExpiry === undefined)
      throw new Error("expected the pool reader until proof");
    expectMountedChatTileHandle(node.instanceId, afterExpiry);
    const copy = chatHarness.callbacks();
    act(() => {
      copy.onConnectionStatus("open", null, null, null);
      copy.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "copy-after-cooldown",
          messageText: "Copy after retry cooldown",
        }),
      );
    });
    await settleLegendList();
    expect(screen.getByText("Copy after retry cooldown")).toBeTruthy();
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(1);
    act(() => {
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "remount-owner-return-proof",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expectMountedChatTileHandle(node.instanceId, ownerHandle);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      chatHarness.sent.filter((frame) => frame.kind === "send"),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      registry
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(false);

    const streamsBeforeSecondLoss = chatHarness.streamCreations();
    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeSecondLoss + 1);
    });
    const secondPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(secondPoolHandle).toBeDefined();
    expect(secondPoolHandle).not.toBe(remountedPoolHandle);
    if (secondPoolHandle === undefined)
      throw new Error("expected new pool handle");
    const secondPoolCallbacks = chatHarness.callbacks();
    act(() => {
      secondPoolCallbacks.onConnectionStatus("open", null, null, null);
      secondPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "pool-after-second-remount-loss",
          messageText: "Pool copy after second remount loss",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(
        screen.getByText("Pool copy after second remount loss"),
      ).toBeTruthy();
    });
    const secondRetry = screen.getByRole("button", {
      name: "Retry",
    });
    expect(secondRetry).toHaveProperty("disabled", false);
    fireEvent.click(secondRetry);
    expect(
      workspaceRpcTestState.calls.filter(
        (call) => call.method === "host.status",
      ),
    ).toHaveLength(3);
  });

  it("holds the pool transcript through a proven owner return while composing", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    setLegendListScrollContainerScrollHeightOverride(700);
    const authority = mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const compositionReport = vi.fn<(composing: boolean) => void>();
    const tree = (composing: boolean) =>
      chatTileProviders(
        queryClient,
        <ChatTileCompositionContext
          value={{ composing, report: compositionReport }}
        >
          <ChatTile
            node={{ ...CHAT_ARTIFACT, ownerUserId: "owner-1" }}
            viewTabId="tab-owner-return-composition"
            tileId="pane-owner-return-composition"
            isActive
          />
        </ChatTileCompositionContext>,
        HOST_ID,
      );
    const rendered = render(tree(true));
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(25_000);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    const routeBeforeOwnerReturn = authority.snapshot();

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle.store.getState().connectionStatus).toBe("open");
    expect(screen.getByText("Windowed pool message")).toBeTruthy();

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "different-owner",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "mismatched-owner-window",
          messageText: "Mismatched owner window",
        }),
      );
    });
    expect(ownerHandle.store.getState().access?.ownerUserId).toBe(
      "different-owner",
    );
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    rendered.rerender(tree(false));
    await advanceLegendListTime(0);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    rendered.rerender(tree(true));
    await advanceLegendListTime(0);

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 3,
          messageId: "owner-return-current-window",
          messageText: "Host chat content",
        }),
      );
    });
    const ownerState = ownerHandle.store.getState();
    expect(ownerState.access?.ownerUserId).toBe("owner-1");
    expect(ownerState.snapshotLoaded).toBe(true);
    expect(ownerState.transcriptBaselineEpoch).toBe(ownerState.connectionEpoch);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);
    expect(authority.snapshot().servingPeer).toEqual(
      routeBeforeOwnerReturn.servingPeer,
    );
    expect(authority.snapshot().targetHostId).toBe(
      routeBeforeOwnerReturn.targetHostId,
    );

    rendered.rerender(tree(false));
    await waitForChatTileLoaded();
    expect(screen.queryByText("Windowed pool message")).toBeNull();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-testid="chat-turn-minimap-tick"][data-message-id="owner-return-current-window"]',
        ),
      ).not.toBeNull();
    });
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);
    expect(authority.snapshot().servingPeer).toEqual(
      routeBeforeOwnerReturn.servingPeer,
    );
    expect(authority.snapshot().targetHostId).toBe(
      routeBeforeOwnerReturn.targetHostId,
    );
  });

  it("retries a stale cached owner and clears the pending guard after its return", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    setLegendListScrollContainerScrollHeightOverride(700);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = mountReadyNamedChatOwnerWithPool();

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const ownerHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const initialOwnerCallbacks = chatHarness.callbacks();
    act(() => {
      initialOwnerCallbacks.onConnectionStatus("open", null, null, null);
      initialOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "owner-cached-window",
          messageText: "Cached owner window",
          canAct: true,
        }),
      );
    });
    expect(ownerHandle.store.getState().snapshotLoaded).toBe(true);
    expect(ownerHandle.store.getState().transcriptWindow.rowCount).toBe(1);
    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a user send frame");
    const sentConnectionEpoch = ownerHandle.store.getState().connectionEpoch;
    await advanceLegendListTime(60_000);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(1);

    act(() => {
      initialOwnerCallbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const poolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const poolCallbacks = chatHarness.callbacks();
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          epoch: 1,
          messageId: "pool-copy-before-owner-retry",
          messageText: "Pool copy before owner retry",
        }),
      );
    });
    expect(screen.getByText("Pool copy before owner retry")).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
      initialOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);
    await advanceLegendListTime(60_000);
    const ownerRetry = screen.getByRole("button", {
      name: "Retry",
    });
    const redial = vi.spyOn(sessionConnectivity, "redialHostForRetry");
    const reopen = vi.spyOn(hostConnectionRegistry, "reopenHostConnectionNow");
    const ownerRetryStreamIndex = chatHarness.streamCreations();
    fireEvent.click(ownerRetry);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(reopen).toHaveBeenLastCalledWith(HOST_ID);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(ownerRetryStreamIndex + 1);
    });
    const retriedOwnerCallbacks = chatHarness.callbacksAt(
      ownerRetryStreamIndex,
    );
    act(() => {
      retriedOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    const uncertainOwnerState = ownerHandle.store.getState();
    expect(
      uncertainOwnerState.pendingActions[sent.clientActionId],
    ).toMatchObject({
      action: "send",
      connectionEpoch: sentConnectionEpoch,
    });
    expect(uncertainOwnerState.pendingUserMessages).toHaveLength(1);
    expect(
      unconfirmedSendActionIdsOf(uncertainOwnerState).has(sent.clientActionId),
    ).toBe(true);
    expect(uncertainOwnerState.connectionEpoch).toBeGreaterThan(
      sentConnectionEpoch,
    );
    expect(chatHarness.sent).toHaveLength(1);
    expect(ownerHandle.store.getState().snapshotLoaded).toBe(true);
    expect(ownerHandle.store.getState().transcriptBaselineEpoch).not.toBe(
      ownerHandle.store.getState().connectionEpoch,
    );
    expect(ownerHandle.store.getState().transcriptWindow.rowCount).toBe(1);
    expect(screen.getByText("Pool copy before owner retry")).toBeTruthy();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, poolHandle);

    act(() => {
      retriedOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "owner-current-window",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toBeUndefined();
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(false);
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(chatHarness.sent).toHaveLength(1);
    expect(screen.queryByText("Pool copy before owner retry")).toBeNull();
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);

    const streamsBeforeSecondLoss = chatHarness.streamCreations();
    act(() => {
      retriedOwnerCallbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(
        registry
          .listHandles()
          .some((handle) => handle.servingHostId === POOL_HOST_ID),
      ).toBe(true);
    });
    const secondPoolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(secondPoolHandle).toBeDefined();
    expect(secondPoolHandle).not.toBe(poolHandle);
    // The computer's screen stays until the cloud's copy is there.
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, ownerHandle);
    expect(screen.getByText("Host chat content")).toBeTruthy();
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(streamsBeforeSecondLoss + 1);
    });
    const secondPoolCallbacks = chatHarness.callbacks();
    act(() => {
      secondPoolCallbacks.onConnectionStatus("open", null, null, null);
      secondPoolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          epoch: 1,
          messageId: "pool-copy-after-second-loss",
          messageText: "Pool copy after second loss",
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool copy after second loss")).toBeTruthy();
    });
    expectMountedChatTileHandle(CHAT_ARTIFACT.instanceId, secondPoolHandle);
    const secondOwnerRetry = screen.getByRole("button", {
      name: "Retry",
    });
    expect(secondOwnerRetry).toHaveProperty("disabled", false);
    const secondRetryStreamIndex = chatHarness.streamCreations();
    fireEvent.click(secondOwnerRetry);
    expect(redial).toHaveBeenLastCalledWith(HOST_ID);
    expect(reopen).toHaveBeenLastCalledWith(HOST_ID);
    expect(workspaceRpcTestState.calls).toContainEqual({
      hostId: HOST_ID,
      method: "host.status",
      params: {},
    });
    expect(chatHarness.streamCreations()).toBe(secondRetryStreamIndex);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(secondRetryStreamIndex);
    expect(registry.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)).toBe(ownerHandle);
  });

  it("keeps the published copy after an older-host refusal and retries a newer owner build", async () => {
    resetHostOlderThanDataRefusalsForTests();
    onTestFinished(resetHostOlderThanDataRefusalsForTests);
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    setLegendListScrollContainerScrollHeightOverride(700);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const authority = mountReadyNamedChatOwnerWithPool();

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    if (ownerHandle === undefined) throw new Error("expected owner handle");
    const ownerCallbacks = chatHarness.callbacks();
    act(() => {
      ownerCallbacks.onConnectionStatus("open", null, null, null);
      ownerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 1,
          messageId: "owner-before-old-host-refusal",
          messageText: "Host chat content",
          canAct: true,
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(screen.getByText("Host chat content")).toBeTruthy();
    const sentConnectionEpoch = ownerHandle.store.getState().connectionEpoch;
    act(() => {
      ownerHandle.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
      });
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a user send frame");
    await advanceLegendListTime(60_000);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);

    act(() => {
      ownerCallbacks.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const poolCallbacks = chatHarness.callbacks();
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          messageId: "published-copy-before-refusal",
          messageText: "Published copy before refusal",
        }),
      );
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
      ownerCallbacks.onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(0);
    await advanceLegendListTime(60_000);

    const firstOwnerStreamIndex = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(firstOwnerStreamIndex + 1);
    });
    const refusedOwnerCallbacks = chatHarness.callbacksAt(
      firstOwnerStreamIndex,
    );
    act(() => {
      refusedOwnerCallbacks.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: HOST_OLDER_THAN_DATA_FATAL_CODE,
            reason: "The host is older than the data",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });
    await waitFor(() => {
      expect(
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: "2.0.0",
        }),
      ).toBe(true);
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    await advanceLegendListTime(60_001);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toMatchObject({
      action: "send",
      connectionEpoch: sentConnectionEpoch,
    });
    expect(ownerHandle.store.getState().connectionEpoch).toBeGreaterThan(
      sentConnectionEpoch,
    );
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(1);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID)
        ?.store.getState().snapshotLoaded,
    ).toBe(true);

    const upgradedOwnerStreamIndex = chatHarness.streamCreations();
    const upgradedHostEntry = {
      ...remoteEntry(HOST_ID, null),
      version: "2.1.0",
      remoteStatus: {
        ...remoteEntry(HOST_ID, null).remoteStatus,
        appVersion: "2.1.0",
      },
    };
    act(() => {
      directoryListTestState.entries = [upgradedHostEntry];
      publishPoolDirectoryChange();
    });
    expect(
      hostRefusesEpicStore({
        hostId: HOST_ID,
        epicId: EPIC_ID,
        hostVersion: "2.1.0",
      }),
    ).toBe(false);
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(upgradedOwnerStreamIndex + 1);
    });
    const unavailableOwner = chatHarness.callbacksAt(upgradedOwnerStreamIndex);
    act(() => {
      unavailableOwner.onConnectionStatus(
        "closed",
        poolIndexClose("CHAT_INDEX_UNAVAILABLE"),
        null,
        null,
      );
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    const retryIndex = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(chatHarness.streamCreations()).toBe(retryIndex + 1),
    );
    const upgradedOwnerCallbacks = chatHarness.callbacksAt(retryIndex);
    act(() => {
      upgradedOwnerCallbacks.onConnectionStatus("open", null, null, null);
    });
    expect(screen.getByText("Published copy before refusal")).toBeTruthy();
    act(() => {
      upgradedOwnerCallbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          hostId: HOST_ID,
          epoch: 2,
          messageId: "owner-after-upgrade",
          messageText: "Host chat content",
          canAct: true,
          additionalMessages: [sentOpenMessage(sent)],
        }),
      );
    });
    await waitForChatTileLoaded();
    expect(screen.queryByText("Published copy before refusal")).toBeNull();
    expect(chatHarness.streamCreations()).toBe(retryIndex + 1);
    expect(
      ownerHandle.store.getState().pendingActions[sent.clientActionId],
    ).toBeUndefined();
    expect(ownerHandle.store.getState().pendingUserMessages).toHaveLength(0);
    expect(
      unconfirmedSendActionIdsOf(ownerHandle.store.getState()).has(
        sent.clientActionId,
      ),
    ).toBe(false);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it.each(["fetching", "paused"] as const)(
    "escalates the chat load deadline while the legacy list is %s",
    async (fetchStatus) => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.fetchStatus = fetchStatus;

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(0);
      await advanceLegendListTime(60_000);
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(cloudChatListTestState.fetchStatus).toBe(fetchStatus);
      cloudChatListTestState.refetch.mockResolvedValue(undefined);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => {
        expect(cloudChatListTestState.refetch).toHaveBeenCalledTimes(1);
      });
      expect(cloudChatListTestState.refetch).toHaveBeenCalledWith({
        cancelRefetch: false,
      });
      expect(
        screen
          .getByTestId("chat-tile-pre-content-chat-1")
          .getAttribute("data-arm"),
      ).toBe("taking-too-long");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    },
  );

  it("keeps the cold pool chat draft through one sandbox start and its owner's return", async () => {
    const sandboxHostId = "pool-started-computer";
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    offerPersonalSandbox(authority, sandboxHostId, "pool-started-sandbox");
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-test", EPIC_ID, "Task");
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState("tab-test");
    });
    const draftBefore =
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content;

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    const picker = screen.getByRole("button", {
      name: "Host: none selected",
    });
    fireEvent.pointerDown(picker, { button: 0 });
    expect(
      await screen.findByRole("menuitem", { name: /New Personal sandbox/i }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Clone( agent)?$/ }),
    ).toBeNull();
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);

    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() =>
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce(),
    );
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(EPIC_ID)
        ],
      ).toBe(sandboxHostId),
    );
    expect(
      poolComposerActionsTestState.auth.createSandbox.mock.calls[0]?.[0],
    ).toMatchObject({
      createdByTaskId: null,
      environmentId: null,
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle === poolHandle)?.servingHostId,
    ).toBe(POOL_HOST_ID);
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    expect(authority.snapshot()).toMatchObject({
      targetHostId: null,
      servingPeer: { kind: "pool" },
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "pending message",
      ),
    );
    expectPoolActionsAbsent();
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).toHaveBeenCalledOnce();
    expect(chatHarness.sent).toHaveLength(0);
  });

  /**
   * The viewer's own chat on a team sandbox, its server copy read while a
   * pool session serves it.
   */
  async function mountTeamChatOverSandbox(
    row: SandboxSummary,
    creatorUserId: string,
  ) {
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.creatorUserId = creatorUserId;
    cloudChatListTestState.ownerUserId = "env_team";
    taskSandboxTestState.sandboxes = [row];
    poolComposerActionsTestState.account.user = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 100,
      }),
      [teamSubscription(100)],
    );
    poolComposerActionsTestState.auth.getTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: "team-env",
    });
    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { taskTransport } = mountColdPoolTask();

    const { queryClient } = renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      ownerUserId: "env_team",
    });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      {
        chatId: CHAT_ARTIFACT.id,
        tileInstanceId: CHAT_ARTIFACT.instanceId,
      },
      HOST_ID,
    );
    expect(poolHandle?.servingHostId).toBe(POOL_HOST_ID);
    expect(
      poolComposerActionsTestState.auth.getTeamEnvironment,
    ).toHaveBeenCalledWith("team-1");
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      const frame = poolWindowedSnapshot({ ownerUserId: "env_team" });
      chatHarness.callbacks().onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          access: { role: "viewer", ownerUserId: "env_team", canAct: false },
        },
      });
    });

    return { poolHandle, queryClient };
  }

  async function mountOwnTeamChatOverSandbox(row: SandboxSummary) {
    teamListTestState.teamIds = ["env_team"];
    const mounted = await mountTeamChatOverSandbox(row, "owner-1");
    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
    });
    return mounted;
  }

  it("says nothing of typing under a team chat whose team the viewer is not in, which shows no message box", async () => {
    teamListTestState.teamIds = [];
    await mountTeamChatOverSandbox(
      sandboxSummaryFixture({
        hostId: HOST_ID,
        state: "suspended",
        displayName: "Acme sandbox",
        environmentId: "team-env",
      }),
      "teammate-1",
    );

    expect(await screen.findByText(/Acme sandbox is suspended/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(document.body.textContent).not.toContain("when you type");
  });

  it("stages a creator send locally for a sleeping team sandbox while its owner-qualified pool session serves", async () => {
    const teamHostId = HOST_ID;
    const teamSandboxId = "sleeping-team-sandbox";
    const { poolHandle } = await mountOwnTeamChatOverSandbox(
      sandboxSummaryFixture({
        id: teamSandboxId,
        hostId: teamHostId,
        state: "stopped",
        displayName: "Acme sandbox",
        environmentId: "team-env",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: teamHostId,
    });
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface)[0]?.target,
    ).toMatchObject({
      kind: "existing",
      hostId: teamHostId,
      sandboxId: teamSandboxId,
      verb: "start",
    });
    expect(chatHarness.sent).toHaveLength(0);
    expect(poolHandle?.store.getState().pendingUserMessages).toHaveLength(0);
  });

  it("routes the read-only chat's Team start pin through its task's next conversation Send", async () => {
    nextConversationCreateTestState.useRealMutation = true;
    composerProvidersTestState.providers = [
      signedOutTerminalProvider("claude-code", ["team-start-profile"]),
    ];
    const teamHostId = "team-chat-started-computer";
    const teamSandboxId = "team-chat-started-sandbox";
    const nextConversationDraft: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "send this on Acme's computer" }],
        },
      ],
    };
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    poolChatRoutingTestState.namedHostClientsEnabled = true;
    sandboxCatalogueTestState.catalogue = readinessCatalogue({
      warm: 0,
      coldCreateMeasuredMs: 60_000,
    });
    poolComposerActionsTestState.account.user = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 100,
      }),
      [teamSubscription(100)],
    );
    poolComposerActionsTestState.auth.createSandbox.mockImplementationOnce(
      () => {
        poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
          teamHostId,
          { id: "team-1", name: "Acme" },
        );
        authority.publishFleet(
          [
            ...authority.fleetComputers(),
            {
              hostId: teamHostId,
              kind: "sandbox",
              teamOwned: true,
              route: "relay" as const,
            },
          ],
          null,
        );
        publishPoolDirectoryChange();
        return Promise.resolve({
          kind: "ok",
          accepted: {
            sandboxId: teamSandboxId,
            hostId: teamHostId,
            sandbox: sandboxSummaryFixture({
              id: teamSandboxId,
              hostId: teamHostId,
              state: "creating",
              wakeBudgetMs: 60_000,
              environmentId: "team-env",
            }),
          },
        });
      },
    );
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(NEXT_CONVERSATION_TAB_ID, EPIC_ID, "Task");
    useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, nextConversationDraft);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <>
          <ChatTile
            node={{ ...CHAT_ARTIFACT, ownerUserId: "owner-1" }}
            viewTabId={NEXT_CONVERSATION_TAB_ID}
            tileId="pane-test"
            isActive
          />
          <EpicSurfaceActiveContext value>
            <NewConversationModalHost
              epicId={EPIC_ID}
              tabId={NEXT_CONVERSATION_TAB_ID}
            />
          </EpicSurfaceActiveContext>
        </>,
        CHAT_ARTIFACT.hostId,
      ),
    );
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /New Acme sandbox/i }),
    );
    await waitFor(() =>
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce(),
    );
    expect(
      poolComposerActionsTestState.auth.createSandbox.mock.calls[0]?.[0],
    ).toMatchObject({ createdByTaskId: null, environmentId: "team-env" });
    expect(poolComposerActionsTestState.teamAttachCalls).toEqual([
      { epicId: EPIC_ID, teamId: "team-1" },
    ]);
    await waitFor(() =>
      expect(poolComposerActionsTestState.openTransport).toHaveBeenCalledWith(
        teamHostId,
      ),
    );
    expect(
      poolComposerActionsTestState.openTransport.mock.calls.filter(
        ([hostId]) => hostId === teamHostId,
      ),
    ).toHaveLength(1);

    act(() => {
      authority.connectComputer(teamHostId);
    });
    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey(EPIC_ID)
        ],
      ).toBe(teamHostId),
    );
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      useEpicCanvasStore.getState().tabsById[NEXT_CONVERSATION_TAB_ID]?.epicId,
    ).toBe(EPIC_ID);

    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: EPIC_ID,
        tabId: NEXT_CONVERSATION_TAB_ID,
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    const sendButton = await screen.findByRole("button", { name: "Send" });
    await waitFor(() => {
      expect(sendButton.matches(":disabled")).toBe(false);
      expect(sendButton.getAttribute("aria-disabled")).not.toBe("true");
    });
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "send this on Acme's computer",
    );
    fireEvent.click(sendButton);
    await waitFor(() => {
      expect(nextConversationCreateTestState.calls).toHaveLength(1);
      expect(queryClient.isMutating()).toBe(0);
    });
    expect(nextConversationCreateTestState.calls[0]).toMatchObject({
      hostId: teamHostId,
      input: {
        epicId: EPIC_ID,
        hostId: teamHostId,
        parentId: null,
        initialMessage: { content: nextConversationDraft },
      },
    });
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).toHaveBeenCalledOnce();
  });

  it("restores the owner's chat and draft while the pool still serves the task", async () => {
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();
    offerPersonalSandbox(authority, "unused-sandbox", "unused-sandbox-id");
    const draftBefore =
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content;

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });
    await waitFor(() =>
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "pending message",
      ),
    );
    expectPoolActionsAbsent();
    expect(
      getEpicSessionController().readTabSnapshot(EPIC_ID, EPIC_ID)
        .sessionHostId,
    ).toBe(POOL_HOST_ID);
    expect(
      useComposerDraftStore.getState().drafts[CHAT_ARTIFACT.id]?.content,
    ).toEqual(draftBefore);
    expect(
      poolComposerActionsTestState.auth.createSandbox,
    ).not.toHaveBeenCalled();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("says whose bot it is while neither the task's chat list nor the environment list has answered", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { taskTransport } = mountColdPoolTask();
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-2" });
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot({ ownerUserId: "owner-2" }));
    });

    expect(screen.getByTestId("chat-tile").textContent).toContain(
      "This bot belongs to",
    );
  });

  it("keeps the foreign-owner line when a computer takes over from Traycer cloud, and offers Clone", async () => {
    const servingHostId = "other-serving-computer";
    const servingEntry = remoteEntry(servingHostId, null);
    poolComposerActionsTestState.directoryEntry = servingEntry;
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
      identity: {
        taskId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: "owner-2",
      },
      isOwnedByViewer: false,
      chatKind: "bot",
      headSha256: "a".repeat(64),
      publishedAt: new Date(2026, 11, 25, 16, 30).getTime(),
    });
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const { authority, taskTransport } = mountColdPoolTask();

    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    render(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        ownerUserId: "owner-2",
      }),
    );
    await completePoolTask(taskTransport);
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot({ ownerUserId: "owner-2" }));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    // Nothing but Traycer cloud serves the app yet.
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.getByTestId("chat-tile").textContent).toMatch(
      /This bot belongs to .+ — showing the last published copy\. Published Dec 25, 4:30 PM\./,
    );

    act(() => {
      authority.publishFleet(
        [fleetHost(HOST_ID, "remote"), fleetHost(servingHostId, "remote")],
        null,
      );
      authority.connectComputer(servingHostId);
      authority.finishReturnDamping();
      const collaboratorKey = epicCollaboratorsQueryKey(
        POOL_HOST_ID,
        EPIC_ID,
        "owner-1",
      );
      queryClient.setQueryData(
        collaboratorKey,
        collaboratorResponseFor("owner-2", "Ada Lovelace", ""),
      );
    });
    await advanceLegendListTime(0);
    const retainedPoolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle === poolHandle);
    expect(retainedPoolHandle?.servingHostId).toBe(POOL_HOST_ID);
    expect(retainedPoolHandle?.store.getState().connectionStatus).toBe("open");
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expectPoolActionsAbsent();
    expect(screen.getByTestId("chat-tile").textContent).toContain(
      "This bot belongs to Ada Lovelace — showing the last published copy. Published Dec 25, 4:30 PM.",
    );
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("holds an open pool view when owner discovery becomes inconclusive", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const registry = __getChatSessionRegistryForTests();
    const poolHandle = registry
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    poolChatRoutingTestState.directoryConcluded = false;
    publishPoolDirectoryChange();
    await advanceLegendListTime(0);

    expect(
      registry
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(registry.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)).toBeNull();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
    expect(screen.getByTestId("chat-tile-pre-content-chat-1")).toBeTruthy();
  });

  it.each([
    [
      "never-proven owner from another computer",
      "owner-remote",
      "never-proven-pool",
      { kind: "pool" },
    ],
    [
      "owner inside a short refusal streak from this computer",
      HOST_ID,
      "short-refusal-computer",
      { kind: "computer", hostId: HOST_ID },
    ],
  ] as const)(
    "opens on the pool at once for a %s lease",
    async (_scenario, ownerHostId, evidencePath, expectedServingPeer) => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = ownerHostId;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountConnectingChatOwner(ownerHostId, evidencePath);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual(
        expectedServingPeer,
      );
      expect(
        useSelectionAuthorityStore
          .getState()
          .leases.find((lease) => lease.hostId === ownerHostId)?.status,
      ).toBe("connecting");

      const poolTask =
        expectedServingPeer.kind === "pool"
          ? installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST)
          : null;
      renderChatTileWithOptions(
        {
          ...CHAT_ARTIFACT,
          hostId: ownerHostId,
          ownerUserId: "owner-1",
        },
        ownerHostId,
        true,
      );
      if (poolTask !== null) await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      expect(screen.getByTestId("bound-tab-host-id").textContent).toBe(
        ownerHostId,
      );

      const poolHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID);
      expect(poolHandle).toBeDefined();
      expect(poolHandle?.store.getState().connectionStatus).toBe("connecting");
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(poolHandle?.store.getState().connectionStatus).toBe("open");
      expect(
        __getChatSessionRegistryForTests()
          .listHandles()
          .some((handle) => handle.servingHostId === ownerHostId),
      ).toBe(false);
    },
  );

  it("routes a conclusive directory miss to the pool without an owner lease", async () => {
    const ownerHostId = "owner-deregistered";
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(ownerHostId, false);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTileWithOptions(
      {
        ...CHAT_ARTIFACT,
        hostId: ownerHostId,
        ownerUserId: "owner-1",
      },
      ownerHostId,
      false,
    );
    await advanceLegendListTime(0);

    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
  });

  it("keeps a held pool stream when its connecting owner opens briefly and drops before a snapshot", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const authority = mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const poolWait = screen
      .getByTestId("chat-tile-pre-content-chat-1")
      .getAttribute("data-wait-began-at");

    act(() => {
      authority.succeedDial(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    ).toBe(poolWait);

    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    const ownerHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    expect(ownerHandle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(ownerHandle?.store.getState().snapshotLoaded).toBe(false);

    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(poolHandle);
    expect(poolHandle?.store.getState().connectionStatus).toBe("open");
  });

  it("keeps the same pool wait across a same-peer resubscribe and replaces the 60-second card when its first window arrives", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    const poolHandle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(poolHandle).toBeDefined();
    const startedAt = screen
      .getByTestId("chat-tile-pre-content-chat-1")
      .getAttribute("data-wait-began-at");

    await advanceLegendListTime(25_000);
    expect(screen.getByText(/Taking longer than usual/)).toBeTruthy();
    act(() => poolHandle?.store.getState().retry());
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    ).toBe(startedAt);

    await advanceLegendListTime(35_000);
    expect(screen.getByText("This agent hasn't loaded yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    act(() => {
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(
      screen.queryByText(/^This (agent|bot|thread) hasn't loaded yet\.$/),
    ).toBeNull();
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(
      screen.getByText(
        "This bot lives on Test host, which is offline — showing the last published copy. Sending resumes when that host is back.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
  });

  it("starts a fresh wait for a real reload after the pool transcript was shown", async () => {
    advanceElapsedTimeWithListClock();
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    await advanceLegendListTime(61_000);
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();

    act(() => handle?.store.getState().retry());
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-arm"),
    ).toBe("loading");
    await advanceLegendListTime(59_999);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await advanceLegendListTime(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it.each([
    ["before its first window", false],
    ["after its first window", true],
  ] as const)(
    "shows the pool build failure and retries from a real handle %s",
    async (_state, loaded) => {
      const ownerHostId = HOST_ID;
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      mountColdNamedChatOwner(ownerHostId, true);

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      if (loaded) {
        act(() => {
          chatHarness
            .callbacks()
            .onWindowedSnapshot(
              poolWindowedSnapshot({ messageText: "Loaded pool copy" }),
            );
        });
        expect(screen.getByText("Loaded pool copy")).toBeTruthy();
      }

      const notificationIdsBefore = Object.keys(
        useAppLocalNotificationsStore.getState().byId,
      );
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus(
            "closed",
            poolIndexClose("CHAT_INDEX_BUILD_FAILED"),
            null,
            null,
          );
      });

      const card = screen.getByTestId("chat-tile-pre-content-chat-1");
      expect(card.textContent).toContain("This agent could not be opened.");
      expect(card.textContent).toContain(
        "this chat could not be read right now.",
      );
      expect(card.textContent).not.toContain("CHAT_INDEX_BUILD_FAILED");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(screen.queryByTestId("chat-dead-tile-chat-1")).toBeNull();
      expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
      if (loaded) expect(screen.queryByText("Loaded pool copy")).toBeNull();
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).toEqual(notificationIdsBefore);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(chatHarness.streamCreations()).toBe(2);
      expect(handle?.store.getState().fatalClose).toBeNull();
      expect(handle?.store.getState().connectionStatus).toBe("connecting");
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).toEqual(notificationIdsBefore);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      act(() => {
        chatHarness
          .callbacks()
          .onWindowedSnapshot(
            poolWindowedSnapshot({ messageText: "Rebuilt pool copy" }),
          );
      });
      expect(screen.getByText("Rebuilt pool copy")).toBeTruthy();
    },
  );

  describe("a chat refused with no access", () => {
    function refuseChat(): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "EPIC_ACCESS_DENIED",
              reason: "The caller does not have access to this epic",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    function reportWorking(agentIds: string[]): void {
      act(() => {
        __setAgentActivityStateForTests(
          { [EPIC_ID]: { working: agentIds, turn: agentIds } },
          "cloud",
          "connected",
        );
      });
    }

    const body = () => screen.getByTestId("chat-tile-pre-content-chat-1");

    beforeEach(() => {
      harness.teardown();
      chatHarness.teardown();
      harness.install(SEED, "editor");
      chatHarness.installDeferred();
      __resetAgentActivityStoreForTests();
      __resetAppLocalNotificationsStoreForTests();
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
    });

    afterEach(() => {
      __resetAgentActivityStoreForTests();
      __resetAppLocalNotificationsStoreForTests();
    });

    it("waits while the task grants access, and shows the chat once its computer has it open", async () => {
      const filed: string[] = [];
      onTestFinished(
        useAppLocalNotificationsStore.subscribe((state) => {
          filed.push(...state.orderedIds);
        }),
      );
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();

      expect(body().dataset.arm).not.toBe("failed");
      expect(
        screen.queryByText("You don't have access to this task."),
      ).toBeNull();
      // Not even for a moment: a filed one is shown at once.
      expect(filed).toEqual([]);
      expect(chatHarness.streamCreations()).toBe(1);

      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(2);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(callbacks, "owner", [], null);
      });
      expect(screen.getByText("Host chat content")).toBeTruthy();
    });

    it("asks once each time the chat starts to work, however often it is refused", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(2);

      reportWorking([]);
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(3);
    });

    it("keeps a loaded chat's transcript and its notification", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        emitChatSnapshot(callbacks, "owner", [], null);
      });
      refuseChat();
      reportWorking([CHAT_ARTIFACT.id]);

      expect(screen.getByText("Host chat content")).toBeTruthy();
      expect(chatHarness.streamCreations()).toBe(1);
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
    });

    it("goes on waiting when opening it again fails", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      refuseChat();
      const retry = vi.fn(() => {
        throw new Error("no stream");
      });
      act(() => {
        for (const handle of __getChatSessionRegistryForTests().listHandles())
          handle.store.setState({ retry });
      });
      reportWorking([CHAT_ARTIFACT.id]);

      expect(retry).toHaveBeenCalledTimes(1);
      expect(body().dataset.arm).not.toBe("failed");
    });

    it("keeps a new task's first message on screen while it waits", async () => {
      registerInitialChatHandoff({
        hostId: HOST_ID,
        userId: "owner-1",
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        content: INITIAL_HANDOFF_CONTENT,
        settings: INITIAL_HANDOFF_SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: "msg-test",
        clientActionId: "cai-test",
        createdAt: 1,
      });
      renderChatTile();
      await screen.findByTestId("chat-stop-button");
      refuseChat();

      expect(screen.getByTestId("chat-stop-button")).toBeTruthy();
    });

    it("says so at once, and does not ask again, when the task refuses too", async () => {
      renderChatTile();
      await advanceLegendListTime(0);
      act(() => {
        __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
          permissionRole: null,
          confirmedPermissionRole: null,
          accessLost: true,
        });
      });
      refuseChat();

      expect(body().textContent).toContain(
        "You don't have access to this task.",
      );
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
      reportWorking([CHAT_ARTIFACT.id]);
      expect(chatHarness.streamCreations()).toBe(1);
    });
  });

  it("notifies when an ordinary tagged pool read is denied before its first snapshot", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    __resetAppLocalNotificationsStoreForTests();
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool?.store.getState().snapshotLoaded).toBe(false);
    act(() => {
      chatHarness.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "CHAT_NOT_VISIBLE",
            reason: "Chat is not visible",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });

    expect(pool?.store.getState().fatalClose?.code).toBe("CHAT_NOT_VISIBLE");
    expect(
      Object.values(useAppLocalNotificationsStore.getState().byId),
    ).toEqual([
      expect.objectContaining({
        kind: "stream.transport.error",
        sourceRef: CHAT_ARTIFACT.id,
        detail: "Chat is not visible",
      }),
    ]);
  });

  it("withholds a pool content notice on the attempt that answers for a different owner", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);
    __resetAppLocalNotificationsStoreForTests();
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onErrorNotice({
        kind: "errorNotice",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        notice: {
          code: "WRONG_CHAT_NOTICE",
          message: "Private notice from the other chat",
          severity: "warning",
          clientActionId: null,
        },
      });
    });
    expect(pool?.store.getState().errorNotices).toEqual([]);
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "other-owner",
          messageText: "Private transcript from the other chat",
        }),
      );
      callbacks.onConnectionStatus(
        "closed",
        incompatibleChatSubscribeClose(),
        null,
        null,
      );
    });
    expect(screen.getByText("This agent could not be identified")).toBeTruthy();
    expect(
      screen.queryByText("Private transcript from the other chat"),
    ).toBeNull();
    expect(screen.queryByText("Private notice from the other chat")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
  });

  it("shows the generic fatal and baseline notification for an incompatible pool stream with no published copy", async () => {
    resetNegotiatedStreamVersions();
    __resetAppLocalNotificationsStoreForTests();
    try {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      useDesktopDialogStore.getState().setReportIssueAvailable(true);
      mountColdNamedChatOwner(HOST_ID, true);
      recordNegotiatedStreamMethodVersions(POOL_HOST_ID, new Map());
      expect(cloudChatListTestState.knownChatIds.has(CHAT_ARTIFACT.id)).toBe(
        false,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus(
            "closed",
            incompatibleChatSubscribeClose(),
            null,
            null,
          ),
      );

      const card = screen.getByTestId("chat-tile-pre-content-chat-1");
      expect(card.textContent).toContain("This agent could not be opened.");
      expect(card.textContent).toContain(
        "Incompatible methods: chat.subscribe",
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
      expect(screen.queryByTestId("chat-dead-tile-chat-1")).toBeNull();
      expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
      const notifications = useAppLocalNotificationsStore.getState();
      expect(notifications.orderedIds).toHaveLength(
        notificationIdsBefore.length + 1,
      );
      const newNotificationId = notifications.orderedIds
        .filter((id) => !notificationIdsBefore.includes(id))
        .at(0);
      if (newNotificationId === undefined) {
        throw new Error("expected the incompatible close notification");
      }
      expect(notifications.byId[newNotificationId]).toMatchObject({
        kind: "stream.transport.error",
        sourceRef: CHAT_ARTIFACT.id,
        message: "Agent stream closed unexpectedly.",
        detail: "Incompatible methods: chat.subscribe",
      });
    } finally {
      resetNegotiatedStreamVersions();
      __resetAppLocalNotificationsStoreForTests();
    }
  });

  it("keeps the loaded pool row through reindex and reconnect before replacing it", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);
    // One row plus its spacers inside the 700px viewport. The suite default
    // gives even this single-row list a 36,000px scroll extent.
    setLegendListScrollContainerScrollHeightOverride(700);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    const savedSnapshot = poolWindowedSnapshot({
      epoch: 1,
      indexRevision: null,
      messageText: "Saved pool message",
    });
    const savedSkeleton = poolSkeletonChunk(savedSnapshot, 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(savedSnapshot);
      chatHarness.callbacks().onSkeletonChunk(savedSkeleton);
    });
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    await settleLegendList();
    expect(screen.getByText("Saved pool message")).toBeTruthy();

    const checkedWindow = () =>
      handle?.store.getState().poolSnapshotSubscriptionId;
    const initial = checkedWindow();
    expect(initial).not.toBeNull();
    // A repeat at the same head does not discard a Find walk.
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(savedSnapshot);
      chatHarness.callbacks().onSkeletonChunk(savedSkeleton);
    });
    await settleLegendList();
    expect(checkedWindow()).toBe(initial);
    // A hidden-only edit has no listed rows, but advances the serving index.
    act(() =>
      chatHarness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: 1,
        rowCount: 1,
        indexRevision: 1,
        changes: [],
      }),
    );
    const edited = checkedWindow();
    expect(edited).not.toBe(initial);

    const resnapshotRequests = chatHarness.resnapshotRequests();
    act(() => {
      chatHarness.callbacks().onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: 2,
        rowCount: 1,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      });
    });
    const invalidated = checkedWindow();
    expect(invalidated).not.toBe(edited);
    expect(chatHarness.resnapshotRequests()).toBe(resnapshotRequests + 1);
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    expect(screen.getByText("Saved pool message")).toBeTruthy();
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((candidate) => candidate.servingHostId === POOL_HOST_ID),
    ).toBe(true);

    // An opaque refusal received while invalidated cannot shadow a fresh
    // snapshot, even on the same connection with its revision reset to zero.
    const reset = poolWindowedSnapshot({
      epoch: 2,
      indexRevision: null,
      messageText: "Saved pool message",
    });
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(reset);
      chatHarness.callbacks().onSkeletonChunk(poolSkeletonChunk(reset, 2));
    });
    await settleLegendList();
    expect(checkedWindow()).not.toBe(invalidated);

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(screen.getByText("Saved pool message")).toBeTruthy();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expect(screen.getByText("Saved pool message")).toBeTruthy();

    const rebuiltSnapshot = poolWindowedSnapshot({
      epoch: 3,
      indexRevision: null,
      messageText: "Rebuilt pool message",
    });
    const rebuiltSkeleton = poolSkeletonChunk(rebuiltSnapshot, 3);
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(rebuiltSnapshot);
      chatHarness.callbacks().onSkeletonChunk(rebuiltSkeleton);
    });
    expect(handle?.store.getState().snapshotLoaded).toBe(true);
    expect(handle?.store.getState().transcriptWindow).toMatchObject({
      epoch: 3,
      rowCount: 1,
      skeletonComplete: true,
      invalidated: false,
    });
    expect(handle?.store.getState().transcriptWindow.skeleton).toEqual(
      rebuiltSkeleton.chunk.entries,
    );
    expect(
      handle?.store
        .getState()
        .transcriptWindow.spans.flatMap((span) => span.rowIds),
    ).toContain(rebuiltSkeleton.chunk.entries[0]?.rowId);
    expect(
      handle?.store.getState().messages.map((message) => message.messageId),
    ).toContain("Rebuilt pool message");
    await settleLegendList();
    expect(screen.queryByText("Saved pool message")).toBeNull();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    expect(
      screen.queryByText("Rebuilt pool message"),
      JSON.stringify({
        scrollTop: scrollNode.scrollTop,
        clientHeight: scrollNode.clientHeight,
        scrollHeight: scrollNode.scrollHeight,
      }),
    ).not.toBeNull();
  });

  function installPoolChatWire(minor: number): WireOpen[] {
    chatHarness.teardown();
    const opened: WireOpen[] = [];
    poolComposerActionsTestState.openTransport.mockImplementation((hostId) => {
      if (hostId !== POOL_HOST_ID && hostId !== HOST_ID)
        return fakeDurableStreamTransports().opener(hostId);
      const client = new NegotiatingChatClient(hostId, () => minor, opened);
      const close = () => client.close();
      return { wsStreamClient: client, close, closeWithReason: close };
    });
    return opened;
  }

  const noopCanvasCommand = () => undefined;
  const sharedChatTabMenu = {
    onClose: noopCanvasCommand,
    onCloseOthers: noopCanvasCommand,
    onCloseRight: noopCanvasCommand,
    onCloseAll: noopCanvasCommand,
    onSplit: noopCanvasCommand,
    onRevealInSidebar: noopCanvasCommand,
    onRename: noopCanvasCommand,
  };

  function SharedChatReferenceCanvas(props: {
    readonly tabId: string;
    readonly publicId: string;
  }) {
    const tiles = useEpicCanvasStore(
      (state) => state.canvasByTabId[props.tabId]?.tilesByInstanceId,
    );
    const tile = Object.values(tiles ?? {}).find((ref) => ref?.type === "chat");
    return (
      <>
        <div role="group" aria-label="Shared chat reference">
          <AgentReferenceChip agentId={props.publicId} display="text" />
        </div>
        {tile?.type === "chat" ? (
          <section aria-label="Opened shared chat">
            <TabStrip
              epicId={EPIC_ID}
              tabId={props.tabId}
              groupId="shared-chat-pane"
              tabs={[tile]}
              activeTabId={tile.instanceId}
              onSelectTab={noopCanvasCommand}
              onCloseTab={noopCanvasCommand}
              onPromotePreview={noopCanvasCommand}
              onSplit={noopCanvasCommand}
              onCloseGroup={noopCanvasCommand}
              onOpenBlankTab={noopCanvasCommand}
              menuHandlers={sharedChatTabMenu}
              canRenameTabs={false}
            />
            <SwitcherLastTileRow
              epicId={EPIC_ID}
              tabId={props.tabId}
              onClose={noopCanvasCommand}
            />
            <MobileCurrentTileBar
              epicId={EPIC_ID}
              tabId={props.tabId}
              tile={tile}
              onSwitch={null}
              trailing={null}
              inHeader={false}
            />
            <ChatTile
              node={tile}
              viewTabId={props.tabId}
              tileId="shared-chat-pane"
              isActive
            />
          </section>
        ) : null}
      </>
    );
  }

  function answerSharedChatOpen(
    first: WireOpen,
    reply: {
      readonly minor: number;
      readonly owner: string;
      readonly publicId: string | null;
      readonly title: string;
      readonly message: string;
    },
  ): void {
    const { minor, owner, publicId, title, message } = reply;
    const frame = poolWindowedSnapshot({
      ownerUserId: owner,
      messageText: message,
    });
    const params = first.params;
    const expected =
      typeof params === "object" && params !== null && "expected" in params
        ? params.expected
        : null;
    if (
      minor === 49 &&
      (typeof expected !== "object" ||
        expected === null ||
        !("ownerUserId" in expected) ||
        expected.ownerUserId !== owner ||
        !("publicId" in expected) ||
        expected.publicId !== publicId)
    ) {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "The pool could not confirm the shared chat address",
      );
      return;
    }
    first.session.emit(
      {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          chat: { ...frame.snapshot.chat, title },
          access: { role: "viewer", ownerUserId: owner, canAct: false },
        },
      },
      null,
    );
  }

  function readSharedChatCanvas(tabId: string) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("missing shared chat canvas");
    return canvas;
  }

  it.each([
    [48, "with a drawn public ID", false],
    [49, "with a drawn public ID", false],
    [49, "before the list supplies a public ID", true],
  ] as const)(
    "opens and renders another owner's readable shared chat from its listed chip on pool 1.%i %s",
    async (minor, _case, startsWithNoPublicId) => {
      const viewer = "user-test";
      const owner = "shared-chat-owner";
      const publicId = "agt-shared-chat";
      const label = "Previously listed title";
      const title = "Shared owner's architecture notes";
      const message = "Shared owner's transcript sentinel";
      const tabId = "shared-chat-reference-tab";
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: viewer,
          userName: "Viewer",
          email: "viewer@example.test",
        },
        contextMetadata: { userId: viewer, username: "Viewer" },
      });
      poolChatRoutingTestState.enabled = true;
      mountColdNamedChatOwner(HOST_ID, true);
      harness.teardown();
      const epic = newEmptyEpicSessionForUser(EPIC_ID, HOST_ID, viewer).handle;
      const listed = {
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: owner,
        originHostId: HOST_ID,
        ownerEpoch: 0,
        title: label,
        publicId: startsWithNoPublicId ? null : publicId,
        pendingMove: false,
        runSettingsSummary: null,
      };
      epic.store.getState().applyChatRecordRefs([listed], null, true, viewer);
      const canvas = useEpicCanvasStore.getState();
      canvas.openEpicTabWithId(tabId, EPIC_ID, "Shared task");
      canvas.setActiveTab(tabId);
      const queryClient = createAppQueryClient();
      onTestFinished(() => {
        queryClient.clear();
        useEpicCanvasStore.getState().discardTabState(tabId);
        __resetChatOpenExpectationsForTests();
      });
      const opened = installPoolChatWire(minor);
      const sharedCanvas = (referenceId: string) =>
        chatTileProviders(
          queryClient,
          <SharedChatReferenceCanvas tabId={tabId} publicId={referenceId} />,
          HOST_ID,
        );
      const view = render(sharedCanvas(listed.publicId ?? listed.chatId));
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(0);
      const reference = within(
        screen.getByRole("group", { name: "Shared chat reference" }),
      );
      fireEvent.click(reference.getByRole("button", { name: label }));
      await advanceLegendListTime(0);
      const openedChat = within(
        screen.getByRole("region", { name: "Opened shared chat" }),
      );
      act(() =>
        epic.store.getState().applyChatRecords(
          [
            {
              ...chatStarterRecord(null),
              ownerUserId: owner,
              title,
              visibility: "task",
            },
          ],
          null,
        ),
      );
      await advanceLegendListTime(0);
      expect(epic.store.getState().chats.byId[CHAT_ARTIFACT.id]?.title).toBe(
        title,
      );
      expect(
        openedChat.getByTestId("mobile-current-tile-title").textContent,
      ).toBe(label);

      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        version: { major: 1, minor },
        params: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
      });
      const tile = Object.values(
        readSharedChatCanvas(tabId).tilesByInstanceId,
      ).find((ref) => ref?.type === "chat");
      expect(tile).toMatchObject({ id: CHAT_ARTIFACT.id, hostId: HOST_ID });
      if (tile === undefined)
        throw new Error("Expected the chip to place a tile");
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: tile.instanceId },
        HOST_ID,
      );
      expect(handle).toMatchObject({ poolOwnerUserId: owner, userId: viewer });

      act(() =>
        answerSharedChatOpen(first, {
          minor,
          owner,
          publicId: listed.publicId,
          title,
          message,
        }),
      );
      if (minor === 49) {
        expect(first.params).toMatchObject({
          expected: { ownerUserId: owner, publicId: listed.publicId },
        });
      } else {
        expect(first.params).not.toHaveProperty("expected");
      }
      await settleLegendList();

      expect(openedChat.getByText(message)).toBeTruthy();
      expect(
        openedChat.getByTestId("mobile-current-tile-title").textContent,
      ).toBe(title);
      expect(openedChat.queryByText(label)).toBeNull();
      expect(
        openedChat.getByTestId(`tab-title-${tile.instanceId}`).textContent,
      ).toBe(title);
      expect(
        readSharedChatCanvas(tabId).tilesByInstanceId[tile.instanceId]?.name,
      ).toBe(title);
      expect(handle?.store.getState().chat).toMatchObject({
        userId: owner,
        title,
      });

      const paneId = readSharedChatCanvas(tabId).activePaneId;
      if (paneId === null) throw new Error("Expected the shared chat pane");
      act(() =>
        useEpicCanvasStore.getState().openBlankTabInPane(tabId, paneId),
      );
      const blankSelection = readSharedChatCanvas(tabId).root;
      expect(
        blankSelection?.kind === "pane" && blankSelection.activeTabId,
      ).not.toBe(tile.instanceId);
      const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
      const held = readChatOpenExpectation(address);
      expect(held?.expected).toEqual({
        ownerUserId: owner,
        publicId: listed.publicId,
      });
      if (startsWithNoPublicId) {
        act(() =>
          epic.store
            .getState()
            .applyChatRecordRefs([{ ...listed, publicId }], null, true, viewer),
        );
        view.rerender(sharedCanvas(publicId));
      }
      fireEvent.click(reference.getByRole("button"));
      await advanceLegendListTime(0);
      const focused = readSharedChatCanvas(tabId);
      expect(focused.root).toMatchObject({ activeTabId: tile.instanceId });
      expect(
        Object.values(focused.tilesByInstanceId).filter(
          (ref) => ref?.type === "chat",
        ),
      ).toHaveLength(1);
      expect(opened).toHaveLength(1);
      expect(openedChat.getByText(message)).toBeTruthy();
      expect(readChatOpenExpectation(address)).toBe(held);

      assertNamesakeTitleSequence({
        epic,
        listed,
        tabId,
        paneId,
        instanceId: tile.instanceId,
        title,
        viewer,
      });
    },
  );

  function assertNamesakeTitleSequence(input: {
    readonly epic: OpenedStoreForTest;
    readonly listed: ChatRecordRefRow;
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
    readonly title: string;
    readonly viewer: string;
  }): void {
    const { epic, listed, tabId, paneId, instanceId, title, viewer } = input;
    const openedChat = within(
      screen.getByRole("region", { name: "Opened shared chat" }),
    );
    const otherTitle = "The namesake's title";
    const projected = epic.store.getState().chats.byId[CHAT_ARTIFACT.id];
    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openBlankTabInPane(tabId, paneId);
      store.setMobileSecondaryTile(tabId, {
        instanceId: instanceId,
        transient: false,
      });
      epic.store
        .getState()
        .applyChatRecordRefs(
          [
            listed,
            { ...listed, ownerUserId: "namesake-owner", title: otherTitle },
          ],
          null,
          true,
          viewer,
        );
      epic.store.setState({
        chats: {
          allIds: [projected.id],
          byId: {
            [projected.id]: {
              ...projected,
              userId: "namesake-owner",
              title: otherTitle,
            },
          },
        },
      });
    });
    const lastTile = openedChat.getByTestId("switcher-last-tile-select");
    expect(lastTile.textContent).toContain(title);
    expect(openedChat.getByTestId("tab-title-" + instanceId).textContent).toBe(
      title,
    );
    expect(
      openedChat.getByTestId("mobile-current-tile-title").textContent,
    ).toBe(title);
    expect(openedChat.queryByText(otherTitle)).toBeNull();
    act(() =>
      epic.store.getState().applyChatRecordRefs([listed], null, true, viewer),
    );
    expect(
      readSharedChatCanvas(tabId).tilesByInstanceId[instanceId]?.name,
    ).toBe(title);
    act(() => epic.store.setState({ chats: { allIds: [], byId: {} } }));
    expect(lastTile.textContent).toContain(title);
  }

  function MountedPoolCanvasTile(props: { readonly tabId: string }) {
    const canvas = useEpicCanvasStore((state) =>
      state.openTabOrder.includes(props.tabId)
        ? state.canvasByTabId[props.tabId]
        : undefined,
    );
    const node = Object.values(canvas?.tilesByInstanceId ?? {}).find(
      (ref) => ref?.type === "chat",
    );
    const paneId = canvas?.activePaneId ?? null;
    if (node?.type !== "chat" || paneId === null) return null;
    return (
      <>
        <ActiveTabBody
          activeTab={node}
          epicId={EPIC_ID}
          groupId={paneId}
          tabId={props.tabId}
          selected
          globallyActive
        />
        <ChatTile
          node={node}
          viewTabId={props.tabId}
          tileId={paneId}
          isActive
        />
      </>
    );
  }

  function FollowAgentFocusRequest(props: {
    readonly tabId: string;
    readonly publicId: string;
  }) {
    useEpicRouteSynchronization({
      epicId: EPIC_ID,
      tabId: props.tabId,
      focusedAt: 123,
      focusAgentPublicId: props.publicId,
      focusArtifactId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
    return (
      <>
        <AgentFocusRequestEffects
          epicId={EPIC_ID}
          tabId={props.tabId}
          publicId={props.publicId}
          focusedAt={123}
        />
        <MountedPoolCanvasTile tabId={props.tabId} />
      </>
    );
  }

  it("places a cross-task focus request from a connected computer onto a sleeping chat's 1.48 pool", async () => {
    const viewer = "user-test";
    const ownerUserId = "owner-1";
    const publicId = "agt-public-1";
    const tabId = "cross-task-chat-focus";
    const requestingHost = "app-serving-computer";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: viewer,
        userName: "Viewer",
        email: "viewer@example.test",
      },
      contextMetadata: { userId: viewer, username: "Viewer" },
    });
    poolChatRoutingTestState.enabled = true;
    mountColdNamedChatOwner(HOST_ID, true);
    recordNegotiatedHostMethods(requestingHost, ["agent.resolveReference"]);
    recordNegotiatedStreamMethodVersions(
      POOL_HOST_ID,
      new Map([["chat.subscribe", { major: 1, minor: 48 }]]),
    );
    harness.teardown();
    const epic = newEmptyEpicSessionForUser(
      EPIC_ID,
      requestingHost,
      viewer,
    ).handle;
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Requested task");
    canvas.setActiveTab(tabId);
    const lookup = vi.fn<(method: string, params: unknown) => Promise<unknown>>(
      () =>
        Promise.resolve({
          result: {
            match: "agent",
            agent: {
              identity: {
                taskId: EPIC_ID,
                chatId: CHAT_ARTIFACT.id,
                ownerUserId,
              },
              ownerHostId: HOST_ID,
              title: "An agent in another task",
              publicId,
            },
          },
        }),
    );
    const client = createReferenceHostClient(lookup, requestingHost);
    const queryClient = createAppQueryClient();
    onTestFinished(() => {
      queryClient.clear();
      __resetChatOpenExpectationsForTests();
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const opened = installPoolChatWire(48);
    render(
      chatTileProviders(
        queryClient,
        <EpicSessionContext value={epic}>
          <EpicSessionHostClientContext value={client}>
            <FollowAgentFocusRequest tabId={tabId} publicId={publicId} />
          </EpicSessionHostClientContext>
        </EpicSessionContext>,
        HOST_ID,
      ),
    );
    await settleLegendList();

    expect(lookup).toHaveBeenCalledWith("agent.resolveReference", {
      taskId: EPIC_ID,
      text: publicId,
    });
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      version: { major: 1, minor: 48 },
      params: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
    });
    expect(first.params).not.toHaveProperty("expected");
    act(() =>
      first.session.emit(
        poolWindowedSnapshot({
          ownerUserId,
          messageText: "Cross-task transcript sentinel",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Cross-task transcript sentinel")).toBeTruthy();
    const tile = Object.values(
      readSharedChatCanvas(tabId).tilesByInstanceId,
    ).find((candidate) => candidate?.type === "chat");
    expect(tile).toMatchObject({
      id: CHAT_ARTIFACT.id,
      hostId: HOST_ID,
      ownerUserId,
    });
  });

  type TeamHostState = "away" | "connecting" | "running";

  /**
   * The team sandbox at `HOST_ID`: asleep, awake with no session yet, or
   * running with one. The pool is reachable in every state.
   */
  function setTeamHost(state: TeamHostState): void {
    const awake = sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" });
    if (awake.sandbox === null) throw new Error("expected a sandbox's row");
    const entry: typeof awake = {
      ...awake,
      sandbox: {
        ...awake.sandbox,
        state: state === "away" ? "suspended" : "awake",
      },
    };
    poolComposerActionsTestState.directoryEntry = entry;
    const { readySessions } = poolChatRoutingTestState;
    readySessions.add(POOL_HOST_ID);
    if (state === "running") readySessions.add(HOST_ID);
    else readySessions.delete(HOST_ID);
    for (const listener of [...remoteSessionTestState.listeners]) listener();
    publishPoolDirectoryChange();
  }

  function mountedPoolWire(
    node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
    team: boolean,
    prewarmTabId: string | null,
    siblingTabId: string | null,
  ) {
    return mountPoolWire(node, team, prewarmTabId, {
      minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
      teamHost: "away",
      extra: null,
      siblingTabId,
    });
  }

  function mountPoolWire(
    node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
    team: boolean,
    prewarmTabId: string | null,
    options: {
      readonly siblingTabId: string | null;
      readonly minor: number;
      /** The team sandbox's state at the mount, where the chat is a team's. */
      readonly teamHost: TeamHostState;
      readonly extra: ReactNode;
    },
  ) {
    const { siblingTabId, minor, extra } = options;
    poolChatRoutingTestState.enabled = true;
    const authority = team ? null : mountColdNamedChatOwner(HOST_ID, true);
    if (team) setTeamHost(options.teamHost);
    const opened = installPoolChatWire(minor);
    const queryClient = createAppQueryClient();
    onTestFinished(() => queryClient.clear());
    const view = render(
      chatTileProviders(
        queryClient,
        <>
          {extra}
          {prewarmTabId === null ? null : (
            <PaneVisibilityContext.Provider value>
              <ChatStreamPrewarm
                epicId={EPIC_ID}
                tabId={prewarmTabId}
                snapshotLoaded={false}
              />
            </PaneVisibilityContext.Provider>
          )}
          {prewarmTabId === null ? (
            <ChatTile
              node={node}
              viewTabId="tab-test"
              tileId="pane-test"
              isActive
            />
          ) : (
            <MountedPoolCanvasTile tabId={prewarmTabId} />
          )}
          {siblingTabId === null ? null : (
            <MountedPoolCanvasTile tabId={siblingTabId} />
          )}
        </>,
        HOST_ID,
      ),
    );
    return { opened, view, authority, queryClient };
  }

  it.each([
    ["away", "running"],
    ["running", "away"],
  ] as const)(
    "opens an ownerless reference on its own host at once and never on the pool, its host %s and then %s",
    async (first, then) => {
      markOwnerlessReferenceTile(CHAT_ARTIFACT.instanceId);
      onTestFinished(__resetChatOpenExpectationsForTests);
      const { opened } = mountPoolWire(CHAT_ARTIFACT, true, null, {
        minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
        teamHost: first,
        extra: null,
        siblingTabId: null,
      });
      await advanceLegendListTime(0);

      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({ hostId: HOST_ID, pinned: false });

      act(() => setTeamHost(then));
      await advanceLegendListTime(0);

      expect(opened.map((open) => open.hostId)).toEqual([HOST_ID]);
      expect(screen.getByTestId("chat-tile")).toBeTruthy();
    },
  );

  it("keeps a restored tagged tile when its first qualified pool OPEN meets a namesake", async () => {
    useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
    onTestFinished(__resetAppLocalNotificationsStoreForTests);
    const before = [...useAppLocalNotificationsStore.getState().orderedIds];
    const { opened } = mountedPoolWire(
      { ...CHAT_ARTIFACT, ownerUserId: "owner-1" },
      false,
      null,
      null,
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      version: { major: 1, minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR },
      params: { expected: { ownerUserId: "owner-1", publicId: null } },
    });
    act(() => {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Another owner",
      );
    });
    expect(screen.getByText("This bot could not be identified")).toBeTruthy();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(before);
  });

  function placeFreshPoolTile(tabId: string, ownerUserId: string) {
    return placePoolTile(tabId, ownerUserId, null);
  }

  function placePoolTile(
    tabId: string,
    ownerUserId: string,
    pendingToken: string | null,
  ) {
    const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
    const expected = { ownerUserId, publicId: "public-agent-id" };
    const filing =
      pendingToken === null
        ? installChatOpenExpectation(address, expected, expected.publicId)
        : { kind: "joined" as const, token: pendingToken };
    if (filing.kind !== "filed" && filing.kind !== "joined")
      throw new Error("expected a filing");
    const authority = chatPlacementAuthority({
      address,
      token: filing.token,
      ownerUserId: expected.ownerUserId,
      focusOnly: false,
      checkDestination: () => true,
    });
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.ensureEmptyPaneInTab(tabId);
    onTestFinished(() => {
      __resetChatOpenExpectationsForTests();
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
    if (paneId === null || paneId === undefined)
      throw new Error("missing pane");
    const { placement } = canvas.placeTileInPaneFromSource(
      tabId,
      paneId,
      CHAT_ARTIFACT,
      {
        mode: "permanent",
        index: null,
        source: "direct_ui",
        // Model two guarded placements that were already admitted before either OPEN answers.
        authority:
          pendingToken === null
            ? authority
            : { ...authority, allows: authority.isCurrent },
      },
    );
    if (placement.kind !== "created") throw new Error("missing tile");
    return {
      address,
      expected,
      node: { ...CHAT_ARTIFACT, instanceId: placement.instanceId },
    };
  }

  it("keeps a pending filing ahead of a viable unqualified pool prewarm", async () => {
    const tabId = "pending-pool-prewarm";
    const { node, expected } = placeFreshPoolTile(tabId, "env_team");
    const { opened } = mountedPoolWire(node, true, tabId, null);

    await advanceLegendListTime(0);

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        { chatId: node.id, tileInstanceId: node.instanceId },
        HOST_ID,
      ),
    ).toMatchObject({ poolOwnerUserId: expected.ownerUserId });
  });

  it.each([
    null,
    CHAT_EXPECTATION_MISMATCH_CODE,
    CHAT_EXPECTATION_UNCONFIRMED_CODE,
  ])(
    "retires the last fresh canvas tile after its first pool OPEN refuses with %s",
    async (fatalCode) => {
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      onTestFinished(__resetAppLocalNotificationsStoreForTests);
      const tabId = "fresh-pool-refusal";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened } = mountedPoolWire(node, false, tabId, null);
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      const notifications = useAppLocalNotificationsStore.getState().orderedIds;
      const namesake = "Wrong owner's private notes";
      act(() => {
        if (fatalCode === null) {
          first.session.emit(
            poolWindowedSnapshot({
              ownerUserId: "namesake-owner",
              messageText: namesake,
            }),
            null,
          );
        } else {
          first.session.emitFatalWithCode(
            fatalCode,
            "Pool refused the opening identity",
          );
        }
      });
      await settleLegendList();

      expect(screen.queryByText(namesake)).toBeNull();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toBeUndefined();
      expect(readChatOpenExpectation(address)).toBeNull();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        notifications,
      );
    },
  );

  it.each([
    [48, null],
    [49, CHAT_EXPECTATION_MISMATCH_CODE],
  ] as const)(
    "retires only a fresh pool 1.%i refusal and renders its pending sibling's own snapshot",
    async (minor, code) => {
      const tabId = "first-pending-refusal";
      const siblingTabId = "second-pending-refusal";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const entry = readChatOpenExpectation(address);
      if (entry === null) throw new Error("missing first filing");
      const sibling = placePoolTile(
        siblingTabId,
        expected.ownerUserId,
        entry.token,
      ).node;
      const notifications = useAppLocalNotificationsStore.getState();
      notifications.activateIdentity("owner-1");
      onTestFinished(__resetAppLocalNotificationsStoreForTests);
      const priorNotifications =
        useAppLocalNotificationsStore.getState().orderedIds;
      const { opened } = mountPoolWire(node, false, tabId, {
        siblingTabId,
        teamHost: "away",
        minor,
        extra: null,
      });
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(2);
      expect(opened[0]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        version: { major: 1, minor },
      });
      expect(opened[0].session).not.toBe(opened[1].session);
      const namesake = "Pending refusal namesake sentinel";
      const painted: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const added of Array.from(record.addedNodes))
            painted.push(added.textContent ?? "");
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      onTestFinished(() => observer.disconnect());
      act(() => {
        if (code === null) {
          opened[0].session.emit(
            poolWindowedSnapshot({
              ownerUserId: "different-owner",
              messageText: namesake,
            }),
            null,
          );
        } else {
          opened[0].session.emitFatalWithCode(
            code,
            "Pool refused the opening owner",
          );
        }
      });
      await settleLegendList();
      expect(painted.join(" ")).not.toContain(namesake);
      expect(screen.queryByText(namesake)).toBeNull();
      expect(
        readSharedChatCanvas(tabId).tilesByInstanceId[node.instanceId],
      ).toBeUndefined();
      expect(
        readSharedChatCanvas(siblingTabId).tilesByInstanceId[
          sibling.instanceId
        ],
      ).toEqual(sibling);
      expect(readChatOpenExpectation(address)?.token).toBe(entry.token);
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        priorNotifications,
      );
      act(() =>
        opened[1].session.emit(
          poolWindowedSnapshot({
            messageText: "Sibling accepted its own snapshot",
          }),
          null,
        ),
      );
      await settleLegendList();
      expect(
        screen.getByText("Sibling accepted its own snapshot"),
      ).toBeTruthy();
    },
  );

  it.each([false, true])(
    "keeps the computer OPEN pinned after a pool handoff, with a prior pool match: %s",
    async (matchFirst) => {
      const tabId = "pool-to-computer";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened, authority } = mountedPoolWire(node, false, tabId, null);
      if (authority === null) throw new Error("missing selection authority");
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      const first = opened[0];
      expect(first).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      if (matchFirst) {
        act(() =>
          first.session.emit(
            poolWindowedSnapshot({
              messageText: "Accepted window before handoff",
            }),
            null,
          ),
        );
        await settleLegendList();
        expect(screen.getByText("Accepted window before handoff")).toBeTruthy();
      }

      act(() => {
        authority.connectComputer(HOST_ID);
      });
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(2);
      const computer = opened[1];
      expect(computer).toMatchObject({
        hostId: HOST_ID,
        pinned: true,
        params: { expected },
      });
      act(() => {
        first.session.emit(
          poolWindowedSnapshot({ messageText: "Late pool window" }),
          null,
        );
        first.session.emitFatalWithCode(
          CHAT_EXPECTATION_MISMATCH_CODE,
          "Late pool refusal",
        );
      });
      await advanceLegendListTime(0);
      expect(screen.queryByText("Late pool window")).toBeNull();
      expect(readChatOpenExpectation(address)?.checked).toBe(false);

      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toBeDefined();
    },
  );

  it("moves the same pending team tile between peers and ignores the old computer refusal", async () => {
    const tabId = "team-chat-handoffs";
    const { address, expected, node } = placeFreshPoolTile(tabId, "env_team");
    const { opened } = mountedPoolWire(node, true, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });

    act(() => setTeamHost("running"));
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({
      hostId: HOST_ID,
      pinned: true,
      params: { expected },
    });

    // The pool session stays under the computer's until that one is proven.
    act(() => setTeamHost("away"));
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    act(() => {
      opened[1].session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Disposed computer refusal",
      );
      opened[1].session.emit(
        poolWindowedSnapshot({
          ownerUserId: expected.ownerUserId,
          messageText: "Disposed computer window",
        }),
        null,
      );
    });
    expect(screen.queryByText("Disposed computer window")).toBeNull();
    expect(readChatOpenExpectation(address)).toMatchObject({
      expected,
      checked: false,
    });
    act(() =>
      opened[0].session.emit(
        poolWindowedSnapshot({
          ownerUserId: expected.ownerUserId,
          messageText: "Current team pool window",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Current team pool window")).toBeTruthy();
    expect(
      readSharedChatCanvas(tabId).tilesByInstanceId[node.instanceId],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
  });

  it.each([
    ["a computer's tile", false],
    ["a team sandbox's tile", true],
  ] as const)(
    "reopens %s from the saved canvas after closing the task header",
    async (_case, team) => {
      const savedOwner = "owner-1";
      const tabId = "pool-header-reopen";
      const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
      const { opened } = mountedPoolWire(node, team, tabId, null);
      await advanceLegendListTime(0);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: { expected },
      });
      act(() =>
        opened[0].session.emit(
          poolWindowedSnapshot({ messageText: "Before the header closed" }),
          null,
        ),
      );
      await settleLegendList();
      expect(screen.getByText("Before the header closed")).toBeTruthy();

      act(() => useEpicCanvasStore.getState().closeTab(tabId));
      expect(readChatOpenExpectation(address)).toBeNull();
      expect(screen.queryByText("Before the header closed")).toBeNull();
      act(() => {
        useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
      });
      await advanceLegendListTime(0);

      expect(opened).toHaveLength(2);
      expect(opened[1]).toMatchObject({
        hostId: POOL_HOST_ID,
        pinned: false,
        params: {
          expected: { ownerUserId: savedOwner, publicId: null },
        },
      });
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ],
      ).toMatchObject({ type: "chat", name: node.name });
      const reopenedNode =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          node.instanceId
        ];
      expect(
        reopenedNode?.type === "chat" ? reopenedNode.ownerUserId : null,
      ).toBe(savedOwner);
      act(() =>
        opened[1].session.emit(
          poolWindowedSnapshot({
            ownerUserId: savedOwner,
            messageText: "After the header reopened",
          }),
          null,
        ),
      );
      await settleLegendList();
      expect(screen.getByText("After the header reopened")).toBeTruthy();
    },
  );

  it("keeps a pre-existing matching pool occupant untagged, and opens it on its own host after the next header open", async () => {
    const tabId = "existing-pool-occupant";
    const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
    const ownerUserId = "env_team";
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
    canvas.openTileInTab(tabId, CHAT_ARTIFACT);
    onTestFinished(() => {
      __resetChatOpenExpectationsForTests();
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    const saved = () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        CHAT_ARTIFACT.instanceId
      ];
    expect(saved()).toEqual(CHAT_ARTIFACT);
    function ExistingCopyProof() {
      useChatTileCopySurface({
        ...address,
        instanceId: CHAT_ARTIFACT.instanceId,
        ownerTag: undefined,
        enabled: true,
        hidden: false,
        ref: makePublishedChatTileRef({
          taskId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          ownerUserId,
          ownerHostId: HOST_ID,
          hostId: HOST_ID,
          name: CHAT_ARTIFACT.name,
        }),
      });
      return null;
    }
    const copy = render(<ExistingCopyProof />);
    const expected = { ownerUserId, publicId: "public-agent-id" };
    const filing = installChatOpenExpectation(
      address,
      expected,
      expected.publicId,
    );
    expect(filing.kind).toBe("filed");
    copy.unmount();

    const { opened } = mountedPoolWire(CHAT_ARTIFACT, true, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() =>
      opened[0].session.emit(
        poolWindowedSnapshot({
          ownerUserId,
          messageText: "Qualified occupant window",
        }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Qualified occupant window")).toBeTruthy();
    expect(saved()).toEqual(CHAT_ARTIFACT);

    act(() => useEpicCanvasStore.getState().closeTab(tabId));
    expect(readChatOpenExpectation(address)).toBeNull();
    act(() => {
      useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
    });
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({ hostId: HOST_ID, pinned: false });
    expect(saved()).toEqual(CHAT_ARTIFACT);
  });

  it("ignores late pool frames from a disposed scope after the viewer changes away and back", async () => {
    const firstViewer = useAuthStore.getState().profile;
    if (firstViewer === null) throw new Error("expected a signed-in viewer");
    const context = useAuthStore.getState().contextMetadata;
    const tabId = "pool-viewer-return";
    const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
    const { opened } = mountedPoolWire(node, false, tabId, null);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);

    act(() =>
      useAuthStore.setState({
        profile: { ...firstViewer, userId: "another-viewer" },
        contextMetadata: { userId: "another-viewer", username: "Other viewer" },
      }),
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(2);

    act(() =>
      useAuthStore.setState({ profile: firstViewer, contextMetadata: context }),
    );
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(3);
    expect(opened[2]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() => {
      opened[0].session.emit(
        poolWindowedSnapshot({ messageText: "Disposed viewer window" }),
        null,
      );
      opened[1].session.emitFatalWithCode(
        CHAT_EXPECTATION_MISMATCH_CODE,
        "Disposed viewer refusal",
      );
    });
    await settleLegendList();

    expect(screen.queryByText("Disposed viewer window")).toBeNull();
    expect(readChatOpenExpectation(address)?.expected).toEqual(expected);
    const slot = () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ];
    expect(slot()).toEqual(node);
    act(() =>
      opened[2].session.emit(
        poolWindowedSnapshot({ messageText: "Returned viewer window" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Returned viewer window")).toBeTruthy();
    expect(slot()).toMatchObject({ ownerUserId: expected.ownerUserId });
  });

  it("keeps an accepted pool tile after UNCONFIRMED on reconnect", async () => {
    const tabId = "pool-reconnect-tab";
    const siblingTabId = "pending-pool-sibling";
    const { address, expected, node } = placeFreshPoolTile(tabId, "owner-1");
    const { opened } = mountedPoolWire(node, false, tabId, siblingTabId);
    await advanceLegendListTime(0);
    expect(opened).toHaveLength(1);
    const first = opened[0];
    expect(first).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    act(() =>
      first.session.emit(
        poolWindowedSnapshot({ messageText: "Accepted pool chat" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Accepted pool chat")).toBeTruthy();
    expect(opened).toHaveLength(1);
    expect(readChatOpenExpectation(address)?.checked).toBe(false);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
    act(() => {
      placeFreshPoolTile(siblingTabId, expected.ownerUserId);
    });
    await advanceLegendListTime(0);
    const sibling = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
        ?.tilesByInstanceId ?? {},
    ).find((tile) => tile?.type === "chat");
    if (sibling === undefined) throw new Error("missing sibling tile");
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      params: { expected },
    });
    expect(opened[1].session).not.toBe(first.session);
    act(() => {
      if (first.reopen === null) throw new Error("the first open was refused");
      first.reopen();
    });
    expect(opened).toHaveLength(3);
    expect(opened[2].session).toBe(first.session);
    expect(opened[2].params).toMatchObject({ expected });
    act(() => {
      first.session.emitFatalWithCode(
        CHAT_EXPECTATION_UNCONFIRMED_CODE,
        "Could not confirm",
      );
    });
    expect(screen.getByText("This bot could not be identified")).toBeTruthy();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        node.instanceId
      ],
    ).toMatchObject({ ownerUserId: expected.ownerUserId });
    expect(
      useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
        ?.tilesByInstanceId[sibling.instanceId],
    ).toEqual(sibling);
    act(() =>
      opened[1].session.emit(
        poolWindowedSnapshot({ messageText: "Independently accepted sibling" }),
        null,
      ),
    );
    await settleLegendList();
    expect(screen.getByText("Independently accepted sibling")).toBeTruthy();
  });

  it.each([
    ["at first open", false],
    ["after a resubscribe from a matching window", true],
  ] as const)(
    "rejects a pool snapshot from another owner %s without rendering it or opening the whole copy",
    async (_stage, afterMatchingWindow) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountColdNamedChatOwner(HOST_ID, true);
      workspaceRpcTestState.methods.length = 0;

      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await advanceLegendListTime(0);
      const handle = __getChatSessionRegistryForTests()
        .listHandles()
        .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
      expect(handle).toBeDefined();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      if (afterMatchingWindow) {
        act(() => {
          chatHarness
            .callbacks()
            .onWindowedSnapshot(
              poolWindowedSnapshot({ messageText: "Clicked owner's row" }),
            );
        });
        expect(screen.getByText("Clicked owner's row")).toBeTruthy();
        act(() => handle?.store.getState().retry());
        expect(chatHarness.streamCreations()).toBe(2);
        act(() =>
          chatHarness.callbacks().onConnectionStatus("open", null, null, null),
        );
      }

      act(() => {
        chatHarness.callbacks().onWindowedSnapshot(
          poolWindowedSnapshot({
            ownerUserId: "other-owner",
            messageText: "Other owner's row must stay hidden",
          }),
        );
      });
      expect(
        screen.getByText("This agent could not be identified"),
      ).toBeTruthy();
      expect(
        screen.getByText(
          "Another agent in this task shares this one's id, so it could not be opened safely. Try opening it from the list again.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText("Other owner's row must stay hidden"),
      ).toBeNull();
      expect(handle?.store.getState()).toMatchObject({
        connectionStatus: "closed",
        snapshotLoaded: false,
        poolChatIdentityMismatch: true,
      });
      expect(workspaceRpcTestState.methods).not.toContain(
        "epic.resolveCloudChatHead",
      );
    },
  );

  it.each([
    ["another access owner", "other-owner", "owner-1", CHAT_ARTIFACT.id],
    ["another head owner", "owner-1", "other-owner", CHAT_ARTIFACT.id],
    ["another head chat", "owner-1", "owner-1", "other-chat"],
  ] as const)(
    "keeps an admitted untagged sibling in place when an older pool answers for %s",
    async (_case, accessOwner, headOwner, headId) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      mountColdNamedChatOwner(HOST_ID, true);
      const ownerUserId = "owner-1";
      const address = { ...CHAT_ADDRESS, hostId: HOST_ID };
      const tabId = "confirmed-chat-siblings";
      const sibling = {
        ...CHAT_ARTIFACT,
        instanceId: "tagged-confirmed-sibling",
        ownerUserId,
      };
      const canvas = useEpicCanvasStore.getState();
      canvas.openEpicTabWithId(tabId, EPIC_ID, "Chat task");
      canvas.ensureEmptyPaneInTab(tabId);
      const paneId =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId;
      if (paneId === undefined || paneId === null)
        throw new Error("missing pane");
      const place = (node: typeof CHAT_ARTIFACT) =>
        useEpicCanvasStore
          .getState()
          .placeTileInPaneFromSource(tabId, paneId, node, {
            mode: "permanent",
            index: null,
            source: "direct_ui",
            authority: undefined,
          }).placement;
      const ordinaryPlacement = place(CHAT_ARTIFACT);
      if (ordinaryPlacement.kind !== "created")
        throw new Error("missing ordinary tile");
      const ordinary = {
        ...CHAT_ARTIFACT,
        instanceId: ordinaryPlacement.instanceId,
      };
      const siblingTabId = "confirmed-chat-tagged-sibling";
      canvas.openEpicTabWithId(siblingTabId, EPIC_ID, "Other header");
      canvas.ensureEmptyPaneInTab(siblingTabId);
      const siblingPane =
        useEpicCanvasStore.getState().canvasByTabId[siblingTabId]?.activePaneId;
      if (siblingPane === undefined || siblingPane === null)
        throw new Error("missing sibling pane");
      const siblingPlacement = useEpicCanvasStore
        .getState()
        .placeTileInPaneFromSource(siblingTabId, siblingPane, sibling, {
          mode: "background",
          index: null,
          source: "direct_ui",
          authority: undefined,
        }).placement;
      if (siblingPlacement.kind !== "created")
        throw new Error("missing tagged tile");
      const tagged = { ...sibling, instanceId: siblingPlacement.instanceId };
      function AdmittedCopy({
        node,
        ownerTag,
      }: {
        readonly node: typeof CHAT_ARTIFACT;
        readonly ownerTag: string | undefined;
      }) {
        useChatTileCopySurface({
          ...address,
          instanceId: node.instanceId,
          ownerTag,
          enabled: true,
          hidden: false,
          ref: makePublishedChatTileRef({
            taskId: EPIC_ID,
            chatId: node.id,
            ownerUserId,
            ownerHostId: HOST_ID,
            hostId: HOST_ID,
            name: node.name,
          }),
        });
        return null;
      }
      onTestFinished(() => {
        __resetChatOpenExpectationsForTests();
        useEpicCanvasStore.getState().discardTabState(tabId);
        useEpicCanvasStore.getState().discardTabState(siblingTabId);
      });
      const proof = render(
        <>
          <AdmittedCopy node={ordinary} ownerTag={undefined} />
          <AdmittedCopy node={tagged} ownerTag={ownerUserId} />
        </>,
      );
      const filed = installChatOpenExpectation(
        address,
        { ownerUserId, publicId: null },
        "Agent",
      );
      if (filed.kind !== "filed")
        throw new Error("the members were not admitted");
      markChatOpenExpectationChecked(address, filed.token);
      reissueCheckedChatOpenExpectation(address, filed.token);
      proof.unmount();

      const queryClient = createAppQueryClient();
      onTestFinished(() => queryClient.clear());
      const prewarm = render(
        chatTileProviders(
          queryClient,
          <PaneVisibilityContext.Provider value>
            <ChatStreamPrewarm
              epicId={EPIC_ID}
              tabId={tabId}
              snapshotLoaded={false}
            />
          </PaneVisibilityContext.Provider>,
          HOST_ID,
        ),
      );
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(0);
      prewarm.unmount();
      render(chatTileTestTree(queryClient, true, ordinary));
      await advanceLegendListTime(0);
      expect(
        __getChatSessionRegistryForTests()
          .listHandles()
          .map((handle) => handle.servingHostId),
      ).toEqual([POOL_HOST_ID]);
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onPoolStreamHandshake?.(
          new Map([["chat.subscribe", { major: 1, minor: 48 }]]),
        );
        callbacks.onConnectionStatus("open", null, null, null);
        const frame = poolWindowedSnapshot({
          ownerUserId: headOwner,
          messageText: "Other owner's checked-member message",
        });
        callbacks.onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, id: headId },
            access: { ...frame.snapshot.access, ownerUserId: accessOwner },
          },
        });
      });

      expect(
        screen.queryByText("Other owner's checked-member message"),
      ).toBeNull();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(screen.queryByTestId("queued-message-list")).toBeNull();
      expect(
        screen.getByText("This agent could not be identified"),
      ).toBeTruthy();
      expect(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          ordinary.instanceId
        ],
      ).toEqual(ordinary);
      expect(
        useEpicCanvasStore.getState().canvasByTabId[siblingTabId]
          ?.tilesByInstanceId[tagged.instanceId],
      ).toEqual(tagged);
    },
  );

  it("reads the same pool head after the current owner host transfers", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    // The transfer moves the chat to HOST_ID without rewriting its captured
    // head. The pool builds chat.hostId from that old head, even on this bind.
    const headBeforeTransfer = poolWindowedSnapshot({
      hostId: "captured-on-source-host",
      messageText: "Transcript from before transfer",
    });
    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const pool = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === POOL_HOST_ID);
    expect(pool?.poolOwnerUserId).toBe("owner-1");
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(headBeforeTransfer);
    });
    expect(screen.getByText("Transcript from before transfer")).toBeTruthy();
  });

  it("starts a new wait when the tile is handed another chat (G2)", async () => {
    // `ChatTile` is keyed by the chat, so the wait - like everything else it
    // decides once per mount - belongs to one chat.
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await advanceLegendListTime(0);
    const began = Number(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-wait-began-at"),
    );

    await advanceLegendListTime(5_000);
    rendered.rerender(
      chatTileTestTree(queryClient, true, { ...CHAT_ARTIFACT, id: "chat-2" }),
    );
    await advanceLegendListTime(0);

    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      Number(
        screen
          .getByTestId("chat-tile-pre-content-chat-2")
          .getAttribute("data-wait-began-at"),
      ),
    ).toBe(began + 5_000);
  });

  function renderWaitingChat(
    node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
  ) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    onTestFinished(() => client.clear());
    function Panel() {
      return (
        <span>
          {useFirstChatPending(EPIC_ID, "tab-test")
            ? "waiting panel"
            : "released panel"}
        </span>
      );
    }
    render(
      <>
        <Panel />
        <FirstChatScope epicId={EPIC_ID} tabId="tab-test" enabled>
          <FirstChatPane tile={node} paneId="p" engaged />
        </FirstChatScope>
        {chatTileProviders(
          client,
          <FirstChatSurface instanceId={CHAT_ARTIFACT.instanceId}>
            <ChatTile
              node={node}
              viewTabId={CHAT_TILE_TAB_ID}
              tileId="pane-test"
              isActive
            />
          </FirstChatSurface>,
          HOST_ID,
        )}
      </>,
    );
  }

  it("uncovers a measuring pool snapshot only when the original computer Retry is visible", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    const coldHostEntry = {
      ...remoteEntry(HOST_ID, null),
      relayFuseGrace: true,
    };
    directoryListTestState.entries = [coldHostEntry];
    mountColdNamedChatOwner(HOST_ID, true);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    const address = { hostId: HOST_ID, epicId: EPIC_ID };
    onTestFinished(resetHostOlderThanDataRefusalsForTests);
    renderWaitingChat({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await advanceLegendListTime(0);
    const snapshot = poolWindowedSnapshot(undefined);
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    act(() => {
      recordHostOlderThanDataRefusal({
        ...address,
        hostVersion: coldHostEntry.version ?? null,
        now: Date.now(),
      });
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness.callbacks().onWindowedSnapshot(snapshot);
    });
    expect(screen.getByText("Windowed pool message")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("waiting panel")).toBeTruthy();
    act(() => {
      clearHostOlderThanDataRefusal(address);
    });
    await advanceLegendListTime(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByText("released panel")).toBeTruthy();
  });

  it("uncovers the offline banner when the host stops after the snapshot but before the controls", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "Office Mac",
        kind: "remote",
        websocketUrl: "wss://office.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    poolChatRoutingTestState.authority = authority;
    renderWaitingChat(CHAT_ARTIFACT);
    await advanceLegendListTime(0);
    await screen.findByTestId("chat-tile-preparing");
    expect(screen.getByText("waiting panel")).toBeTruthy();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("closed", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("chat-dead-tile-chat-1").textContent).toContain(
      "Office Mac",
    );
    expect(screen.queryByTestId("first-chat-cover")).toBeNull();
    expect(screen.getByText("released panel")).toBeTruthy();
    expect(screen.getByTestId("chat-tile").hasAttribute("inert")).toBe(true);
  });

  it("names the offline host in the Clone banner over a transcript that has already loaded", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "Office Mac",
        kind: "remote",
        websocketUrl: "wss://office.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    mountColdNamedChatOwner(HOST_ID, true);
    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    });

    // The snapshot has landed, so the pre-content body is gone and the banner
    // is the only sentence left that says why the host cannot be reached.
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    const banner = screen.getByTestId("chat-dead-tile-chat-1");
    expect(banner.textContent).toContain('while "Office Mac" is offline');
  });

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", SEED],
  ] as const)(
    "says a stopping sandbox's own line, never the dead-host body, %s",
    async (_case, seed) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      mountColdNamedChatOwner(HOST_ID, true);
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "stopping",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Stopping e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(document.body.textContent).not.toContain("offline");
    },
  );

  it.each([
    ["before a session handle", null],
    ["with a handle, before its snapshot", SEED],
  ] as const)(
    "says a starting sandbox's own line alone, never the host-starting banner, %s",
    async (_case, seed) => {
      // An answered, empty directory: the host reads as starting.
      directoryListTestState.entries = [];
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: HOST_ID,
          displayName: "e2e-sbx-p1",
          state: "starting",
        }),
      ];
      harness.teardown();
      chatHarness.teardown();
      harness.install(seed, "editor");
      chatHarness.installDeferred();
      renderChatTile();
      await advanceLegendListTime(0);

      expect(screen.getAllByText("Starting e2e-sbx-p1 · pending")).toHaveLength(
        1,
      );
      expect(screen.queryByTestId("chat-host-starting-chat-1")).toBeNull();
      expect(document.body.textContent).not.toContain("Waiting for the host");
    },
  );

  it.each(["owner", "viewer"] as const)(
    "says a destroyed sandbox's end in one line, with its actions and no composer, to the %s",
    async (access) => {
      directoryListTestState.entries = [
        {
          hostId: HOST_ID,
          label: "e2e-sbx-p1",
          kind: "remote",
          websocketUrl: "wss://sbx.example.com/rpc",
          version: "1.0.0",
          transportDialability: "dialable",
        },
      ];
      mountColdNamedChatOwner(HOST_ID, true);
      taskSandboxTestState.task = {
        kind: "ended",
        ended: {
          name: "e2e-sbx-p1",
          end: {
            state: "destroyed",
            destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      };
      chatHarness.teardown();
      chatHarness.install(access, []);
      const cloneOffer = vi.spyOn(chatCloneModule, "useChatCloneOnHostSwitch");
      onTestFinished(() => cloneOffer.mockRestore());
      const openedOwner = "opened-sandbox-owner";
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: openedOwner });
      await advanceLegendListTime(0);
      await waitFor(() => {
        expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
      });

      expect(
        screen.getAllByText(
          "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.",
        ),
      ).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Clone" })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Details" })).toHaveLength(
        1,
      );
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(screen.queryByText(/Read-only viewer/)).toBeNull();
      expect(cloneOffer).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: HOST_ID,
          sourceOwnerUserId: openedOwner,
        }),
      );
    },
  );

  it("escalates at once when Try again's redial cannot start, because nothing retries a closed store (G2)", async () => {
    poolChatRoutingTestState.authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    // Three refusals from a host that is up bring the buttons early.
    act(() => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        chatHarness.callbacks().onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "SESSION_CLOSED",
            reason: "SESSION_CLOSED: chat session is closing",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
          null,
        );
      }
    });
    const body = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(body.getAttribute("data-arm")).toBe("taking-too-long");
    expect(body.getAttribute("data-error-code")).toBe("SESSION_CLOSED");

    // `retry()` restores `closed` when its stream factory throws, and rethrows.
    __setChatStreamClientFactoryForTests(() => {
      throw new Error("durable wiring failed");
    });
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    act(() => {
      expect(() => handle.store.getState().retryFromUser()).toThrow(
        "durable wiring failed",
      );
    });

    const stalled = screen.getByTestId("chat-tile-pre-content-chat-1");
    expect(stalled.getAttribute("data-arm")).toBe("taking-too-long");
    expect(
      within(stalled).getByText(/^The connection to .+ was lost\.$/),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("chat-tile-pre-content-chat-1-spinner"),
    ).toBeNull();
    expect(
      within(stalled).getByRole("button", { name: "Try again" }),
    ).not.toBeNull();
  });

  it("keeps a cold sidebar-opened chat in one loading state until its first snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installDeferred();

    renderChatTile();

    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });
    expect(
      screen
        .getByTestId("chat-tile-pre-content-chat-1")
        .getAttribute("data-has-handle"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    await waitForChatTileLoaded();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  it("asks for no folder control beside the composer in the assistant task", async () => {
    assistant.task = true;

    renderChatTile();
    await waitForChatTileLoaded();

    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-folderless"),
    ).toBe("true");
  });

  it("does not mount unresolved controls when switching back to a warm chat", async () => {
    const rendered = renderSwitchableChatTile();
    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);

    rendered.setChatVisible(false);
    loadingSurfaceTestState.unresolvedWorkspaceRenderCount = 0;
    rendered.setChatVisible(true);

    await waitForChatTileLoaded();
    expect(chatHarness.streamCreations()).toBe(1);
    expect(loadingSurfaceTestState.unresolvedWorkspaceRenderCount).toBe(0);
    expect(screen.queryByTestId("chat-tile-pre-content-chat-1")).toBeNull();
    expect(
      screen
        .getByTestId("host-workspace-selector")
        .getAttribute("data-binding-resolved"),
    ).toBe("true");
  });

  const queuedBeforeFirstTurn: ChatQueuedItem = {
    kind: "prompt",
    queueItemId: "queue-first",
    messageId: "message-queue-first",
    message: { kind: "user", content: QUEUED_CONTENT, browserAnnotations: [] },
    sender: { type: "user", userId: "owner-1" },
    settings: QUEUED_SETTINGS,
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

  it.each([
    {
      chat: "a blank chat",
      settings: null,
      messages: [],
      queueItems: [],
      sentProfileId: "profile-work",
    },
    {
      chat: "a chat with a transcript",
      settings: null,
      messages: [hostUserMessage()],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a blank chat with its own settings",
      settings: QUEUED_SETTINGS,
      messages: [],
      queueItems: [],
      sentProfileId: null,
    },
    {
      chat: "a chat with a queued prompt",
      settings: null,
      messages: [],
      queueItems: [queuedBeforeFirstTurn],
      sentProfileId: null,
    },
  ])(
    "sends from $chat on a signed-out Terminal login with account $sentProfileId",
    async ({ settings, messages, queueItems, sentProfileId }) => {
      installSignedOutCodexAccounts();

      await openHydratedChat({ settings, messages, queueItems });

      const sent = await sendDraft();
      expect(sent.harnessId).toBe("codex");
      expect(sent.profileId).toBe(sentProfileId);
    },
  );

  it.each(["epic", "global"] as const)(
    "a blank chat takes the picked account over the one in the %s last-run settings, keeping its model and effort",
    async (tier) => {
      installSignedOutCodexAccounts();
      const lastRun: ChatRunSettings = {
        ...QUEUED_SETTINGS,
        reasoningEffort: "high",
        profileId: "profile-work",
      };
      const runSettings = useComposerRunSettingsStore.getState();
      if (tier === "epic") {
        runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
      } else {
        runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
      }
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(HOST_ID, "codex", "profile-home");
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("codex", "profile-home");

      await openHydratedChat(BLANK_CHAT);

      expect(await sendDraft()).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        reasoningEffort: "high",
        profileId: "profile-home",
      });
    },
  );

  it("sends a blank chat with its saved Work account when Terminal is signed in", async () => {
    installResolvedToolbarCatalog();
    composerProvidersTestState.providers = [signedInTerminalCodex()];
    const saved = {
      ...QUEUED_SETTINGS,
      reasoningEffort: "high",
      profileId: "profile-work",
    };
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, saved, 1);

    await openHydratedChat(BLANK_CHAT);

    expect(await sendDraft()).toMatchObject(saved);
  });

  it("an unedited blank chat returns to Terminal when it signs in, saving nothing", async () => {
    installSignedOutCodexAccounts();
    // A model the catalog lists: a healed one is only shown, never saved.
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );

    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    await waitFor(() =>
      expect(
        getFocusedComposerControls()?.catalogSelection.profileId,
      ).toBeNull(),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect((await sendDraft()).profileId).toBeNull();
  });

  it("keeps a mobile blank-chat draft when held image prep retries across a default-account change", async () => {
    installSignedOutCodexAccounts();
    const imageCapableCodexModel = {
      ...modelCatalogRow("codex", "queued-model"),
      metadata: { supportsImages: true },
    };
    replaceCodexModels([imageCapableCodexModel]);
    viewport.mobile = true;
    const read = Promise.withResolvers<ImageBytes | null>();
    draftImageResolverTestState.hash = MOBILE_SEND_IMAGE_HASH;
    draftImageResolverTestState.pending = read.promise;

    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, MOBILE_SEND_IMAGE_DRAFT, null);
    });
    const editor = screen.getByTestId("composer-editor");
    await waitFor(() =>
      expect(editor.textContent).toContain("mobile first draft"),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();
    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() =>
      expect(draftImageResolverTestState.calls).toEqual([
        MOBILE_SEND_IMAGE_HASH,
      ]),
    );
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );

    const revisionBeforeEdit =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.revision ?? 0;
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "edited while bytes load" : "",
      },
    });
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft?.revision).toBeGreaterThan(revisionBeforeEdit);
    });
    const editedDraft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    if (editedDraft === undefined) throw new Error("expected the edited draft");

    harnessCatalogTestState.pendingModelsProfileId = null;
    harnessCatalogTestState.failedModelsProfileId = null;
    replaceCodexModels([imageCapableCodexModel]);
    act(() =>
      composerProvidersTestState.publish([
        signedOutTerminalProvider("codex", [
          "profile-home",
          "profile-work",
          "profile-team",
          "profile-lab",
        ]),
      ]),
    );
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /queued-model/ }),
    ).not.toBeNull();

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    draftImageResolverTestState.pending = null;
    draftImageResolverTestState.bytes = bytes;
    await act(async () => {
      read.resolve(bytes);
      await read.promise;
    });

    await waitFor(() => expect(send.disabled).toBe(false));
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(editedDraft.content);

    fireEvent.click(send);
    await waitFor(() =>
      expect(
        chatHarness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1),
    );
    const sent = chatHarness.sent.find((frame) => frame.kind === "send");
    if (sent?.kind !== "send") throw new Error("expected the second send");
    expect(sent.settings.profileId).toBe("profile-home");
  });

  it("the first edit of a blank chat saves the shown account, which outlasts cleared drafts and a Terminal sign-in", async () => {
    installSignedOutCodexAccounts();
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    const lastRun: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      reasoningEffort: "high",
      profileId: "profile-work",
    };
    const runSettings = useComposerRunSettingsStore.getState();
    runSettings.setGlobalRunSettings(HOST_ID, lastRun, 1);
    runSettings.setEpicRunSettings(EPIC_ID, HOST_ID, lastRun, 1);
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const first = await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }

    // The suite's seeded draft holds text, so an edit pre-starts the runtime.
    act(() => composer.controls.setReasoning("medium"));

    const edited = { reasoningEffort: "medium", profileId: "profile-home" };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject(edited);
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    const recorded = useComposerRunSettingsStore.getState();
    expect(recorded.getGlobalRunSettings(HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    expect(recorded.getEpicRunSettings(EPIC_ID, HOST_ID)?.profileId).toBe(
      "profile-work",
    );
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });
    act(() => composerProvidersTestState.publish([signedInTerminalCodex()]));

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("typing into a blank chat before the account list answers pre-starts once, on the account it then shows", async () => {
    installSignedOutCodexAccounts();
    const accounts = composerProvidersTestState.providers ?? [];
    const workModel = codexModelWithRunOptions(
      "shared-model",
      ["medium", "high"],
      "high",
      ["priority"],
    );
    replaceCodexModels([workModel]);
    const homeModel = codexModelWithRunOptions("shared-model", ["low"], "low", [
      "fast",
    ]);
    // The real query, which this suite's host never answers.
    composerProvidersTestState.providers = null;
    recordNegotiatedHostMethods(HOST_ID, [
      "chat.prestartRuntime",
      "epic.updateChatRunSettings",
    ]);
    useComposerRunSettingsStore.getState().setEpicRunSettings(
      EPIC_ID,
      HOST_ID,
      {
        ...QUEUED_SETTINGS,
        model: "shared-model",
        reasoningEffort: "high",
        serviceTier: "priority",
        profileId: "profile-work",
      },
      1,
    );
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);
    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-work",
      ),
    );
    expect(
      await screen.findByRole("button", { name: /shared-model/ }),
    ).not.toBeNull();
    const editor = screen.getByTestId("composer-editor");

    // The editor reports an edit as the person's only while it is focused.
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });
    expect(editor.textContent).toBe("first words");
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => composer.controls.setReasoning("medium"));
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    await advanceLegendListTime(50);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);

    harnessCatalogTestState.pendingModelsProfileId = "profile-home";
    act(() => composerProvidersTestState.publish([...accounts]));

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    expect(workspaceRpcTestState.prestartSettings).toEqual([]);
    expect(
      screen.getByRole("button", { name: /Select model, profile-home/ }),
    ).not.toBeNull();
    harnessCatalogTestState.pendingModelsProfileId = null;
    replaceCodexModels([homeModel]);
    act(() => composerProvidersTestState.publish([...accounts]));
    const homeSettings = {
      model: "shared-model",
      reasoningEffort: "low",
      serviceTier: null,
      profileId: "profile-home",
    };
    await waitFor(() =>
      expect(workspaceRpcTestState.writtenRunSettings[0]).toMatchObject({
        ...homeSettings,
      }),
    );
    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject(
        homeSettings,
      ),
    );
    expect(await sendDraft()).toMatchObject({
      ...homeSettings,
    });
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("pre-starts with the existing model when the selected account's catalog read failed", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.failedModelsProfileId = "profile-home";
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "profile-home");
    const settings: ChatRunSettings = {
      ...QUEUED_SETTINGS,
      profileId: "profile-home",
    };
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, settings, 1);
    recordNegotiatedHostMethods(HOST_ID, ["chat.prestartRuntime"]);
    useComposerDraftStore.setState({ drafts: {} });
    await openHydratedChat(BLANK_CHAT);

    await waitFor(() =>
      expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
        "profile-home",
      ),
    );
    const editor = screen.getByTestId("composer-editor");
    fireEvent.focus(editor);
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "first words" : ""),
      },
    });

    await waitFor(() =>
      expect(workspaceRpcTestState.prestartSettings.at(-1)).toMatchObject({
        harnessId: "codex",
        model: "queued-model",
        profileId: "profile-home",
      }),
    );
    expect(workspaceRpcTestState.prestartSettings).toHaveLength(1);
  });

  it("a blank chat keeps an explicit local sign-in through an edit and cleared drafts", async () => {
    installSignedOutCodexAccounts();
    harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
      (row) =>
        row.id === "codex"
          ? {
              ...row,
              models: [...row.models, modelCatalogRow("codex", "next-model")],
            }
          : row,
    );
    const first = await openHydratedChat(BLANK_CHAT);
    await pickSignedOutLocalCodexAccount();
    const composer = getFocusedComposerControls();
    if (composer === null) {
      throw new Error("expected focused composer controls");
    }
    act(() => {
      composer.controls.selectModel("codex", "next-model");
      composer.controls.setReasoning("high");
    });
    const edited = {
      model: "next-model",
      reasoningEffort: "high",
      profileId: null,
    };
    await waitFor(() => {
      expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toMatchObject(
        edited,
      );
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    const saved = workspaceRpcTestState.writtenRunSettings.at(-1);
    if (saved === undefined) throw new Error("expected a settings write");
    first.unmount();
    seedTypedDraft();

    await openHydratedChat({ ...BLANK_CHAT, settings: saved });

    expect(await sendDraft()).toMatchObject(edited);
  });

  it("renders host chat content and sends through chat.subscribe", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByText("Host chat content")).not.toBeNull();

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(false);

    fireEvent.click(sendButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("shows team member and former-member names and pictures on chat rows", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    teamDirectoryPeople.set("team-member", {
      displayName: "Team Directory Member",
      avatarUrl: "https://images.example.test/chat-team-member.png",
    });
    teamDirectoryPeople.set("former-member", {
      displayName: "Former Directory Member",
      avatarUrl: "https://images.example.test/chat-former-member.png",
    });

    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "team-member-row",
            { type: "user", userId: "team-member" },
            "Team member chat row",
          ),
          userSenderMessage(
            "former-member-row",
            { type: "user", userId: "former-member" },
            "Former member chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("Team Directory Member")).not.toBeNull();
    expect(await screen.findByText("Former Directory Member")).not.toBeNull();
    await waitFor(() => {
      const pictures = screen
        .getAllByTestId("person-avatar")
        .map((avatar) => avatar.querySelector("img")?.getAttribute("src"));
      expect(pictures).toContain(
        "https://images.example.test/chat-team-member.png",
      );
      expect(pictures).toContain(
        "https://images.example.test/chat-former-member.png",
      );
    });
    expect(screen.queryByText("team-member", { exact: true })).toBeNull();
    expect(screen.queryByText("former-member", { exact: true })).toBeNull();
  });

  it("retains same-viewer sender names on transient failure and hides them on refusal", async () => {
    const queryClient = await renderChatTileWithAccountACollaborator();
    const accountAKey = epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, "owner-1");

    act(() => {
      publishCollaboratorQueryError(
        queryClient,
        "owner-1",
        "E_CLOUD_REQUEST_REFUSED",
      );
    });
    await waitFor(() => {
      expect(queryClient.getQueryState(accountAKey)?.error).toMatchObject({
        code: "E_CLOUD_REQUEST_REFUSED",
      });
      expect(screen.getByText("Grace account A")).not.toBeNull();
    });

    act(() => {
      publishCollaboratorQueryError(queryClient, "owner-1", "FORBIDDEN");
    });
    expect(queryClient.getQueryState(accountAKey)?.error).toMatchObject({
      code: "FORBIDDEN",
    });
    await waitFor(() => {
      expect(screen.queryByText("Grace account A")).toBeNull();
      expect(screen.getByText("sender-collaborator")).not.toBeNull();
    });
  });

  it("switches chat sender names to the new viewer's cached collaborators", async () => {
    const queryClient = await renderChatTileWithAccountACollaborator();
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "owner-2",
          userName: "Second viewer",
          email: "owner-2@example.com",
        },
        contextMetadata: { userId: "owner-2", username: "owner-2" },
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("Grace account A")).toBeNull();
      expect(screen.getByText("sender-collaborator")).not.toBeNull();
    });
    act(() => {
      queryClient.setQueryData(
        epicCollaboratorsQueryKey(HOST_ID, EPIC_ID, "owner-2"),
        collaboratorResponse(
          "Grace account B",
          "https://images.example.test/grace-account-b.png",
        ),
      );
    });
    await screen.findByText("Grace account B");
  });

  it("keeps the viewer at You without a picture and keeps an agent sender's label", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "agent-row",
            {
              type: "agent",
              harnessId: "codex",
              agentId: "codex",
              displayName: "Codex",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            "Agent chat row",
          ),
        ],
        activeTurn: null,
      });
    });

    expect(await screen.findByText("You")).not.toBeNull();
    expect(screen.getByText("Codex")).not.toBeNull();
    expect(screen.queryByTestId("person-avatar")).toBeNull();
  });

  it("shows only the timestamp on a system sender row", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [
          userSenderMessage(
            "viewer-row",
            { type: "user", userId: "owner-1" },
            "Viewer chat row",
          ),
          userSenderMessage(
            "system-row",
            { type: "user", userId: "system" },
            "System status row",
          ),
        ],
        activeTurn: null,
      });
    });

    const systemText = await screen.findByText("System status row");
    const systemRow = systemText.closest('[class~="group/message"]');
    if (!(systemRow instanceof HTMLElement)) {
      throw new Error("expected the system sender row");
    }
    expect(within(systemRow).queryByText("system", { exact: true })).toBeNull();
    expect(within(systemRow).queryByTestId("person-avatar")).toBeNull();
    const stamp = within(systemRow).getByTestId("chat-message-timestamp");
    expect(stamp.closest("span.text-overline")?.textContent).not.toContain(
      " · ",
    );
  });

  it.each([
    ["a personal computer's", { kind: "user", id: "owner-1" } as const],
    [
      "a team computer's",
      { kind: "team", id: "team-1", name: "Team" } as const,
    ],
  ])(
    "draws no Started by strip on %s chat, whoever started it",
    async (_computer, owner) => {
      installHostDirectory([{ ...remoteEntry(HOST_ID, null), owner }]);
      onTestFinished(resetHostConnectionRegistryForTest);
      teamDirectoryPeople.set("u-priya", {
        displayName: "Priya",
        avatarUrl: "https://images.example.test/priya.png",
      });
      renderChatTile();
      await waitForChatTileLoaded();

      for (const starter of ["u-priya", "u-gone", "system", null]) {
        publishChatStarter(starter);

        expect(
          screen.queryByTestId(`chat-started-by-${CHAT_ARTIFACT.id}`),
        ).toBeNull();
        expect(screen.queryByText(/Started by/u)).toBeNull();
      }
    },
  );

  it("keeps a resting copy sendable without serving-host workspace access", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    expect(workspaceSelectorTestState.hostIds).toContain(HOST_ID);
    expect(workspaceSelectorTestState.ownerIds).toContain(CHAT_ARTIFACT.id);
    await waitFor(() => {
      expect(workspaceRpcTestState.methods).toContain(
        "worktree.listBindingsForEpic",
      );
      expect(workspaceRpcTestState.methods).toContain("worktree.getBinding");
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();

    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };
    renderRestingCopy(handle, READ_ON_ITS_HOST);

    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
    });
    expect(screen.queryByTestId("host-workspace-selector")).toBeNull();
    expect(workspaceSelectorTestState.hostIds).toEqual([]);
    expect(workspaceSelectorTestState.ownerIds).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    expect(workspaceRpcTestState.methods).not.toContain("worktree.getBinding");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    fireEvent.click(sendButton);

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it("closes a resting copy's composer, read from the pool, while its chat is being updated on its own host", async () => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null || epic === null) {
      throw new Error("expected the live chat and task sessions");
    }
    liveTile.unmount();
    sandboxCatalogueTestState.catalogue = {
      providers: [],
      offeredAgents: ["codex"],
    };
    publishChatStarter(null);
    act(() => {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "historical", historical: { state: "updating" } },
        accessVerdict: { kind: "refused", code: "updating" },
        publication: {
          kind: "owed",
          reason: "unlabelled-in-cloud",
          disposition: "retryable",
        },
      });
    });

    renderRestingCopy(handle, {
      tabHostId: POOL_HOST_ID,
      ownerHostId: HOST_ID,
    });

    expect(
      await screen.findByText(
        "This bot is read-only until its update finishes.",
      ),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  /** A chat that changed `src/a.ts`, its live tile gone, with a tab to open into. */
  async function chatWithChangedFile(tabId: string) {
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage()],
        accumulatedFileChanges: [
          {
            filePath: "src/a.ts",
            operation: "edit",
            diffSource: "snapshot",
            beforeContent: "const a = 1;\n",
            afterContent: "const a = 2;\n",
            reason: "snapshot",
            undoable: true,
            artifact: null,
          },
        ],
        activeTurn: null,
      });
    });
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();
    useEpicCanvasStore.getState().openEpicTabWithId(tabId, EPIC_ID, "Task");
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState(tabId);
    });
    return handle;
  }

  function openedSnapshotDiffs(tabId: string) {
    return Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    ).filter((node) => node?.type === "snapshot-diff");
  }

  it("opens a resting copy's diff, read from the pool, keeping the host its chat lives on", async () => {
    const tabId = "tab-resting-copy-test";
    const handle = await chatWithChangedFile(tabId);

    renderRestingCopy(handle, {
      tabHostId: POOL_HOST_ID,
      ownerHostId: HOST_ID,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Review all changes" }),
    );

    expect(openedSnapshotDiffs(tabId)).toMatchObject([
      { hostId: POOL_HOST_ID, chatHostId: HOST_ID },
    ]);
  });

  it.each([
    { control: "changed file", name: "src/a.ts" },
    { control: "Review all", name: "Review all changes" },
  ])(
    "drags a resting copy's $control as the tile a click on it opens",
    async ({ name }) => {
      const tabId = "tab-resting-copy-test";
      const handle = await chatWithChangedFile(tabId);
      const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
      render(
        <DragSurface onDrag={onDrag}>
          {restingCopyTestTree(handle, {
            tabHostId: POOL_HOST_ID,
            ownerHostId: HOST_ID,
          })}
        </DragSurface>,
      );
      fireEvent.click(await screen.findByTestId("accumulated-changes-summary"));
      const control = screen.getByRole("button", { name });

      dragWithMouse(control, document.body);
      fireEvent.click(control);

      const opened = openedSnapshotDiffs(tabId);
      expect(opened).toMatchObject([
        { hostId: POOL_HOST_ID, chatHostId: HOST_ID },
      ]);
      // Opening mints the tab's own instance id, so only that may differ.
      const anyInstanceId: unknown = expect.any(String);
      expect(onDrag.mock.calls).toEqual([
        [
          {
            kind: DIFF_TILE_DND_TYPE,
            epicId: EPIC_ID,
            viewTabId: tabId,
            tile: { ...opened[0], instanceId: anyInstanceId },
          },
        ],
      ]);
    },
  );

  it.each([
    { role: "owner", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "suspended" },
    { role: "viewer", ownsChat: true, rest: "stopped" },
    { role: "viewer", ownsChat: false, rest: "suspended" },
  ] as const)(
    "keeps the resting tile sendable only for the owner and limits sandbox actions for viewers ($role, owns chat: $ownsChat, $rest)",
    async ({ role, ownsChat, rest }) => {
      // The cards are rows of the transcript, which a task's top-level chat
      // draws in Detailed view (the shared cleanup switches it off).
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      if (!ownsChat) {
        useAuthStore.setState({
          profile: {
            userId: "guest",
            userName: "Guest",
            email: "guest@example.com",
          },
          contextMetadata: { userId: "guest", username: "Guest" },
        });
      }
      chatHarness.teardown();
      chatHarness.install(role, []);
      // The card and the dock row offer a sandbox's actions only once the
      // viewer's own list read has answered.
      poolChatRoutingTestState.directoryEnabled = true;
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [] },
      });
      onTestFinished(() => {
        listSandboxes.mockReset();
      });
      const madeByAgent = sandboxSummaryFixture({
        id: "box-made",
        hostId: "box-made-host",
        displayName: "box-made",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      });
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        }),
        madeByAgent,
      ];
      sandboxCatalogueTestState.catalogue = {
        providers: [],
      };
      renderChatTile();
      await waitForChatTileLoaded();

      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state: rest,
        }),
        madeByAgent,
      ];
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: role,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(["box-made"]),
          ],
          activeTurn: null,
        });
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });

      await waitFor(() => {
        expect(
          screen.getAllByText(/resting-box is (suspended|stopped)/),
        ).toHaveLength(1);
      });
      // Only a tile with a message box says what typing does.
      expect(document.body.textContent.includes("when you type")).toBe(
        ownsChat,
      );
      if (ownsChat) {
        expect(document.body.textContent).toContain(
          rest === "suspended"
            ? "resting-box is suspended · resumes when you type"
            : "resting-box is stopped · starts from a cold boot when you type",
        );
      }
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(document.body.textContent).not.toContain(
        "No sandbox is running this agent",
      );
      expect(document.body.textContent).not.toContain("is offline");
      const offered =
        role === "owner"
          ? ["View usage for box-made", "Actions for box-made"]
          : ["View usage for box-made"];
      await expandDockSandboxes();
      await expandSandboxLine();
      await waitFor(() => {
        for (const surface of ["sandbox-tile", "chat-sandboxes-row"]) {
          expect(
            within(screen.getByTestId(surface))
              .getAllByRole("button")
              .map((button) => button.getAttribute("aria-label")),
          ).toEqual(offered);
        }
      });
      if (ownsChat) {
        expect(document.body.textContent).not.toContain("Read-only viewer");
        const send = screen.getByRole("button", { name: "Send" });
        if (!(send instanceof HTMLButtonElement)) {
          throw new Error("expected send button");
        }
        expect(send.disabled).toBe(false);
        onTestFinished(() => {
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
        });
        fireEvent.click(send);
        const pending = Object.values(
          usePendingSandboxSendStore.getState().sends,
        );
        expect(pending).toHaveLength(1);
        expect(pending[0]?.request).toMatchObject({
          kind: "message",
          chatId: CHAT_ARTIFACT.id,
          hostId: HOST_ID,
        });
        expect(chatHarness.sent).toHaveLength(0);
      } else {
        expect(screen.getByText("Read-only viewer.")).not.toBeNull();
        expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      }
    },
  );

  describe("over a sleeping sandbox the chat's creator sends from", () => {
    const CHAT_SENDS = () =>
      Object.values(usePendingSandboxSendStore.getState().sends);

    afterEach(() => {
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
    });

    /** The live tile with `messages`, awake; `fallAsleep` puts its sandbox to sleep. */
    async function liveTile(
      messages: ReadonlyArray<Message>,
      ownsChat: boolean,
    ) {
      if (!ownsChat) {
        useAuthStore.setState({
          profile: {
            userId: "guest",
            userName: "Guest",
            email: "guest@example.com",
          },
          contextMetadata: { userId: "guest", username: "Guest" },
        });
        chatHarness.teardown();
        chatHarness.install("viewer", []);
      }
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      const box = (state: "awake" | "suspended") => [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          displayName: "resting-box",
          environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
          state,
        }),
      ];
      taskSandboxTestState.sandboxes = box("awake");
      renderChatTile();
      await waitForChatTileLoaded();
      const show = () => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: ownsChat ? "owner" : "viewer",
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages,
            activeTurn: null,
          });
        });
      };
      show();
      await settleLegendList();
      return {
        /** The sandbox is up again and the chat's own stream is back. */
        wake: async () => {
          taskSandboxTestState.sandboxes = box("awake");
          act(() => {
            chatHarness
              .callbacks()
              .onConnectionStatus("open", null, null, null);
            show();
          });
          await settleLegendList();
        },
        fallAsleep: async () => {
          taskSandboxTestState.sandboxes = box("suspended");
          act(() => {
            show();
            chatHarness
              .callbacks()
              .onConnectionStatus("reconnecting", null, null, null);
          });
          await waitFor(() =>
            expect(document.body.textContent).toContain(
              "resting-box is suspended",
            ),
          );
        },
      };
    }

    function offer(label: string): HTMLButtonElement {
      const button =
        label === "Implement"
          ? screen.getByRole("button", { name: "Implement" })
          : getButtonContainingText(label);
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected a button");
      }
      return button;
    }

    it("moves the chat by a pick in its message box, or by Change host under it", async () => {
      openMovedChatTab({
        tabId: CHAT_TILE_TAB_ID,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
      const tile = await liveTile([hostUserMessage()], true);
      await tile.fallAsleep();
      onTestFinished(() => {
        closeChangeHost(CHAT_TILE_TAB_ID);
        useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
      });

      await waitFor(() =>
        expect(workspaceSelectorTestState.moveToHost).not.toBeNull(),
      );
      act(() => workspaceSelectorTestState.moveToHost?.("host-next"));
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID],
      ).toMatchObject({
        chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
        pickedHostId: "host-next",
      });
      act(() => closeChangeHost(CHAT_TILE_TAB_ID));

      fireEvent.click(screen.getByRole("button", { name: "Change host" }));
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID],
      ).toMatchObject({
        chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
        pickedHostId: null,
      });
    });

    it("offers neither to someone who can't move the chat", async () => {
      const tile = await liveTile([hostUserMessage()], false);
      const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (epic === null) throw new Error("expected the task session");
      act(() => {
        epic.store.setState(({ chats }) => ({
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [CHAT_ARTIFACT.id]: {
                ...chats.byId[CHAT_ARTIFACT.id],
                ownedByViewer: false,
              },
            },
          },
        }));
      });
      workspaceSelectorTestState.moveToHost = null;
      await tile.fallAsleep();

      expect(workspaceSelectorTestState.moveToHost).toBeNull();
      expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
    });

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])("holds $offered as a sent message, once", async ({ label, plan }) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [
          hostUserMessage(),
          plan ? planAssistantMessage() : nextStepsAssistantMessage(),
        ],
        true,
      );
      await tile.fallAsleep();

      await waitFor(() => expect(offer(label).disabled).toBe(false));
      const button = offer(label);
      fireEvent.click(button);
      fireEvent.click(button);

      expect(CHAT_SENDS()).toHaveLength(1);
      expect(CHAT_SENDS()[0]?.request).toMatchObject({
        kind: "message",
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
      expect(chatHarness.sent).toHaveLength(0);
    });

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])(
      "starts the sandbox for $offered with a folder change staged, and holds nothing",
      async ({ label, plan }) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const tile = await liveTile(
          [
            hostUserMessage(),
            plan ? planAssistantMessage() : nextStepsAssistantMessage(),
          ],
          true,
        );
        stageChatWorktreeDraft("/wt/a");
        await tile.fallAsleep();
        await waitFor(() => expect(offer(label).disabled).toBe(false));
        vi.mocked(startSandboxWake).mockClear();
        vi.mocked(startSandboxWake).mockResolvedValueOnce(null);

        fireEvent.click(offer(label));

        expect(
          vi
            .mocked(startSandboxWake)
            .mock.calls.map((call) => [call[2], call[3]]),
        ).toEqual([[HOST_ID, "send"]]);
        expect(CHAT_SENDS()).toHaveLength(0);
        expect(chatHarness.sent).toHaveLength(0);
      },
    );

    it.each([
      {
        offered: "a next step",
        label: "/implementation-validation all",
        plan: false,
      },
      { offered: "a plan's Implement", label: "Implement", plan: true },
    ])(
      "offers $offered to nobody who may not send there",
      async ({ label, plan }) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const tile = await liveTile(
          [
            hostUserMessage(),
            plan ? planAssistantMessage() : nextStepsAssistantMessage(),
          ],
          false,
        );
        await tile.fallAsleep();

        const button = offer(label);
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
        expect(CHAT_SENDS()).toHaveLength(0);
      },
    );

    it("offers no reaction while it sleeps", async () => {
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR },
          ],
        ]),
      );
      onTestFinished(resetNegotiatedStreamVersions);
      const tile = await liveTile([opening(), botSend()], true);
      expect(screen.getByRole("button", { name: "React" })).toBeTruthy();

      await tile.fallAsleep();

      expect(screen.queryByRole("button", { name: "React" })).toBeNull();
    });

    it("holds a setup card's ask with its log on this device, and asks no computer for it", async () => {
      installFreshIndexedDb();
      const askForFiles = vi.fn(() =>
        Promise.resolve({ missing: [], unread: [] }),
      );
      workspaceRpcTestState.answerFindFiles = askForFiles;
      onTestFinished(() => {
        workspaceRpcTestState.answerFindFiles = null;
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();

      fireEvent.click(getButtonContainingText("Ask with a file"));

      await expect(setupAsk.answer).resolves.toBe(true);
      expect(CHAT_SENDS()).toHaveLength(1);
      expect(
        messageFiles(CHAT_SENDS()[0].content).map(({ hash }) => hash),
      ).toEqual([SETUP_BUILD_LOG.hash]);
      expect(await readDeviceFile(SETUP_BUILD_LOG.hash)).toEqual(
        SETUP_BUILD_LOG_BYTES,
      );
      expect(askForFiles).not.toHaveBeenCalled();
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("says so when it does not hold a setup card's ask, as the chat holds a message already", async () => {
      installFreshIndexedDb();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();
      const ask = getButtonContainingText("Ask with a file");
      fireEvent.click(ask);
      const first = setupAsk.answer;
      fireEvent.click(ask);
      const toastsBefore = toastTexts().length;

      await expect(first).resolves.toBe(true);
      await expect(setupAsk.answer).resolves.toBe(false);
      expect(CHAT_SENDS()).toHaveLength(1);
      expect(toastTexts().slice(toastsBefore)).toEqual([
        "Message not sent. Try again.",
      ]);
    });

    it("holds no setup card's ask once the sign-in it was pressed under ended", async () => {
      installFreshIndexedDb();
      writePressTestState.takesSignIn = true;
      const { signInCurrent } = poolComposerActionsTestState.auth;
      signInCurrent.mockReturnValue(true);
      onTestFinished(() => {
        writePressTestState.takesSignIn = false;
        signInCurrent.mockReset();
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await liveTile(
        [hostUserMessage(), setupProposalAssistantMessage()],
        true,
      );
      await tile.fallAsleep();
      fireEvent.click(getButtonContainingText("Ask with a file"));
      signInCurrent.mockReturnValue(false);

      await expect(setupAsk.answer).resolves.toBe(false);
      expect(CHAT_SENDS()).toHaveLength(0);
    });

    it("starts the sandbox for a Send with a folder change staged, and sends the text once from the next press", async () => {
      const text: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "move to the other folder" }],
          },
        ],
      };
      useComposerDraftStore.getState().setSnapshot(CHAT_ADDRESS, text, null);
      const tile = await liveTile([hostUserMessage()], true);
      stageChatWorktreeDraft("/wt/a");
      await tile.fallAsleep();
      vi.mocked(startSandboxWake).mockClear();
      vi.mocked(startSandboxWake).mockResolvedValueOnce(null);
      const send = await screen.findByRole("button", { name: "Send" });
      await waitFor(() => expect(send).toHaveProperty("disabled", false));

      fireEvent.click(send);

      expect(
        vi
          .mocked(startSandboxWake)
          .mock.calls.map((call) => [call[2], call[3]]),
      ).toEqual([[HOST_ID, "send"]]);
      expect(CHAT_SENDS()).toHaveLength(0);
      expect(chatHarness.sent).toHaveLength(0);
      expect(
        JSON.stringify(readComposerDraftSnapshot(CHAT_ADDRESS).content),
      ).toContain("move to the other folder");

      await tile.wake();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await settleLegendList();

      expect(chatHarness.sent).toHaveLength(1);
      expect(chatHarness.sent[0]).toMatchObject({
        kind: "send",
        worktreeIntent: { entries: [{ worktreePath: "/wt/a" }] },
      });
      expect(JSON.stringify(chatHarness.sent)).toContain(
        "move to the other folder",
      );
      expect(CHAT_SENDS()).toHaveLength(0);
    });

    it.each([
      { asks: "/btw", fileNames: [] },
      { asks: "/btw with a file", fileNames: ["a.csv"] },
    ])(
      "starts it for $asks and keeps the question in the box",
      async ({ fileNames }) => {
        const files = await Promise.all(fileNames.map(deviceFile));
        const askForFiles = vi.fn(() =>
          Promise.resolve({ missing: [], unread: [] }),
        );
        workspaceRpcTestState.answerFindFiles = askForFiles;
        onTestFinished(() => {
          workspaceRpcTestState.answerFindFiles = null;
        });
        const question: JsonContent = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "/btw why is it slow?" }],
            },
            ...(docOfDeviceFiles(files).content ?? []),
          ],
        };
        useComposerDraftStore
          .getState()
          .setSnapshot(CHAT_ADDRESS, question, null);
        const tile = await liveTile([hostUserMessage()], true);
        await tile.fallAsleep();
        vi.mocked(startSandboxWake).mockClear();
        vi.mocked(startSandboxWake).mockResolvedValueOnce(null);
        const send = await screen.findByRole("button", { name: "Send" });
        await waitFor(() => expect(send).toHaveProperty("disabled", false));
        fireEvent.click(send);

        await waitFor(() =>
          expect(
            vi
              .mocked(startSandboxWake)
              .mock.calls.map((call) => [call[2], call[3]]),
          ).toEqual([[HOST_ID, "send"]]),
        );
        expect(CHAT_SENDS()).toHaveLength(0);
        expect(chatHarness.sent).toHaveLength(0);
        expect(
          JSON.stringify(readComposerDraftSnapshot(CHAT_ADDRESS).content),
        ).toContain("/btw why is it slow?");
        expect(askForFiles).not.toHaveBeenCalled();
      },
    );
  });

  it("offers usage on created sandboxes to owners and viewers, with lifecycle menus only for owners", async () => {
    // The cards are rows of the transcript, which a task's top-level chat
    // draws in Detailed view (the shared cleanup switches it off).
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // The binding carries the sandbox verbs a Suspend is sent through. Its list
    // read has to answer, or a row reads as kept from before a failed one.
    poolChatRoutingTestState.directoryEnabled = true;
    const { listSandboxes, runSandboxVerb } = poolComposerActionsTestState.auth;
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    runSandboxVerb.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    // A failure's Details is drawn only while Settings can open.
    setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
    onTestFinished(() => {
      setSystemTabModalApi(null);
      listSandboxes.mockReset();
      runSandboxVerb.mockReset();
    });
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    const states = ["awake", "suspended", "stopped", "failed"] as const;
    taskSandboxTestState.sandboxes = states.map((state) =>
      sandboxSummaryFixture({
        id: `box-${state}`,
        displayName: `box-${state}`,
        state,
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      }),
    );
    const snapshotFor = (access: "owner" | "viewer"): void => {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(states.map((s) => `box-${s}`)),
          ],
          activeTurn: null,
        });
      });
    };
    const actionsOn = (testId: string): string[][] =>
      screen.getAllByTestId(testId).map((surface) =>
        within(surface)
          .queryAllByRole("button")
          .map(
            (button) => button.getAttribute("aria-label") ?? button.textContent,
          ),
      );
    type Offered = Record<(typeof states)[number], string[]>;
    const ownerActions: Offered = {
      awake: ["View usage for box-awake", "Actions for box-awake"],
      suspended: ["View usage for box-suspended", "Actions for box-suspended"],
      stopped: ["View usage for box-stopped", "Actions for box-stopped"],
      failed: ["View usage for box-failed", "Actions for box-failed"],
    };
    /** The cards come in call order; the dock's rows, made together, by id. */
    const expectOffered = (offered: Offered): void => {
      expect(actionsOn("sandbox-tile")).toEqual(
        states.map((state) => offered[state]),
      );
      expect(actionsOn("chat-sandboxes-row")).toEqual(
        states.toSorted().map((state) => offered[state]),
      );
    };
    const pressSuspend = async (): Promise<void> => {
      const [awakeCard] = screen.getAllByTestId("sandbox-tile");
      fireEvent.pointerDown(
        within(awakeCard).getByRole("button", {
          name: "Actions for box-awake",
        }),
        { button: 0 },
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
      await screen.findByTestId("sandbox-confirm-suspend");
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitForChatTileLoaded();
    snapshotFor("owner");
    await expandDockSandboxes();
    await expandSandboxLine();
    await waitFor(() => expectOffered(ownerActions));

    // A Suspend that fails leaves the owner its Retry and Details.
    await pressSuspend();
    fireEvent.click(
      within(screen.getByTestId("sandbox-confirm-suspend")).getByRole(
        "button",
        { name: "Suspend" },
      ),
    );
    const suspendFailed: Offered = {
      ...ownerActions,
      awake: [...ownerActions.awake, "Retry", "Details"],
    };
    await waitFor(() => expectOffered(suspendFailed));

    // The failure stays once the row is no longer awake, as in Settings.
    const listed = taskSandboxTestState.sandboxes;
    const listAnswers = async (rows: SandboxSummary[]): Promise<void> => {
      taskSandboxTestState.sandboxes = rows;
      await act(() =>
        queryClient.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
      );
    };
    await listAnswers(
      listed.map((row) =>
        row.id === "box-awake" ? { ...row, state: "suspended" } : row,
      ),
    );
    await waitFor(() =>
      expectOffered({
        ...ownerActions,
        awake: [
          "View usage for box-awake",
          "Actions for box-awake",
          "Retry",
          "Details",
        ],
      }),
    );
    const [suspendedCard] = screen.getAllByTestId("sandbox-tile");
    fireEvent.pointerDown(
      within(suspendedCard).getByRole("button", {
        name: "Actions for box-awake",
      }),
      { button: 0 },
    );
    expect(
      await screen.findByRole("menuitem", { name: "Resume" }),
    ).toBeDefined();
    fireEvent.keyDown(document, { key: "Escape" });
    await listAnswers(listed);
    await waitFor(() => expectOffered(suspendFailed));

    // An acting owner on a refused(agent) chat keeps sandbox lifecycle menus.
    act(() => {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "agent" },
        accessVerdict: { kind: "refused", code: "agent" },
        publication: { kind: "published" },
      });
    });
    await waitFor(() => expectOffered(suspendFailed));

    // The confirmation open and the failure showing, the access turns viewer.
    await pressSuspend();
    snapshotFor("viewer");
    await waitFor(() => {
      expect(screen.queryByTestId("sandbox-confirm-suspend")).toBeNull();
      expectOffered({
        awake: ["View usage for box-awake"],
        suspended: ["View usage for box-suspended"],
        stopped: ["View usage for box-stopped"],
        failed: ["View usage for box-failed"],
      });
    });
  });

  it("keeps created sandbox surfaces read-only until the host answers, retains lifecycle menus through reconnect and mid-stream unavailable verdicts, and removes them on ownership refusal", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    poolChatRoutingTestState.directoryEnabled = true;
    const { listSandboxes } = poolComposerActionsTestState.auth;
    listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    onTestFinished(() => {
      listSandboxes.mockReset();
    });
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        id: "box-1",
        displayName: "box-1",
        state: "awake",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        createdByAgentId: CHAT_ARTIFACT.id,
        createdByTaskId: EPIC_ID,
      }),
    ];
    chatHarness.teardown();
    chatHarness.installDeferred();

    const emitSandboxSnapshot = (
      access: "owner" | "viewer",
      canAct: boolean,
      accessVerdict: ChatAccessVerdict,
    ): void => {
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access,
          canAct,
          accessVerdict,
          queueItems: [],
          settings: null,
          messages: [
            hostUserMessage(),
            sandboxCreateAssistantMessage(["box-1"]),
          ],
          activeTurn: null,
        });
      });
    };
    const changeAccess = (accessVerdict: ChatAccessVerdict): void => {
      act(() => {
        chatHarness.callbacks().onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "bot" },
          accessVerdict,
          publication: { kind: "published" },
        });
      });
    };
    const buttonsOn = (testId: string): string[] =>
      within(screen.getByTestId(testId))
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        );
    const expectSurfaces = (actions: ReadonlyArray<string>): void => {
      expect(buttonsOn("sandbox-tile")).toEqual(actions);
      expect(buttonsOn("chat-sandboxes-row")).toEqual(actions);
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitFor(() => {
      expect(chatHarness.streamCreations()).toBe(1);
    });

    emitSandboxSnapshot("owner", false, { kind: "pending" });
    await waitForChatTileLoaded();
    await expandDockSandboxes();
    await expandSandboxLine();
    await waitFor(() => expectSurfaces(["View usage for box-1"]));

    changeAccess({ kind: "allowed" });
    await waitFor(() =>
      expectSurfaces(["View usage for box-1", "Actions for box-1"]),
    );

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    emitSandboxSnapshot("owner", false, { kind: "pending" });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    changeAccess({ kind: "unavailable", reason: "task-role-unconfirmed" });
    expectSurfaces(["View usage for box-1", "Actions for box-1"]);

    changeAccess({ kind: "refused", code: "not-owner" });
    await waitFor(() => expectSurfaces(["View usage for box-1"]));
  });

  it("keeps an unconfirmed send and its delivery check beside a resting sandbox footer", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };
    renderChatTile();
    await waitForChatTileLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected the live chat handle");
    // The deadline's local fact belongs to a real dispatched, unanswered send.
    act(() =>
      handle.store.setState({
        unconfirmedSendActionIds: new Set([frame.clientActionId]),
      }),
    );

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );

    await waitFor(() =>
      expect(
        screen.getAllByText(/resting-box is suspended · resumes when you type/),
      ).toHaveLength(1),
    );
    expect(
      screen.getByTestId("chat-composer-delivery-unconfirmed").textContent,
    ).toContain("Delivery not confirmed");
    expect(screen.getByRole("button", { name: "Check delivery" })).toBeTruthy();
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
  });

  it("lets a sandbox state explain a dead lease before the first snapshot, even while the directory says reachable", async () => {
    taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "stopping-box",
        kind: "remote",
        websocketUrl: "wss://sbx.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
      }),
    ];
    mountColdNamedChatOwner(HOST_ID, true);
    chatHarness.teardown();
    chatHarness.installDeferred();
    renderChatTile();
    await advanceLegendListTime(0);

    expect(
      screen.getAllByText("stopping-box is running, but Traycer can’t connect"),
    ).toHaveLength(1);
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();

    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "stopping-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "stopped",
      }),
    ];
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    await waitFor(() => {
      expect(screen.getAllByText(/stopping-box is stopped/)).toHaveLength(1);
    });
    expect(document.body.textContent).not.toContain("when you type");
    expect(document.body.textContent).not.toContain("is offline");
    expect(screen.queryByText(/isn't available/)).toBeNull();
  });

  it("offers Change host and Details, and no wake, over a resting sandbox while the person's own environment is not known", async () => {
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "resting-box",
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        state: "suspended",
      }),
    ];
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });

    await waitFor(() => {
      expect(document.body.textContent).toContain("resting-box is suspended");
    });
    expect(document.body.textContent).not.toContain("when you type");
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request?.sandboxId).toBe(
      taskSandboxTestState.sandboxes[0].id,
    );
  });

  it("keeps an ordinary host's reconnect status when the sandbox carrier is absent", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(
      screen.getByTestId("chat-composer-reconnecting").textContent,
    ).toContain("Reconnecting to the host — sending is paused");
  });

  it("sends from a resting chat's live tile whose host can't answer for its workspace folders", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    liveTile.unmount();
    sandboxCatalogueTestState.catalogue = {
      providers: [],
    };

    renderServedAtRest(handle);

    // A hint leaves the button focusable and marks it `aria-disabled` instead.
    await waitFor(() => {
      const button = screen.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("expected send button");
      }
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });
    expect(workspaceRpcTestState.methods).not.toContain(
      "worktree.listBindingsForEpic",
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toMatchObject({
      kind: "message",
      chatId: CHAT_ARTIFACT.id,
      hostId: RESTING_COPY_SANDBOX.sandbox.hostId,
    });
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.getState().clearAll();
  });

  it("never says a published copy is reconnecting: its stream is closed for good, not down", async () => {
    renderRestingCopy(
      createPublishedChatSessionHandle({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        ownerUserId: "owner-1",
        title: CHAT_ARTIFACT.name,
        createdAt: 1,
        updatedAt: 1,
        conversion: convertReplicaChat([], []),
      }),
      READ_ON_ITS_HOST,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    });
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen.queryByText("Reconnecting to the host — sending is paused"),
    ).toBeNull();
  });

  it("heads another person's published copy with no thread header when a thread of the task has its chat id", async () => {
    const handle = createPublishedChatSessionHandle({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "someone-else",
      title: CHAT_ARTIFACT.name,
      createdAt: 1,
      updatedAt: 1,
      conversion: convertReplicaChat([], []),
    });
    act(() => {
      handle.store.setState({
        access: { role: "owner", ownerUserId: "someone-else", canAct: false },
        worktreeBinding: null,
        missingWorktreePaths: ["/Users/test/project"],
      });
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <ChatTileSessionView
          handle={handle}
          node={CHAT_ARTIFACT}
          viewTabId="tab-copy-thread-test"
          tileId="pane-copy-thread-test"
          isActive
          currentEpicId={EPIC_ID}
          ownerHostId={HOST_ID}
          ownerUserId="someone-else"
          restingSandbox={RESTING_COPY_SANDBOX}
          sandboxLine={null}
          readOnlyNotice={null}
          isLiveSession={false}
          preContent={null}
        />,
        HOST_ID,
      ),
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    });
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (epic === null) throw new Error("expected the task session");
    // The task's own thread, by the same chat id and on the same computer.
    const thread = chatProjection(CHAT_ARTIFACT.id, {
      hostId: HOST_ID,
      userId: "owner-1",
      chatKind: "thread",
      threadOf: "bot-of-the-thread",
    });
    act(() => {
      epic.store.setState({
        chats: { allIds: [thread.id], byId: { [thread.id]: thread } },
      });
    });

    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });

  it("sends no pick made over a resting copy while live settings persist", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    const liveTile = renderChatTile();
    await waitForChatTileLoaded();

    const liveComposer = getFocusedComposerControls();
    if (liveComposer === null) {
      throw new Error("expected live composer controls");
    }
    act(() => liveComposer.controls.setPermission("supervised"));
    await waitFor(() => {
      expect(workspaceRpcTestState.settingsWrites).toContainEqual({
        hostId: HOST_ID,
        chatId: CHAT_ARTIFACT.id,
      });
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected the live chat session handle");
    }
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "supervised",
    });
    await waitFor(() => expect(__chainCountForTests()).toBe(0));
    liveTile.unmount();

    renderRestingCopy(handle, READ_ON_ITS_HOST);

    await waitFor(() => expect(getFocusedComposerControls()).not.toBeNull());

    const copyComposer = getFocusedComposerControls();
    if (copyComposer === null) {
      throw new Error("expected resting-copy composer controls");
    }
    act(() => copyComposer.controls.setPermission("auto_accept_edits"));
    expect(queryButtonByAriaLabel("Auto-accept edits")).not.toBeNull();
    expect(handle.store.getState().currentComposerSettings).toMatchObject({
      permissionMode: "supervised",
    });
    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toMatchObject({ permissionMode: "auto_accept_edits" });
    expect(__chainCountForTests()).toBe(0);
    expect(workspaceRpcTestState.settingsWrites).toEqual([]);
    expect(workspaceRpcTestState.methods).not.toContain(
      "epic.updateChatRunSettings",
    );
  });

  it("uses the composer send button as the running turn stop control", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.queryByText("Assistant turn")).toBeNull();
    // A bot's conversation says its turn is running on the working line above
    // the message box, whose verb and timer move, so its test id is asserted.
    expect(screen.getByTestId("courier-working-status")).not.toBeNull();

    const stopButton = screen.getByRole("button", { name: "Stop" });
    expect(stopButton).toBe(screen.getByTestId("chat-stop-button"));
    fireEvent.click(stopButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "stop") throw new Error("expected stop frame");
    expect(frame.turnId).toBe("turn-1");
  });

  it("draws a new task's Stop live and inert until the chat's own snapshot is in, then stops through the chat", async () => {
    registerInitialChatHandoff({
      hostId: HOST_ID,
      userId: "owner-1",
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      content: INITIAL_HANDOFF_CONTENT,
      settings: INITIAL_HANDOFF_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-test",
      clientActionId: "cai-test",
      createdAt: 1,
    });
    renderChatTile();

    const opening = await screen.findByTestId("chat-stop-button");
    expect(opening.hasAttribute("disabled")).toBe(false);
    expect(opening.closest("[inert]")).not.toBeNull();
    fireEvent.click(opening);
    expect(chatHarness.sent.filter((frame) => frame.kind === "stop")).toEqual(
      [],
    );

    await waitForChatTileLoaded();
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });
    const live = screen.getByTestId("chat-stop-button");
    expect(live.closest("[inert]")).toBeNull();
    fireEvent.click(live);

    expect(
      chatHarness.sent.filter((frame) => frame.kind === "stop"),
    ).toHaveLength(1);
  });

  it("names the step the running turn is in on a bot's working line, from the turn's own blocks", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), runningBashAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("courier-working-status").textContent).toBe(
        "Running a command",
      );
    });
  });

  it("draws the working row, not a 'Setting up' status, under an opening prompt the host is still preparing", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        delivery: {
          messageId: "message-1",
          revision: 1,
          state: { phase: "preparing" },
          worktreeIntent: null,
        },
      });
    });
    // Nothing else is on screen yet, so the row carries the wait itself.
    expect(screen.getByText(/ - Setting up$/)).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "haiku",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    expect(screen.getByTestId("assistant-run-indicator")).not.toBeNull();
    expect(screen.queryByText(/ - Setting up$/)).toBeNull();
  });

  describe("the workspace selector's owner-active guard", () => {
    function sendFromComposer(): void {
      const sendButton = screen.getByRole("button", { name: "Send" });
      fireEvent.click(sendButton);
    }

    it("is idle on an idle chat", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });

    it("reports a turn from Enter, before any host frame answers the send", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      sendFromComposer();

      expect(chatHarness.sent).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(true);
    });

    describe("a docked send the host queues", () => {
      async function mountDocked() {
        renderChatTile();
        await waitForChatTileLoaded();
        act(() => {
          chatHarness.callbacks().onTurnStateChanged({
            kind: "turnStateChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            runStatus: "idle",
            activeTurn: null,
            turnInProgress: false,
            sendWouldQueue: true,
          });
        });
        const handle = __getChatSessionRegistryForTests().peek(
          EPIC_ID,
          CHAT_ARTIFACT.id,
          HOST_ID,
        );
        if (handle === null) throw new Error("expected chat session handle");
        act(() => {
          handle.store.getState().sendMessage({
            content: sendable(PENDING_DRAFT_CONTENT),
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
        const frame = chatHarness.sent.at(-1);
        if (frame === undefined || frame.kind !== "send") {
          throw new Error("expected a send frame");
        }
        const item: ChatQueuedItem = {
          kind: "prompt",
          queueItemId: `queue-${frame.messageId}`,
          messageId: frame.messageId,
          message: {
            kind: "user",
            content: PENDING_DRAFT_CONTENT,
            browserAnnotations: [],
          },
          sender: frame.sender,
          settings: frame.settings,
          accountContext: frame.accountContext,
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        };
        const emitQueue = (items: ReadonlyArray<ChatQueuedItem>): void => {
          act(() => {
            chatHarness.callbacks().onQueueChanged({
              kind: "queueChanged",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              queue: { status: "running", items: [...items] },
            });
          });
        };
        return { handle, item, emitQueue };
      }

      it("stays owner-active while only the draining carry holds the prompt, with no turn named", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        emitQueue([]);
        const state = handle.store.getState();
        expect(state.drainingQueueItems?.length).toBe(1);
        expect(state.queue.items).toEqual([]);
        expect(state.runStatus).toBe("idle");
        expect(state.pendingTurn).toBeNull();
        expect(state.activeTurn).toBeNull();
        expect(state.queueTurnContinuity ?? false).toBe(false);

        await waitFor(() => {
          expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
        });
      });

      it("is not owner-active for a raw queued prompt parked in the dock with no carry", async () => {
        const { handle, item, emitQueue } = await mountDocked();
        emitQueue([item]);
        expect(handle.store.getState().drainingQueueItems ?? []).toEqual([]);
        expect(handle.store.getState().pendingTurn).toBeNull();
        await advanceLegendListTime(0);

        expect(workspaceSelectorTestState.isOwnerActive).toBe(false);
      });
    });

    it("stays locked for visible background work with no turn, without claiming a turn", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: null,
          turnInProgress: false,
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.isOwnerActive).toBe(true);
      });
      expect(workspaceSelectorTestState.hasActiveTurn).toBe(false);
    });
  });

  describe("a queued send that took the transcript first", () => {
    it("is drawn once while the host queues it, and once while its dock row is carried", async () => {
      dockChat.forced = true;
      renderChatTile();
      await waitForChatTileLoaded();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const drawn = (): number =>
        screen.queryAllByText("pending message").length;
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });

      const queued = {
        kind: "prompt" as const,
        queueItemId: "queue-sent",
        messageId: frame.messageId,
        message: {
          kind: "user" as const,
          content: PENDING_DRAFT_CONTENT,
          browserAnnotations: [],
        },
        sender: frame.sender,
        settings: frame.settings,
        accountContext: frame.accountContext,
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
      const emitQueue = (items: ReadonlyArray<typeof queued>): void => {
        act(() => {
          chatHarness.callbacks().onQueueChanged({
            kind: "queueChanged",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            queue: { status: "running", items: [...items] },
          });
        });
      };

      emitQueue([queued]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);

      emitQueue([]);
      await waitFor(() => {
        expect(drawn()).toBe(1);
      });
      const scroll = screen.getByTestId("chat-messages-scroll");
      expect(scroll.textContent).not.toContain("pending message");
    });
  });

  describe("frame orders of a transcript-first send that the host queues", () => {
    interface SentPrompt {
      readonly messageId: string;
      readonly clientActionId: string;
      readonly queued: ChatQueuedItem;
    }

    function drawn(): number {
      return screen.queryAllByText("pending message").length;
    }

    function expectDrawnAtMostOnce(when: string): void {
      expect(drawn(), when).toBeLessThanOrEqual(1);
    }

    async function captureSentPrompt(submit: () => void): Promise<SentPrompt> {
      const before = chatHarness.sent.length;
      submit();
      const frame = chatHarness.sent[before];
      if (frame.kind !== "send") {
        throw new Error("expected a send frame");
      }
      await waitFor(() => {
        expect(drawn()).toBeGreaterThanOrEqual(1);
      });
      return {
        messageId: frame.messageId,
        clientActionId: frame.clientActionId,
        queued: {
          kind: "prompt",
          queueItemId: `queue-${frame.messageId}`,
          messageId: frame.messageId,
          message: {
            kind: "user",
            content: PENDING_DRAFT_CONTENT,
            browserAnnotations: [],
          },
          sender: frame.sender,
          settings: frame.settings,
          accountContext: frame.accountContext,
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 1,
          updatedAt: 1,
        },
      };
    }

    function ack(sent: SentPrompt): void {
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: sent.clientActionId,
          action: "send",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });
    }

    function queue(items: ReadonlyArray<ChatQueuedItem>): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status: "running", items: [...items] },
        });
      });
    }

    function saved(sent: SentPrompt, timestamp: number): void {
      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: sent.messageId,
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: PENDING_DRAFT_CONTENT,
              browserAnnotations: [],
            },
            timestamp,
            sessionAnchor: null,
          },
        });
      });
    }

    function snapshot(
      queueItems: ReadonlyArray<ChatQueuedItem>,
      savedPrompts: ReadonlyArray<SentPrompt>,
    ): void {
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems,
          settings: SESSION_SETTINGS,
          messages: [
            hostUserMessage(),
            ...savedPrompts.map((prompt): Message => ({
              role: "user",
              messageId: prompt.messageId,
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: PENDING_DRAFT_CONTENT,
                browserAnnotations: [],
              },
              timestamp: 20,
              sessionAnchor: null,
            })),
          ],
          activeTurn: null,
        });
      });
    }

    async function frames(): Promise<void> {
      await advanceLegendListTime(0);
    }

    async function mounted(): Promise<SentPrompt> {
      renderChatTile();
      await waitForChatTileLoaded();
      return captureSentPrompt(() =>
        fireEvent.click(screen.getByRole("button", { name: "Send" })),
      );
    }

    it("a carried dock row is display-only while the host's own queued row stays actionable", async () => {
      dockChat.forced = true;
      const hostItem: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-host-queued",
        messageId: "message-host-queued",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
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
      chatHarness.installWithSettings("owner", [hostItem], SESSION_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const sent = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: sendable(PENDING_DRAFT_CONTENT),
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      const rowWith = (text: string): HTMLElement => {
        const row = screen
          .getAllByTestId("queued-message-row")
          .find((candidate) => candidate.textContent.includes(text));
        if (row === undefined) throw new Error(`expected a row with ${text}`);
        return row;
      };
      const buttonOrNull = (
        row: HTMLElement,
        label: string,
      ): HTMLButtonElement | null => {
        const found = row.querySelector(`button[aria-label="${label}"]`);
        return found instanceof HTMLButtonElement ? found : null;
      };
      const button = (row: HTMLElement, label: string): HTMLButtonElement => {
        const found = buttonOrNull(row, label);
        if (found === null) throw new Error(`expected a ${label} button`);
        return found;
      };
      /** A display-only row either hides the control or leaves it disabled. */
      const actionable = (row: HTMLElement, label: string): boolean => {
        const found = buttonOrNull(row, label);
        return found !== null && !found.disabled;
      };

      queue([hostItem, sent.queued]);
      await frames();
      const confirmed = rowWith("pending message");
      expect(button(confirmed, "Edit queued message").disabled).toBe(false);
      expect(button(confirmed, "Delete queued message").disabled).toBe(false);

      queue([hostItem]);
      await frames();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
      const carried = rowWith("pending message");
      expect(actionable(carried, "Edit queued message")).toBe(false);
      expect(actionable(carried, "Delete queued message")).toBe(false);
      expect(actionable(carried, "Steer queued message now")).toBe(false);
      const carriedHandle = carried.querySelector(
        '[data-testid="queued-message-drag-handle"]',
      );
      expect(
        carriedHandle === null ||
          carriedHandle.getAttribute("data-disabled") === "true",
      ).toBe(true);
      const own = rowWith("Queued prompt");
      expect(button(own, "Edit queued message").disabled).toBe(false);
      expect(button(own, "Delete queued message").disabled).toBe(false);
      expect(button(own, "Steer queued message now").disabled).toBe(false);
    });

    it("lists the activated front prompt above the prompt still queued behind it", async () => {
      dockChat.forced = true;
      const behind: ChatQueuedItem = {
        kind: "prompt",
        queueItemId: "queue-behind",
        messageId: "message-behind",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      };
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const front = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: sendable(PENDING_DRAFT_CONTENT),
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      const rowTexts = (): string[] =>
        screen
          .getAllByTestId("queued-message-row")
          .map((row) => row.textContent)
          .map((text) =>
            text.includes("pending message") ? "front" : "behind",
          );

      queue([front.queued, behind]);
      await frames();
      expect(rowTexts()).toEqual(["front", "behind"]);

      queue([behind]);
      await frames();

      expect(rowTexts()).toEqual(["front", "behind"]);
    });

    it("ack first, then the queue add, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      await frames();
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expectDrawnAtMostOnce("carried, after frames");
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      expect(drawn()).toBe(1);
    });

    it("queue add first, then the ack, the removal while carried, and the saved row", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      expectDrawnAtMostOnce("after queue add");
      ack(sent);
      expectDrawnAtMostOnce("after ack");
      queue([]);
      expectDrawnAtMostOnce("carried, before messageAccepted");
      await frames();
      expect(drawn()).toBe(1);
      saved(sent, 10);
      expect(drawn()).toBe(1);
    });

    it("a reconnect snapshot between the frames never doubles the prompt", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      snapshot([sent.queued], []);
      expectDrawnAtMostOnce("snapshot with the item queued");
      queue([]);
      expectDrawnAtMostOnce("carried after the snapshot");
      snapshot([], []);
      expectDrawnAtMostOnce("snapshot after the removal, row not yet saved");
      saved(sent, 10);
      expectDrawnAtMostOnce("after messageAccepted");
      snapshot([], [sent]);
      expectDrawnAtMostOnce("snapshot carrying the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("the saved row landing before the queue item leaves never shows both", async () => {
      const sent = await mounted();
      queue([sent.queued]);
      saved(sent, 10);
      expectDrawnAtMostOnce("saved while still queued");
      queue([]);
      expectDrawnAtMostOnce("removed after the saved row");
      await frames();
      expect(drawn()).toBe(1);
    });

    it("two sends with equal text and distinct ids each draw once through the same drain", async () => {
      const first = await mounted();
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected chat session handle");
      const second = await captureSentPrompt(() => {
        act(() => {
          handle.store.getState().sendMessage({
            content: sendable(PENDING_DRAFT_CONTENT),
            sender: { type: "user", userId: "owner-1" },
            settings: SESSION_SETTINGS,
            attachments: [],
            deliveryPolicy: "auto",
            restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
          });
        });
      });
      expect(second.messageId).not.toBe(first.messageId);
      expect(drawn()).toBeLessThanOrEqual(2);

      queue([first.queued, second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([second.queued]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(first, 10);
      expect(drawn()).toBeLessThanOrEqual(2);
      queue([]);
      expect(drawn()).toBeLessThanOrEqual(2);
      saved(second, 11);
      await frames();
      expect(drawn()).toBe(2);
    });
  });

  it("on a phone shows Stop while the draft is empty, swaps to Queue when a draft is present, and queues through it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      viewport.mobile = true;
      useComposerDraftStore.setState({ drafts: {} });
      renderChatTile();

      await waitForChatTileLoaded();

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            agentMode: "regular",
            sameTurnSteeringSupported: false,
            turnId: "turn-1",
            status: "running",
            harnessId: "claude",
            model: "haiku",
            profileId: null,
            userMessageId: "message-1",
            startedAt: 2,
            updatedAt: 2,
            reasoningEffort: null,
            serviceTier: null,
          },
        });
      });

      expect(screen.getByRole("button", { name: "Stop" })).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();

      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
      });

      const queue = await screen.findByRole("button", { name: "Queue" });
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
      fireEvent.click(queue);

      expect(chatHarness.sent).toHaveLength(1);
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      expect(frame.deliveryPolicy).toBe("auto");
    } finally {
      act(() => {
        vi.runOnlyPendingTimers();
      });
      vi.useRealTimers();
    }
  });

  // W-10. The helper-level cases in `landing-image-gc-holder-roots` and
  // `composer-holder-image-bytes` drive `useImageContentRoot` directly and
  // release it by UNMOUNTING, which is the park. That is not what Escape or
  // Cancel does: this tile stays mounted and its `currentContent` goes to null,
  // so those cases stayed green with the tile's hook call deleted and with the
  // ref's content update broken. This one goes through the real wiring - the
  // tile's own call, the reducer's begin and clear - and asserts the DELTA, so
  // it fails if the charge is wrong in either direction.
  it("charges an open inline edit's images and releases them on Cancel, without unmounting", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessageWithImage()],
        activeTurn: null,
      });
    });
    await waitForChatTileLoaded();

    // Before the edit exists, the message's own image is the transcript's, not
    // a holder's: nothing in this renderer is keeping those bytes alive.
    const beforeEdit = measureFreeImageBytes();

    await chooseOwnMessageAction(hostUserMessageWithImage().messageId, "Edit");

    // `beginInlineEdit` seeds `currentContent` from the saved message, so the
    // edit is now the holder and the image is charged.
    const duringEdit = measureFreeImageBytes();
    expect(beforeEdit - duringEdit).toBe(EDIT_IMAGE_BYTES);

    fireEvent.click(getButtonByAriaLabel("Cancel edit"));

    // Cancel clears the reducer's inline edit. The tile is STILL MOUNTED and
    // the hook is still registered - it is the content that went to null - and
    // the bytes have to come back anyway.
    expect(measureFreeImageBytes()).toBe(beforeEdit);
  });

  it("sends delete-message-suffix after inline confirmation", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Delete");
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(getButtonByAriaLabel("Confirm delete"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "deleteMessageSuffix") {
      throw new Error("expected deleteMessageSuffix frame");
    }
    expect(frame.fromMessageId).toBe("message-1");
  });

  it("resubmits an unchanged inline message with current composer settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission("full_access");
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    const sendEditButton = getButtonByAriaLabel("Send edit");
    if (!(sendEditButton instanceof HTMLButtonElement)) {
      throw new Error("expected send edit button");
    }
    expect(sendEditButton.disabled).toBe(false);
    fireEvent.click(sendEditButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.targetMessageId).toBe("message-1");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("clears the inline editor after an edit action is accepted", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    pasteInlineEditText(" updated");
    expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      const sendEditButton = getButtonByAriaLabel("Send edit");
      if (!(sendEditButton instanceof HTMLButtonElement)) {
        throw new Error("expected send edit button");
      }
      expect(sendEditButton.disabled).toBe(true);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(queryButtonByAriaLabel("Send edit")).toBeNull();
    });
  });

  it("returns to end-follow when an inline edit is submitted from scrollback", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    expect(chatHarness.sent[0]?.kind).toBe("editUserMessage");
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
  });

  it("returns to the reopened editor when an edit from scrollback is rejected", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const scrollNode = screen.getByTestId("chat-messages-scroll");
    setLegendListScrollContainerScrollHeightOverride(36_000);
    scrollNode.scrollTop = 1_000;
    fireEvent.scroll(scrollNode);
    fireEvent.wheel(scrollNode, { deltaY: -80 });
    scrollNode.scrollTop = 900;
    fireEvent.scroll(scrollNode);
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
    });

    const originalMessageId = hostUserMessage().messageId;
    await chooseOwnMessageAction(originalMessageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));
    await waitFor(() => {
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "editUserMessage",
        status: "rejected",
        reason: "The host refused the edit.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
      const restoredRow = document.querySelector<HTMLElement>(
        `[data-message-id="${originalMessageId}"]`,
      );
      expect(restoredRow?.dataset.navigationHighlighted).toBe("true");
    });
  });

  it("seeds composer settings from last-used local settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.install("owner", []);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps an imported chat on its source provider over a resolved remembered pair", async () => {
    // The remembered pair is a RESOLVED Claude tuple, which is what made this a
    // defect rather than a seeding gap: the tile committed it as the chat's
    // live settings on mount, and from the next render on that commit outranked
    // the imported fallback the composer had already been handed.
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
    });
    chatHarness.teardown();
    chatHarness.installWithEvents("owner", [], null, [chatImportedEvent()]);

    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    // An inline edit runs on the tile's OWN settings chain rather than the
    // composer's picker store, so the frame it sends reads that chain directly.
    await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
    fireEvent.click(getButtonByAriaLabel("Send edit"));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "editUserMessage") {
      throw new Error("expected editUserMessage frame");
    }
    expect(frame.settings).toEqual({
      ...SESSION_SETTINGS,
      harnessId: IMPORTED_SOURCE_PROVIDER,
      // Empty on purpose: the seed hands the model back to the source
      // provider's own catalog rather than carrying Claude's slug across.
      model: "",
    });
  });

  it("keeps an imported chat on its source provider when it loads while its tile is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      useComposerRunSettingsStore.setState({
        globalLastRunSettingsByHostId: { [HOST_ID]: SESSION_SETTINGS },
      });
      chatHarness.teardown();
      installResolvedToolbarCatalog();
      chatHarness.installWithEvents("owner", [], null, [
        {
          ...chatImportedEvent(),
          metadata: {
            ...chatImportedEvent().metadata,
            sourceProvider: "codex",
          },
        },
      ]);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // The hidden transcript's catch-up is held back, so the tile has loaded
      // before it can see the import event: only a live read finds it.
      const heldCatchUps: Array<() => void> = [];
      window.requestIdleCallback = (run) => {
        heldCatchUps.push(() => {
          run({ didTimeout: false, timeRemaining: () => 0 });
        });
        return heldCatchUps.length;
      };
      window.cancelIdleCallback = () => undefined;
      // Hidden before the snapshot lands, as a tab restored behind another is.
      const mounted = render(
        <PaneVisibilityContext.Provider value={false}>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>,
      );
      await waitFor(() => expect(heldCatchUps.length).toBeGreaterThan(0));
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      mounted.rerender(
        <PaneVisibilityContext.Provider value>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>,
      );
      await screen.findByTestId("composer-editor");
      seedTypedDraft();

      // Opening the tab without running the idle callback keeps the import.
      expect((await sendDraft()).harnessId).toBe("codex");
    } finally {
      cleanup();
      Reflect.deleteProperty(window, "requestIdleCallback");
      Reflect.deleteProperty(window, "cancelIdleCallback");
      vi.useRealTimers();
    }
  });

  it("keeps permission editable during an active turn", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    // The toolbar stays editable mid-turn: a queued message live-mirrors the
    // settings and steering reconciles the turn-start-baked ones.
    //
    // This used to also assert the absence of a "New mode applies to the next
    // turn" note, which the toolbar no longer renders at all - the host honours
    // a mid-turn permission change immediately, so that sentence was false.
    // A `queryByText` for retired copy passes whatever the toolbar does, so it
    // is dropped rather than kept as coverage it no longer provides.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "idle",
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("keeps completed assistant fork actions visible during a newer active turn", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    await screen.findByText("Implementation is complete.");
    const forkButton = screen.getByTestId("assistant-fork-chat");

    if (!(forkButton instanceof HTMLButtonElement)) {
      throw new Error("expected fork button");
    }
    expect(forkButton.disabled).toBe(false);
  });

  it("seeds fork title from the latest projected chat title", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) {
      throw new Error("expected live epic handle");
    }

    act(() => {
      listChatRecords(
        handle,
        SEED.chats.map((row) => ({ ...row, title: "Latest title" })),
      );
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    await screen.findByText("Implementation is complete.");
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));

    const titleInput = await screen.findByLabelText("Fork bot title");
    if (!(titleInput instanceof HTMLInputElement)) {
      throw new Error("expected fork title input");
    }
    expect(titleInput.value).toBe("Fork - Latest title");
  });

  it.each([
    { chatId: "thread-Y", parentChatId: "thread-X", threadOf: "bot-B" },
    { chatId: "worker-Y", parentChatId: "thread-Y", threadOf: undefined },
  ])(
    "forks $chatId under its projected operational parent and keeps itself as the source",
    async ({ chatId, parentChatId, threadOf }) => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      setCourierDetailedView(chatId, true);
      harness.teardown();
      harness.install(
        {
          ...SEED,
          chats: [
            ...SEED.chats,
            {
              ...listedChatRecord({
                chatId,
                title: chatId,
                parentChatId,
                ownerUserId: "owner-1",
                originHostId: HOST_ID,
                docResident: true,
              }),
              threadOf,
              chatKind: threadOf === undefined ? "agent" : "thread",
            },
          ],
        },
        "editor",
      );
      renderChatTileWithNode({
        ...CHAT_ARTIFACT,
        id: chatId,
        name: chatId,
      });

      await waitFor(() =>
        expect(chatHarness.streamCreations()).toBeGreaterThan(0),
      );

      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          chatId,
          chatParentId: parentChatId,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
        });
      });

      await screen.findByText("Implementation is complete.");
      fireEvent.click(screen.getByTestId("assistant-fork-chat"));
      const forkButton = await screen.findByRole("button", { name: "Fork" });
      fireEvent.click(forkButton);

      await waitFor(() => {
        expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1);
      });
      expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
        parentId: threadOf ?? parentChatId,
        forkSource: { sourceChatId: chatId },
      });
    },
  );

  it("routes a cloud-only thread fork under its bot while keeping thread-Y as source", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: true,
    });

    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));

    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    const requests = forkCreateTestState.mutate.mock.calls.map(
      ([request]) => request,
    );
    expect(requests[0]).toMatchObject({
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
    expect(requests.map((request) => request.parentId)).not.toContain(
      "thread-X",
    );
  });

  it("hands a staged cloud-only thread fork off with the bot as parent", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: true,
    });
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    await screen.findByRole("button", { name: "Fork" });
    const stagedSandbox: Extract<StagedSandboxTarget, { kind: "new" }> = {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
      name: "",
      wakeString: null,
    };
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(THREAD_FORK_SURFACE, stagedSandbox);
    });
    fireEvent.click(screen.getByRole("button", { name: "Fork" }));

    await waitFor(() => {
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });
    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends[0]?.request).toMatchObject({
      kind: "fork",
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
    expect(forkCreateTestState.mutate).not.toHaveBeenCalled();
  });

  it("waits for a cloud thread row before enabling fork, then routes to its bot", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: "thread-X",
      cloudThreadRow: false,
      openByAddress: true,
    });
    const forkAction = screen.getByTestId("assistant-fork-chat");
    expect(forkAction).toMatchObject({ disabled: true });
    fireEvent.click(forkAction);
    expect(forkCreateTestState.mutate).not.toHaveBeenCalled();

    act(() => {
      cloudChatListTestState.knownChatIds.add("thread-Y");
      cloudChatListTestState.rowOverrides.set("thread-Y", {
        parentChatId: "thread-X",
        threadOf: "bot-B",
      });
      cloudChatListTestState.revision += 1;
      for (const listener of cloudChatListTestState.listeners) listener();
    });
    await waitFor(() =>
      expect(screen.getByTestId("assistant-fork-chat")).toMatchObject({
        disabled: false,
      }),
    );
    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));
    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
      parentId: "bot-B",
      forkSource: { sourceChatId: "thread-Y" },
    });
  });

  it("forks a thread whose session states no parent with none, even when its cloud row names a bot", async () => {
    await renderCloudOnlyThreadTile({
      chatParentId: null,
      cloudThreadRow: true,
    });

    fireEvent.click(screen.getByTestId("assistant-fork-chat"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork" }));
    await waitFor(() =>
      expect(forkCreateTestState.mutate).toHaveBeenCalledTimes(1),
    );
    expect(forkCreateTestState.mutate.mock.calls[0]?.[0]).toMatchObject({
      parentId: null,
      forkSource: { sourceChatId: "thread-Y" },
    });
  });

  const TASKS = [
    { task: "an ordinary task", assistantTask: false },
    { task: "the assistant task", assistantTask: true },
  ];

  it.each(
    (["bot", "thread", "agent"] as const).flatMap((kind) =>
      TASKS.map((row) => ({ ...row, kind })),
    ),
  )(
    "offers Fork conversation on a $kind's reply outside the assistant task alone: $task",
    async ({ kind, assistantTask }) => {
      assistant.task = assistantTask;
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");

      act(() => {
        listChatRecords(
          handle,
          SEED.chats.map((row) => ({ ...row, chatKind: kind })),
        );
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          chatRole: { kind },
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
        });
      });
      await screen.findByText("Implementation is complete.");

      expect(screen.queryByTestId("assistant-fork-chat") !== null).toBe(
        !assistantTask,
      );
    },
  );

  it.each(
    [
      {
        card: "a pending question",
        message: streamingInterviewAssistantMessage,
        drawn: "Which path should we take?",
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      },
      {
        card: "an answered question",
        message: answeredInterviewAssistantMessage,
        drawn: "Answered 1 question",
        pendingInterviews: [],
      },
    ].flatMap((question) => TASKS.map((row) => ({ ...row, ...question }))),
  )(
    "offers Cross Question and A/B Fork on $card outside the assistant task alone: $task",
    async ({ assistantTask, message, drawn, pendingInterviews }) => {
      assistant.task = assistantTask;
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), message()],
          activeTurn: runningActiveTurn(),
          pendingInterviews,
        });
      });
      await screen.findAllByText(drawn);

      expect(
        ["Cross Question", "A/B Fork"].map(
          (name) => screen.queryByRole("button", { name }) !== null,
        ),
      ).toEqual([!assistantTask, !assistantTask]);
    },
  );

  it("keeps permission editable while approval is pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();

    // Approval-pending is still turn-in-progress, but the toolbar stays editable.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // And stays editable once the approval resolves - the state this case used
    // to describe through the retired note's absence.
    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });
  });

  it("renders no next-turn note in the toolbar's left group, mid-turn or with an approval pending", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "codex",
          model: "gpt-live",
          profileId: null,
          userMessageId: "message-1",
          startedAt: 2,
          updatedAt: 2,
          reasoningEffort: null,
          serviceTier: null,
        },
      });
    });

    await waitFor(() => {
      expect(getButtonByAriaLabel("Full access").disabled).toBe(false);
    });

    // The retired "New mode applies to the next turn" note used to be an
    // `output[aria-live="polite"]` in this exact group. Assert its structural
    // absence rather than `queryByText` for the deleted copy, which would
    // pass trivially regardless of what the toolbar renders.
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-note-check",
          toolName: "edit",
          description: "Apply change",
          input: null,
          planId: null,
          actions: [],
          requestedAt: 2,
          reason: null,
          reviewing: null,
        },
      });
    });

    expect(screen.getByTestId("approval-prompt")).not.toBeNull();
    expect(
      getComposerToolbarLeftGroup().querySelector('output[aria-live="polite"]'),
    ).toBeNull();
  });

  it("renders file-edit approvals before generic approvals in the composer slot", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onFileEditApprovalRequested({
        kind: "fileEditApprovalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          approvalId: "file-approval-1",
          toolName: "apply_patch",
          description: "Edit source files",
          paths: ["/repo/src/app.ts"],
          operation: "edit",
          input: null,
          requestedAt: 2,
        },
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: {
          kind: "tool",
          approvalId: "approval-1",
          toolName: "bash",
          description: "Run tests",
          input: {
            metadata: { command: "bun test | head -50" },
            pattern: ["bun test", "head -50"],
          },
          planId: null,
          actions: [],
          requestedAt: 3,
          reason: null,
          reviewing: null,
        },
      });
    });

    const fileQueue = screen.getByTestId("file-edit-approval-prompt");
    const genericQueue = screen.getByTestId("approval-prompt");
    expect(
      fileQueue.compareDocumentPosition(genericQueue) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(fileQueue).getByText("/repo/src/app.ts")).not.toBeNull();
    expect(within(fileQueue).getByText("Edit")).not.toBeNull();
    expect(
      within(genericQueue).getByText("bun test | head -50"),
    ).not.toBeNull();

    fireEvent.click(within(fileQueue).getByRole("button", { name: "Approve" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "fileEditApprovalDecision") {
      throw new Error("expected fileEditApprovalDecision frame");
    }
    expect(frame.approvalId).toBe("file-approval-1");
    expect(frame.decision).toEqual({ approved: true });
  });

  describe("a chat whose stated kind is agent", () => {
    const AGENT_NOTICE =
      "Workers take their work from their bot. Message the bot instead.";
    const BOT_ID = "bot-of-chat-1";

    /** A chat record as the store takes it, with the kind it may state. */
    type KindedRecord = CompatibleChatRecordSummary;

    /** The tile's chat as a child of a bot, with `chatKind` as stated. */
    function publishRows(chatKind: ChatKind | null, revision: number): void {
      const bot: KindedRecord = {
        ...chatStarterRecord(null),
        chatId: BOT_ID,
        title: "The bot",
        chatKind: "bot",
        parentKind: "none",
      };
      const child: KindedRecord = {
        ...chatStarterRecord(null),
        parentChatId: BOT_ID,
        parentKind: "chat",
        revision,
        ...(chatKind === null ? {} : { chatKind }),
      };
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      act(() => {
        handle.store.getState().applyChatRecords([bot, child], null);
      });
    }

    function publishAgentVerdict(): void {
      act(() => {
        chatHarness.callbacks().onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "agent" },
          accessVerdict: { kind: "refused", code: "agent" },
          publication: { kind: "published" },
        });
      });
    }

    function positionRole(): string {
      const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
      if (handle === null) throw new Error("expected live epic handle");
      const state = handle.store.getState();
      const row = chatRow(state.chats.byId, CHAT_ARTIFACT.id);
      if (row === null) throw new Error("expected the chat's row");
      return classifyTaskChat(
        classifiableChat(row),
        censusOf({
          chatIds: Object.keys(state.chats.byId),
          uncheckedChatIds: [],
        }),
      );
    }

    it("keeps the message box of a bot's child with no stated kind, an agent only by position", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      publishRows(null, 2);

      expect(positionRole()).toBe("agent");
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      expect(screen.queryByText(AGENT_NOTICE)).toBeNull();
    });

    it("swaps the message box for the notice in place once the record says agent", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      publishRows(null, 2);
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
      const tile = screen.getByTestId("chat-tile");

      publishRows("agent", 3);
      publishAgentVerdict();

      await waitFor(() => {
        expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      // The same tile, not one opened anew.
      expect(screen.getByTestId("chat-tile")).toBe(tile);
    });

    it.each([
      ["a next-step suggestion", "/implementation-validation all"],
      ["Implement", "Implement"],
    ] as const)(
      "offers no %s to send, and a click sends nothing",
      async (_name, label) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        renderChatTile();
        await waitForChatTileLoaded();
        publishRows("agent", 3);
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            chatRole: { kind: "agent" },
            accessVerdict: { kind: "refused", code: "agent" },
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages: [
              hostUserMessage(),
              label === "Implement"
                ? planAssistantMessage()
                : nextStepsAssistantMessage(),
            ],
            activeTurn: null,
          });
        });

        const button =
          label === "Implement"
            ? screen.getByRole("button", { name: "Implement" })
            : getButtonContainingText(label);
        if (!(button instanceof HTMLButtonElement)) {
          throw new Error("expected a button");
        }
        expect(button.disabled).toBe(true);
        fireEvent.click(button);
        expect(chatHarness.sent).toHaveLength(0);
      },
    );

    it("sends nothing from a folder dialog armed before the label, and says why", async () => {
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      publishRows("agent", 3);
      publishAgentVerdict();
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent).toHaveLength(0);
      // Answered as a lost permission is: the dialog stays, with its reason.
      expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("sends no steer from the restart question armed before the label, and says why", async () => {
      dockChat.forced = true;
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.harnesses = [
        harnessCatalogRow({
          id: "claude",
          supportedPermissionModes: [
            "supervised",
            "auto_accept_edits",
            "full_access",
          ],
        }),
      ];
      chatHarness.teardown();
      chatHarness.installWithSettings(
        "owner",
        [
          {
            kind: "prompt" as const,
            queueItemId: "queue-next-turn",
            messageId: "message-next-turn",
            message: {
              kind: "user",
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            sender: { type: "user", userId: "owner-1" },
            settings: AUTO_SESSION_SETTINGS,
            accountContext: { type: "PERSONAL" as const },
            sentFromHostId: null,
            delivery: "next_turn",
            status: "fallback",
            targetTurnId: null,
            steerRequest: null,
            fallbackReason: "This input cannot be safely steered.",
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        AUTO_SESSION_SETTINGS,
      );

      renderChatTile();

      await waitForChatTileLoaded();

      // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
      // compares, so the decision is `silent_inject` and the send fires on one
      // click - `permissionMode` is deliberately excluded from that comparison
      // (it applies live, no restart needed), which is exactly why an
      // unclamped `"auto"` on this frame would be the queue-steer regression.
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            agentMode: "regular",
            sameTurnSteeringSupported: false,
            turnId: "turn-1",
            status: "running",
            harnessId: AUTO_SESSION_SETTINGS.harnessId,
            model: AUTO_SESSION_SETTINGS.model,
            profileId: AUTO_SESSION_SETTINGS.profileId,
            userMessageId: "message-active",
            startedAt: 4,
            updatedAt: 4,
            reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
            serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
          },
        });
      });

      const row = screen.getAllByTestId("queued-message-row").at(0);
      if (row === undefined) throw new Error("Expected a queued row");
      const steerButton = row.querySelector(
        'button[aria-label="Steer queued message now"]',
      );
      if (!(steerButton instanceof HTMLButtonElement)) {
        throw new Error("Expected steer action to render as a button");
      }
      expect(steerButton.disabled).toBe(false);

      fireEvent.click(steerButton);

      // Sent unconfirmed: nothing here says the turn must end.
      const first = chatHarness.sent.at(-1);
      if (first === undefined || first.kind !== "queueSteerNow") {
        throw new Error("expected queueSteerNow frame");
      }
      expect(first.restartConfirmed).toBe(false);
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

      // The host refuses it: steering would end the turn, for the images.
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: first.clientActionId,
          action: "queueSteerNow",
          status: "rejected",
          reason: "Steering this message now would end the current turn.",
          code: "QUEUE_STEER_RESTART_UNCONFIRMED",
          backgroundStopTaskIds: [],
          token: null,
          steerRestartReasons: ["images"],
        });
      });

      const dialog = await screen.findByTestId(
        "steer-settings-conflict-dialog",
      );
      expect(dialog.textContent).toContain(
        "This bot can't take images while its turn is running.",
      );
      expect(chatHarness.sent.at(-1)).toBe(first);

      publishRows("agent", 3);
      publishAgentVerdict();
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

      expect(chatHarness.sent.at(-1)).toBe(first);
      expect(screen.getByTestId("steer-settings-conflict-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(AGENT_NOTICE);
    });

    it("closes an edit open in the Detailed view when the label arrives", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      expect(getButtonByAriaLabel("Send edit")).not.toBeNull();

      publishRows("agent", 3);
      publishAgentVerdict();

      await waitFor(() => {
        expect(queryButtonByAriaLabel("Send edit")).toBeNull();
      });
      expect(chatHarness.sent).toHaveLength(0);
    });
  });

  describe("a bot's chat answers approvals in the classic queue", () => {
    function request(approval: ChatApprovalState): void {
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval,
        });
      });
    }

    function decisionsSent(): ReadonlyArray<readonly [string, boolean]> {
      return chatHarness.sent.flatMap((frame) =>
        frame.kind === "approvalDecision"
          ? [[frame.approvalId, frame.decision.approved] as const]
          : [],
      );
    }

    async function loadedAs(input: {
      readonly access: "owner" | "viewer";
      readonly canAct: boolean;
    }): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: input.access,
          canAct: input.canAct,
          queueItems: [],
          settings: null,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
    }

    /** Two the person can answer, one they must answer alone, one with the judge. */
    function requestMixed(): void {
      request(approvalState("answerable-a", "tool"));
      request(approvalState("answerable-b", "tool"));
      request({ ...approvalState("cautious", "tool"), cautious: true });
      request({
        ...approvalState("with-judge", "tool"),
        reviewing: "reviewing",
      });
    }

    it("still asks a simple question with the conversation's own question card, which answers at once", async () => {
      await loadedAs({ access: "owner", canAct: true });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: runningActiveTurn(),
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });

      const card = await screen.findByRole("region", {
        name: "Question from the agent",
      });
      expect(within(card).getByText("Which path should we take?")).toBeTruthy();
      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      fireEvent.click(within(card).getByRole("button", { name: "Option A" }));
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        "interviewAnswer",
      ]);
    });

    it("puts the full question card in place of the message box once the bot's session has ended", async () => {
      await loadedAs({ access: "owner", canAct: true });
      const ask = (activeTurn: ChatActiveTurn | null) => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: null,
            messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
            activeTurn,
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          });
        });
      };

      ask(runningActiveTurn());
      await screen.findByRole("region", { name: "Question from the agent" });
      expect(screen.getByTestId("composer-editor")).toBeTruthy();

      ask(null);
      const card = await screen.findByTestId("interview-card");
      expect(within(card).getByText("Which path should we take?")).toBeTruthy();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
    });

    async function loadedWithProse(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), proseAssistantMessage()],
          activeTurn: null,
        });
      });
      await waitForChatTileLoaded();
    }

    it("draws none of the agent's prose in a bot's chat, and its pending approval in the queue below", async () => {
      await loadedWithProse();
      request(approvalState("approval-1", "tool"));

      // The bot layout: the person's message, with no Detailed-view menu.
      screen.getByText("Host chat content");
      expect(
        screen.queryByRole("button", { name: "Message actions" }),
      ).toBeNull();
      expect(screen.queryByText(AGENT_PROSE)).toBeNull();
      screen.getByTestId("approval-prompt");
    });

    it("draws the agent's prose in the Detailed view of the same chat", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await loadedWithProse();

      await screen.findByText(AGENT_PROSE);
    });

    it("draws the classic queue, not a card per approval", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));

      screen.getByTestId("approval-prompt");
      within(screen.getByTestId("approval-row")).getByRole("button", {
        name: "Approve",
      });
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("leaves the request pending when the person drafts a rule from 'Allow from now on…'", async () => {
      environmentHostReadTestState.override = { kind: "own_settings" };
      await loadedAs({ access: "owner", canAct: true });
      request({
        ...approvalState("approval-1", "tool"),
        input: { command: "git push --force" },
        reason: {
          rule: "Force push",
          text: "This rewrites history.",
          tier: "soft",
        },
      });

      fireEvent.click(screen.getByTestId("approval-allow-from-now-on"));

      expect(decisionsSent()).toEqual([]);
      screen.getByTestId("approval-row");
    });

    it("approves all but the cautious and the judge-held rows", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Approve all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", true],
        ["answerable-b", true],
      ]);
    });

    it("denies all but the judge-held row, the cautious one included", async () => {
      await loadedAs({ access: "owner", canAct: true });
      requestMixed();

      fireEvent.click(screen.getByRole("button", { name: /Deny all/ }));

      expect(decisionsSent()).toEqual([
        ["answerable-a", false],
        ["answerable-b", false],
        ["cautious", false],
      ]);
    });

    it("disables the buttons for someone who is not a viewer but cannot act, and a press sends nothing", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-a", "tool"));
      request(approvalState("approval-b", "tool"));
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });

      const buttons = [
        screen.getByRole("button", { name: /Approve all/ }),
        screen.getByRole("button", { name: /Deny all/ }),
        ...screen.getAllByRole("button", { name: "Approve" }),
        ...screen.getAllByRole("button", { name: "Deny" }),
      ];
      expect(buttons).toHaveLength(6);
      for (const button of buttons) {
        expect(button).toHaveProperty("disabled", true);
        fireEvent.click(button);
      }
      expect(decisionsSent()).toEqual([]);
    });

    it("draws no approval surface for a viewer", async () => {
      await loadedAs({ access: "viewer", canAct: false });
      request(approvalState("approval-1", "tool"));

      expect(screen.queryByTestId("approval-prompt")).toBeNull();
      expect(screen.queryByTestId("courier-pending-approval")).toBeNull();
    });

    it("sends one decision per request until the host refuses it, and then takes one again", async () => {
      await loadedAs({ access: "owner", canAct: true });
      request(approvalState("approval-1", "tool"));
      const approve = (): void => {
        fireEvent.click(
          within(screen.getByTestId("approval-row")).getByRole("button", {
            name: "Approve",
          }),
        );
      };

      approve();
      approve();
      expect(decisionsSent()).toEqual([["approval-1", true]]);

      const frame = chatHarness.sent.find(
        (candidate) => candidate.kind === "approvalDecision",
      );
      if (frame === undefined) {
        throw new Error("expected a decision frame");
      }
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: frame.clientActionId,
          action: frame.kind,
          status: "rejected",
          reason: "The approval request is no longer pending.",
          code: "APPROVAL_NOT_FOUND",
          backgroundStopTaskIds: [],
          token: null,
        });
      });

      approve();
      expect(decisionsSent()).toEqual([
        ["approval-1", true],
        ["approval-1", true],
      ]);
    });
  });

  it("does not replace the composer for stale streaming interview blocks", async () => {
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [],
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("renders an interview composer card only while the host marks it pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.getByText("Which path should we take?")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Regular Mode")).toBeNull();

    act(() => {
      chatHarness.callbacks().onInterviewErrored({
        kind: "interviewErrored",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        blockId: "question-1",
        reason: "interrupted",
        resolvedAt: 4,
        settlementId: null,
        settlementSource: null,
        outcome: null,
        draftAnswers: [],
        delivery: null,
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Which path should we take?")).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    });
  });

  it("lands a jump on the pending interview card of a hidden tile and lets its highlight go 600ms after the tile is shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // A hidden tile mounts its dock on the live load and its transcript once
    // the snapshot catches up, so the list starts under the dock's inset. The
    // viewport metrics measure the dock as the whole viewport, which would
    // leave the list no room to draw a row; give it a dock's height.
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const viewportRect = rect.getMockImplementation();
    if (viewportRect === undefined) throw new Error("no viewport metrics");
    rect.mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-chat-lower-surfaces-overlay")
        ? new DOMRect(0, 0, 0, 100)
        : viewportRect.call(this);
    });
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // Kept mounted under `display:none`, as `TopLevelTabHost` keeps a task
      // that is not in front.
      const tree = (paneVisible: boolean) => (
        <PaneVisibilityContext.Provider value={paneVisible}>
          {chatTileTestTree(queryClient, true, CHAT_ARTIFACT)}
        </PaneVisibilityContext.Provider>
      );
      const { rerender } = render(tree(false));
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: runningActiveTurn(),
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });
      const highlighted = (): string | null =>
        screen
          .getByRole("region", { name: "Question from the agent" })
          .closest("[data-block-id]")
          ?.getAttribute("data-navigation-highlighted") ?? null;

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
            kind: "block",
            blockId: "question-1",
          });
      });
      await waitFor(() => {
        expect(highlighted()).toBe("true");
      });
      // Hidden, the card cannot paint, so its ring's time has not started.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(highlighted()).toBe("true");

      rerender(tree(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBe("true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(highlighted()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows resolved Q&A fork actions while the assistant turn continues", async () => {
    directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (handle === null) {
      throw new Error("expected live epic handle");
    }

    act(() => {
      listChatRecords(
        handle,
        SEED.chats.map((row) => ({ ...row, chatKind: "agent" })),
      );
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), answeredInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    expect(
      await screen.findByRole("button", { name: "Cross Question" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "A/B Fork" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cross Question" }));

    const titleInput = await screen.findByLabelText("Fork worker title");
    if (!(titleInput instanceof HTMLInputElement)) {
      throw new Error("expected fork title input");
    }
    expect(titleInput.value).toBe("Cross Question - Chat 1");

    const forkButton = screen.getByRole("button", { name: "Fork" });
    expect(within(forkButton).getByText(modLabel())).not.toBeNull();
    expect(within(forkButton).getByText("↵")).not.toBeNull();

    fireEvent.keyDown(window, { key: "Enter", metaKey: true });

    const [forkCall] = forkCreateTestState.mutate.mock.calls;
    expect(forkCall[0].forkSource.interviewBlockId).toBe("question-1");
  });

  it("shows Q&A fork actions after the question is skipped", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), skippedInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    expect(
      await screen.findByRole("button", { name: "Cross Question" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "A/B Fork" })).not.toBeNull();
  });

  it("falls back to client-local last-used settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: UPDATED_QUEUE_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  it("uses per-epic settings before global settings when the chat has no session settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps an existing null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("keeps a remounted null-settings chat on its first copied epic settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 1);

    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    rendered.unmount();

    act(() => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, HOST_ID, UPDATED_QUEUE_SETTINGS, 2);
    });

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("seeds composer settings from persisted chat settings", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, UPDATED_QUEUE_SETTINGS, 1);
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, HOST_ID, QUEUED_SETTINGS, 2);
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("updates composer settings when the host publishes a changed settings snapshot", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], SESSION_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps local composer settings when a host snapshot leaves persisted settings unchanged", async () => {
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        SESSION_SETTINGS.harnessId,
        SESSION_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(SESSION_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        SESSION_SETTINGS.reasoningEffort ?? "",
      );
      emitChatSnapshot(chatHarness.callbacks(), "owner", [], QUEUED_SETTINGS);
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(SESSION_SETTINGS);
  });

  it("keeps live toolbar settings over persisted chat settings after remount", async () => {
    installResolvedToolbarCatalog();
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], SESSION_SETTINGS);
    const rendered = renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        QUEUED_SETTINGS.harnessId,
        QUEUED_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(QUEUED_SETTINGS.permissionMode);
      focusedComposer.controls.setReasoning(
        QUEUED_SETTINGS.reasoningEffort ?? "",
      );
    });

    rendered.unmount();
    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings).toEqual(QUEUED_SETTINGS);
  });

  it("toolbar changes inside an epic update that epic bucket immediately", async () => {
    installResolvedToolbarCatalog();
    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    expect(
      useComposerRunSettingsStore
        .getState()
        .getEpicRunSettings(EPIC_ID, HOST_ID),
    ).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(
      useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_ID),
    ).toBeNull();
  });

  it("sends next-step clicks as current-setting slash commands during active turns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission(
        UPDATED_QUEUE_SETTINGS.permissionMode,
      );
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });

    await advanceLegendListTime(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.settings).toEqual(UPDATED_QUEUE_SETTINGS);
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "implementation-validation",
                trigger: "/",
              },
            },
            { type: "text", text: " all" },
          ],
        },
      ],
    });
  });

  /** What the tab's computer says about installing the chat's Claude Code. */
  function publishClaudeInstall(pack: ProviderManagedInstallState): void {
    act(() =>
      composerProvidersTestState.publish([providerRow("claude-code", pack)]),
    );
  }

  it.each([
    ["a next-step suggestion", "/implementation-validation all"],
    ["Implement", "Implement"],
    ["an edit's Send", "Send edit"],
  ] as const)(
    "holds %s until the chat's agent is installed",
    async (_name, label) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      publishClaudeInstall({ status: "downloading", percent: 40 });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [
            hostUserMessage(),
            ...(label === "Implement" ? [planAssistantMessage()] : []),
            ...(label === "/implementation-validation all"
              ? [nextStepsAssistantMessage()]
              : []),
          ],
          activeTurn: null,
        });
      });
      if (label === "Send edit") {
        await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
      }
      const button = (): HTMLButtonElement => {
        if (label === "Send edit") return getButtonByAriaLabel(label);
        if (label === "Implement") {
          return screen.getByRole<HTMLButtonElement>("button", { name: label });
        }
        return getButtonContainingText(label);
      };
      const held = button();
      const toastsBefore = toastTexts().length;

      expect(held.disabled).toBe(false);
      expect(held.getAttribute("aria-disabled")).toBe("true");
      act(() => held.focus());
      fireEvent.click(held);
      expect(chatHarness.sent).toHaveLength(0);
      expect(toastTexts().slice(toastsBefore)).toEqual([
        "Preparing Claude Code… 40%",
      ]);

      publishClaudeInstall({ status: "installed" });

      expect(document.activeElement).toBe(held);
      expect(button()).toBe(held);
      expect(held.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(held);
      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
        label === "Send edit" ? "editUserMessage" : "send",
      ]);
    },
  );

  it("says how to go on when the chat's agent failed to install", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({
      status: "error",
      reason: "network",
      message: "Download failed",
      retryAtMs: null,
    });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    const toastsBefore = toastTexts().length;

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(toastTexts().slice(toastsBefore)).toEqual([
      "Claude Code setup failed - the download could not be reached. Retry when you're back online. In the agent picker, click Claude Code to retry or pick another agent.",
    ]);
  });

  it("gives no install reason to a person who may only read the chat", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({ status: "downloading", percent: 40 });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    const step = getButtonContainingText("/implementation-validation all");
    const toastsBefore = toastTexts().length;

    expect(step.disabled).toBe(true);
    expect(step.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(step);
    expect(toastTexts().slice(toastsBefore)).toEqual([]);
  });

  it("sends nothing from a folder dialog once the chat's agent starts installing, and says why", async () => {
    stageChatWorktreeDraft("/wt/a");
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    publishClaudeInstall({ status: "installed" });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    publishClaudeInstall({ status: "downloading", percent: 40 });
    const toastsBefore = toastTexts().length;
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(toastTexts().slice(toastsBefore)).toContain(
      "Preparing Claude Code… 40%",
    );

    publishClaudeInstall({ status: "installed" });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
  });

  it("sends the file a step carries after its prompt", async () => {
    installFreshIndexedDb();
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), setupProposalAssistantMessage()],
        activeTurn: null,
      });
    });

    fireEvent.click(getButtonContainingText("Ask with a file"));

    await expect(setupAsk.answer).resolves.toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Fix the setup." }],
        },
        {
          type: "paragraph",
          content: [{ type: "fileAttachment", attrs: SETUP_BUILD_LOG }],
        },
      ],
    });
  });

  it.each([
    {
      arrival: "a blocking approval",
      reason: "Resolve the pending approval before sending.",
    },
    {
      arrival: "the agent stopping",
      reason: "The agent is stopping — send again once it settles.",
    },
    { arrival: "the task's move", reason: TASK_MOVING_MESSAGE },
  ] as const)(
    "sends nothing and toasts the reason when $arrival arrives while checking a step's file",
    async ({ arrival, reason }) => {
      installFreshIndexedDb();
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<{
        readonly missing: string[];
        readonly unread: string[];
      }>();
      workspaceRpcTestState.answerFindFiles = () => {
        asked.resolve();
        return answer.promise;
      };
      onTestFinished(() => {
        workspaceRpcTestState.answerFindFiles = null;
        answer.resolve({ missing: [], unread: [] });
        useTaskMoveDialogStore.getState().reset();
      });

      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), setupProposalAssistantMessage()],
          activeTurn: runningActiveTurn(),
        });
      });

      const toastsBefore = toastTexts().length;
      fireEvent.click(getButtonContainingText("Ask with a file"));
      await asked.promise;

      act(() => {
        if (arrival === "the task's move") {
          useTaskMoveDialogStore.getState().setFrozenTask(EPIC_ID, {
            moveId: "move-1",
            toName: "Acme",
            line: "Moving to Acme",
          });
        } else if (arrival === "a blocking approval") {
          chatHarness.callbacks().onApprovalRequested({
            kind: "approvalRequested",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            approval: approvalState("approval-1", "tool"),
          });
        } else {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: SESSION_SETTINGS,
            messages: [hostUserMessage(), setupProposalAssistantMessage()],
            activeTurn: stoppingActiveTurn(),
          });
        }
      });

      answer.resolve({ missing: [], unread: [] });
      await expect(setupAsk.answer).resolves.toBe(false);
      expect(chatHarness.sent).toEqual([]);
      expect(toastTexts().slice(toastsBefore)).toEqual([reason]);
    },
  );

  it("clamps a next-step send off the harness row when it does not list auto", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof: the catalog line is new enough to spell `auto` at all, so
    // the clamp below is decided by the ROW, not this half of the gate.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    // Installed as the CHAT's own persisted settings, and re-asserted with the
    // exact same tuple on the snapshot below: `chat-session-store` replaces a
    // live composer edit outright whenever a snapshot's settings differ from
    // what it last recorded (`authoritativeSettingsChanged`), so a toolbar
    // edit here would be clobbered the moment the next-steps message arrives.
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    // `auto`'s own declared fallback (`PERMISSION_FALLBACK_MODE.auto`), not
    // the row's most-restrictive supported mode - the row honors
    // `auto_accept_edits` too, so the walk stops there.
    expect(frame.settings.permissionMode).toBe("auto_accept_edits");
  });

  it("preserves auto on a next-step send when the harness row lists it", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("passes auto through a next-step send unclamped when the harness catalog has not answered", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    // Host proof present (so the HOST half of the gate cannot be what lets
    // `auto` through), but no row for "claude" at all - `harnessCatalogTestState`
    // is left at its default empty array, the same "catalog never answers"
    // state every other test in this file already runs under.
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    chatHarness.teardown();
    chatHarness.installWithSettings("owner", [], AUTO_SESSION_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: AUTO_SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.settings.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send off the harness row when it does not list auto", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  it("asks before a queued steer the host would restart the turn for, and sends it confirmed", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Matches `AUTO_SESSION_SETTINGS` on every field `decideSteerSettings`
    // compares, so the decision is `silent_inject` and the send fires on one
    // click - `permissionMode` is deliberately excluded from that comparison
    // (it applies live, no restart needed), which is exactly why an
    // unclamped `"auto"` on this frame would be the queue-steer regression.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    // Sent unconfirmed: nothing here says the turn must end.
    const first = chatHarness.sent.at(-1);
    if (first === undefined || first.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(first.restartConfirmed).toBe(false);
    expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();

    // The host refuses it: steering would end the turn, for the images.
    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: first.clientActionId,
        action: "queueSteerNow",
        status: "rejected",
        reason: "Steering this message now would end the current turn.",
        code: "QUEUE_STEER_RESTART_UNCONFIRMED",
        backgroundStopTaskIds: [],
        token: null,
        steerRestartReasons: ["images"],
      });
    });

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(dialog.textContent).toContain(
      "This bot can't take images while its turn is running.",
    );
    expect(chatHarness.sent.at(-1)).toBe(first);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    const confirmed = chatHarness.sent.at(-1);
    if (confirmed === undefined || confirmed.kind !== "queueSteerNow") {
      throw new Error("expected a confirmed queueSteerNow frame");
    }
    expect(confirmed.clientActionId).not.toBe(first.clientActionId);
    expect(confirmed.queueItemId).toBe(first.queueItemId);
    expect(confirmed.newSettings).toEqual(first.newSettings);
    expect(confirmed.restartConfirmed).toBe(true);
    await waitFor(() => {
      expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();
    });
  });

  it("passes auto through a queued steer-now send when the harness row lists it", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "auto",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: AUTO_SESSION_SETTINGS.reasoningEffort,
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto");
  });

  it("clamps a queued steer-now send confirmed through the restart dialog", async () => {
    dockChat.forced = true;
    recordNegotiatedHostManifest(HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    harnessCatalogTestState.harnesses = [
      harnessCatalogRow({
        id: "claude",
        supportedPermissionModes: [
          "supervised",
          "auto_accept_edits",
          "full_access",
        ],
      }),
    ];
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt" as const,
          queueItemId: "queue-next-turn",
          messageId: "message-next-turn",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: AUTO_SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "fallback",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: "This input cannot be safely steered.",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      AUTO_SESSION_SETTINGS,
    );

    renderChatTile();

    await waitForChatTileLoaded();

    // Differs from `AUTO_SESSION_SETTINGS` only on `reasoningEffort` - a
    // field `decideSteerSettings` DOES compare - so the decision is
    // `interrupt_restart` instead of `silent_inject`: the click opens the
    // confirm dialog rather than sending immediately.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: AUTO_SESSION_SETTINGS.harnessId,
          model: AUTO_SESSION_SETTINGS.model,
          profileId: AUTO_SESSION_SETTINGS.profileId,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: "high",
          serviceTier: AUTO_SESSION_SETTINGS.serviceTier,
        },
      });
    });

    const row = screen.getAllByTestId("queued-message-row").at(0);
    if (row === undefined) throw new Error("Expected a queued row");
    const steerButton = row.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent).toHaveLength(0);
    const dialog = screen.getByTestId("steer-settings-conflict-dialog");
    const confirmButton = within(dialog).getByTestId(
      "steer-settings-conflict-confirm",
    );

    fireEvent.click(confirmButton);

    const frame = chatHarness.sent.at(-1);
    if (frame === undefined || frame.kind !== "queueSteerNow") {
      throw new Error("expected queueSteerNow frame");
    }
    expect(frame.newSettings?.permissionMode).toBe("auto_accept_edits");
  });

  // A next-step click never touches the composer, so the chip has to come out of
  // `buildSubmittedChatJSONContent`. When that converter was `/`-only the `$`
  // prompt stayed prose, which cost more than the pill: with neither a
  // `slashCommand` node nor a leading `/name` in the text, the host resolved no
  // invocation at all and the skill silently never ran.
  it("sends a $-prefixed next step as a skill chip", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), skillNextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "$traycer-implement Implement the runtime ticket.",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "slashCommand",
              attrs: {
                commandName: "traycer-implement",
                harnessId: "claude",
                kind: "skill",
                description: "Implement a ticket",
                argumentHint: null,
                path: "/repo/.agents/skills/traycer-implement/SKILL.md",
                trigger: "$",
              },
            },
            { type: "text", text: " Implement the runtime ticket." },
          ],
        },
      ],
    });
  });

  it("disables next-step sends while a turn is stopping", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: stoppingActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("disables next-step sends while a stop request is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("stop");

    await waitFor(() => {
      expect(nextStepButton.disabled).toBe(true);
    });

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
  });

  it("disables next-step sends while a blocking approval is pending", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(true);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps next-step sends enabled for plan-only approvals", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-plan-1", "plan"),
      });
    });

    const nextStepButton = getButtonContainingText(
      "/implementation-validation all",
    );
    expect(nextStepButton.disabled).toBe(false);

    fireEvent.click(nextStepButton);

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends active permission updates when the toolbar permission changes during a turn", async () => {
    useComposerRunSettingsStore.setState({
      globalLastRunSettingsByHostId: { [HOST_ID]: QUEUED_SETTINGS },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: QUEUED_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
      });
    });

    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.setPermission("full_access");
    });

    await waitFor(() => expect(chatHarness.sent).toHaveLength(1));
    const frame = chatHarness.sent[0];
    if (frame.kind !== "activePermissionModeUpdate") {
      throw new Error("expected activePermissionModeUpdate frame");
    }
    expect(frame.permissionMode).toBe("full_access");
  });

  it("sends an initial handoff through chat.subscribe after owner readiness exactly once", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    expect(chatHarness.sent).toHaveLength(0);

    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.sender).toEqual({ type: "user", userId: "owner-1" });
    expect(frame.content).toEqual(INITIAL_HANDOFF_CONTENT);
    expect(frame.settings).toEqual(INITIAL_HANDOFF_SETTINGS);

    act(() => {
      chatHarness.callbacks().onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        message: {
          role: "user",
          messageId: frame.messageId,
          sender: { type: "user", userId: "owner-1" },
          message: {
            kind: "user",
            content: INITIAL_HANDOFF_CONTENT,
            browserAnnotations: [],
          },
          timestamp: 3,
          sessionAnchor: null,
        },
      });
    });

    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs),
    ).toEqual([]);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("consumes an initial handoff after the send action is accepted", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toEqual([]);
    });

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });

    expect(chatHarness.sent).toHaveLength(1);
  });

  // `-MPLN`, the CLASS: every restoration path ends at one unconditional
  // `replaceDraftContent`, so any of them could overwrite a newer unsent
  // draft. The accepted-send pass makes it typical rather than rare - queueing
  // a send and carrying on typing is the ordinary way to use a queue - but the
  // guard belongs at the consumption point, where all four paths arrive.
  it("keeps a newer composer draft and states the restored prompt instead", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    // The user has started a different message while the send was in flight.
    const newerDraft = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "a newer thought" }],
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, newerDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    // The handoff still settles - the restoration was consumed, not stranded.
    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // ...and the newer draft is untouched. The older prompt's own durability
    // is `stateFailedSendRestoration`'s job, asserted at the store level.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(newerDraft);
  });

  // `-NRiY`: submittability is text OR image atoms, and `contentIsSubmittable`
  // is the shared answer. A plain-text reading calls an attachment-only draft
  // empty and this guard then overwrites images the user could have SENT -
  // content that cannot be retyped at all.
  it("keeps an attachment-only newer draft and states the restored prompt", async () => {
    registerWaitingChatHandoff();

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    const attachmentOnlyDraft = {
      type: "doc" as const,
      content: [
        {
          type: "imageAttachment" as const,
          attrs: {
            id: "image-newer",
            fileName: "newer.png",
            b64content: "zzz",
            mimeType: "image/png",
            size: 64,
            byHashEligible: true,
          },
        },
      ],
    };
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, attachmentOnlyDraft, null);
    });

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    await waitFor(() => {
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
      ).toMatchObject({ status: "failed" });
    });

    // The images survive - projecting to "" does not make them absent.
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(attachmentOnlyDraft);
  });

  it("marks rejected initial handoffs failed and restores the prompt", async () => {
    registerWaitingChatHandoff();
    // The shared fixture seeds a non-empty draft for the send tests. A chat
    // opened FROM a landing prompt has an empty composer - the prompt went to
    // the host, not to the draft - so this is the precondition the case is
    // named for. With text already there the prompt is stated instead, which
    // the sibling test above pins.
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          CHAT_ADDRESS,
          { type: "doc", content: [{ type: "paragraph" }] },
          null,
        );
    });

    renderChatTile();
    await advanceLegendListTime(0);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });

    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");

    act(() => {
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: frame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Only the agent owner can perform this action.",
        code: "NOT_OWNER",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toMatchObject({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Initial landing prompt" }],
        },
      ],
    });
    const failed = Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )[0];
    expect(failed).toMatchObject({ status: "failed" });
    // CONTAINS, not equals. `failureReason` carries the restoration's reason,
    // which is a COMPOSED statement - the host's sentence plus whatever
    // qualifications the send inherited (drift, delivery, worktree). Its exact
    // text is owned by `chat-queue-reconciler` and asserted there; pinning the
    // whole string here made this tile test fail for a qualification firing
    // correctly one layer down.
    expect(failed.failureReason).toContain(
      "Only the agent owner can perform this action.",
    );
  });

  it("does not send an initial handoff while the chat opens read-only", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("viewer", []);
    registerWaitingChatHandoff();

    renderChatTile();

    await waitForChatTileLoaded();

    expect(chatHarness.sent).toHaveLength(0);
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs)[0],
    ).toMatchObject({
      status: "waitingChat",
      chatId: CHAT_ARTIFACT.id,
    });
    expect(await screen.findByText("Read-only viewer.")).not.toBeNull();
  });

  it("keeps another computer's chat read-only after the app moves to the pool", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);

    renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
    await waitForChatTileLoaded();
    const chatTile = screen.getByTestId("chat-tile");
    const chatTileQueries = within(chatTile);
    const chatTileSurfaceSelector = `[data-node-id="${CHAT_ARTIFACT.id}"]`;
    const chatTileSurface = chatTile.parentElement?.closest(
      chatTileSurfaceSelector,
    );
    if (!(chatTileSurface instanceof HTMLElement)) {
      throw new Error("expected the outer chat tile surface");
    }
    const chatTileSurfaceQueries = within(chatTileSurface);
    expect(chatTileSurface.getAttribute("data-node-id")).toBe(CHAT_ARTIFACT.id);
    const sendDisabled = (): boolean => {
      const button = chatTileQueries.getByRole("button", { name: "Send" });
      if (!(button instanceof HTMLButtonElement))
        throw new Error("expected a Send button");
      return button.disabled;
    };
    expect(sendDisabled()).toBe(false);
    expect(chatTileQueries.getByText("Host chat content")).not.toBeNull();
    const ownerChatHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (ownerChatHandle === null) {
      throw new Error("expected the owner-served chat handle");
    }
    expect(
      effectiveChatAccessVerdict(ownerChatHandle.store.getState()),
    ).toEqual({ kind: "allowed" });
    expect(ownerChatHandle.store.getState().access?.canAct).toBe(true);

    const controller = getEpicSessionController();
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        HOST_ID,
      );
    });
    const originalTaskHandle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (originalTaskHandle === null) {
      throw new Error("expected the computer-served task handle");
    }
    const poolSessions = installCompletePoolTaskWorker();
    expect(sendDisabled()).toBe(false);
    loseComputerAndMoveTaskToPool(authority);
    await waitFor(() => {
      expect(poolSessions).toHaveLength(1);
      expect(poolSessions[0]?.status).not.toBeNull();
      expect(poolSessions[0]?.state).not.toBeNull();
    });
    const poolSession = poolSessions.at(0);
    if (
      poolSession === undefined ||
      poolSession.status === null ||
      poolSession.state === null
    ) {
      throw new Error("expected the replacement pool task lanes");
    }
    const { status, state } = poolSession;
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(poolTaskStatusSnapshot("pool-chat-epoch"), true);
      state.onSnapshot(poolTaskStateSnapshot("pool-chat-epoch"));
    });
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        POOL_HOST_ID,
      );
      expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBe(
        originalTaskHandle,
      );
    });
    await waitFor(() => {
      const poolChatHandle = __getChatSessionRegistryForTests()
        .listHandles()
        .find(
          (handle) =>
            handle.epicId === EPIC_ID &&
            handle.chatId === CHAT_ARTIFACT.id &&
            handle.servingHostId === POOL_HOST_ID,
        );
      expect(poolChatHandle).toBeDefined();
      expect(
        poolChatHandle === undefined
          ? null
          : effectiveChatAccessVerdict(poolChatHandle.store.getState()),
      ).toEqual({ kind: "refused", code: "read-only-pool" });
      expect(poolChatHandle?.store.getState().snapshotLoaded).toBe(true);
    });
    const currentChatTile = chatTileSurfaceQueries.getByTestId("chat-tile");
    expect(chatTileSurface.isConnected).toBe(true);
    expect(
      currentChatTile.parentElement?.closest(chatTileSurfaceSelector),
    ).toBe(chatTileSurface);
    const currentChatTileQueries = within(currentChatTile);
    expect(
      currentChatTileQueries.getByText("Host chat content"),
    ).not.toBeNull();
    expect(
      currentChatTileQueries.queryByRole("button", { name: "Send" }),
    ).toBeNull();
    const composerEditor =
      currentChatTileQueries.queryByTestId("composer-editor");
    expect(composerEditor?.getAttribute("contenteditable")).not.toBe("true");
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("does not send from an ownerless chat after the computer moves the task to the pool", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    const sandboxHostId = "ownerless-chat-sandbox";
    offerPersonalSandbox(authority, sandboxHostId, "ownerless-chat-sandbox-id");
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });

    renderChatTile();
    await waitForChatTileLoaded();
    const ownerlessChatHandle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (ownerlessChatHandle === null) {
      throw new Error("expected the ownerless computer chat handle");
    }
    expect(
      effectiveChatAccessVerdict(ownerlessChatHandle.store.getState()),
    ).toEqual({ kind: "allowed" });
    expect(screen.getByText("Host chat content")).not.toBeNull();
    const tileSurface = screen
      .getByTestId("chat-tile")
      .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`);
    const editor = screen.getByTestId("composer-editor");
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) =>
          type === "text/plain" ? "ownerless pending draft" : "",
      },
    });
    expect(editor.textContent).toBe("ownerless pending draft");
    const pendingBeforeLoss =
      ownerlessChatHandle.store.getState().pendingUserMessages;
    const controller = getEpicSessionController();
    const originalTaskHandle = __getOpenEpicRegistryForTests().get(EPIC_ID);
    if (originalTaskHandle === null) {
      throw new Error("expected the computer-served task handle");
    }
    const poolSessions = installCompletePoolTaskWorker();
    loseComputerAndMoveTaskToPool(authority);
    await waitFor(() => {
      expect(poolSessions).toHaveLength(1);
      expect(poolSessions[0]?.status).not.toBeNull();
      expect(poolSessions[0]?.state).not.toBeNull();
    });
    const poolSession = poolSessions.at(0);
    if (
      poolSession === undefined ||
      poolSession.status === null ||
      poolSession.state === null
    ) {
      throw new Error("expected the replacement pool task lanes");
    }
    const { status, state } = poolSession;
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(poolTaskStatusSnapshot("pool-chat-epoch"), true);
      state.onSnapshot(poolTaskStateSnapshot("pool-chat-epoch"));
    });
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId).toBe(
        POOL_HOST_ID,
      );
      expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBe(
        originalTaskHandle,
      );
    });
    expect(ownerlessChatHandle.store.getState().connectionStatus).toBe(
      "closed",
    );
    expect(tileSurface).not.toBeNull();
    expect(
      screen
        .getByTestId("chat-tile")
        .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`),
    ).toBe(tileSurface);
    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(screen.getByTestId("chat-dead-tile-chat-1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.queryByTestId("composer-editor")?.getAttribute("contenteditable"),
    ).not.toBe("true");
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    await waitFor(() => {
      expect(
        poolComposerActionsTestState.auth.createSandbox,
      ).toHaveBeenCalledOnce();
      expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    });
    const fallback = fleetHost("fallback-computer", "remote");
    act(() => {
      authority.publishFleet([...authority.fleetComputers(), fallback], null);
      authority.connectComputer(fallback.hostId);
      authority.finishReturnDamping();
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: fallback.hostId,
    });
    expect(
      screen
        .getByTestId("chat-tile")
        .closest(`[data-node-id="${CHAT_ARTIFACT.id}"]`),
    ).toBe(tileSurface);
    expect(screen.getByText("Host chat content")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    const disabledSend = screen.getByRole("button", { name: "Send" });
    expect(disabledSend.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(disabledSend);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      ),
    ).toBe(ownerlessChatHandle);
    expect(
      __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        sandboxHostId,
      ),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
    expect(ownerlessChatHandle.store.getState().pendingUserMessages).toEqual(
      pendingBeforeLoss,
    );
  });

  it("keeps a composing word's message box out of an inert record when the hosted session turns read-only, until the word ends", async () => {
    prepareShortChat();
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    const instanceId = CHAT_ARTIFACT.instanceId;
    onTestFinished(() => {
      cleanup();
      resetTileSurfaceMembershipForTesting();
      resetTileSurfaceEnvironmentRegistryForTesting();
      resetTileSurfaceGeometryCoordinatorForTesting();
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });
    useEpicCanvasStore.setState({
      tabsById: {
        "tab-1": { tabId: "tab-1", epicId: EPIC_ID, name: "Epic" },
      },
      canvasByTabId: {
        "tab-1": {
          root: canvasPane("p1", [instanceId]),
          activePaneId: "p1",
          tilesByInstanceId: { [instanceId]: CHAT_ARTIFACT },
          sizesByGroupId: {},
        },
      },
      openTabOrder: ["tab-1"],
      activeTabId: "tab-1",
    });
    useTabsStore.setState((state) => ({
      ...state,
      items: [
        {
          kind: "tab" as const,
          id: "tab:epic:tab-1",
          ref: { kind: "epic" as const, id: "tab-1" },
        },
      ],
      activeItemId: "tab:epic:tab-1",
      stripOrder: [{ kind: "epic" as const, id: "tab-1" }],
    }));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileProviders(
        queryClient,
        <StableTileSurfaceHost
          renderRecordBody={() => (
            <ChatTile
              node={CHAT_ARTIFACT}
              viewTabId="tab-1"
              tileId="p1"
              isActive
            />
          )}
        />,
        CHAT_ARTIFACT.hostId,
      ),
    );
    const publish = (readOnly: boolean): void => {
      act(() => {
        publishTileSurfaceEnvironment(
          buildSyntheticTileSurfaceEnvironment(instanceId, {
            identity: {
              instanceId,
              tileKind: "chat",
              contentId: CHAT_ARTIFACT.id,
              epicId: EPIC_ID,
              hostId: CHAT_ARTIFACT.hostId,
            },
            presentation: {
              topLevelVisible: true,
              topLevelFocused: true,
              readOnly,
            },
          }),
        );
      });
    };
    publish(false);
    const editor = await screen.findByTestId("composer-editor");
    await settleLegendList();
    expect(editor.closest("[inert]")).toBeNull();
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));

    publish(true);

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.closest("[inert]")).toBeNull();

    fireEvent.compositionEnd(editor);
    await waitFor(() => {
      expect(editor.closest("[inert]")).not.toBeNull();
    });
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("shows the pool actions at once when the cloud starts serving and no word is being composed", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    renderChatTile();
    await waitForChatTileLoaded();
    expect(screen.getByTestId("composer-editor")).not.toBeNull();

    loseComputerAndMoveTaskToPool(authority);

    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("keeps the message box until a composing word reaches the draft, then shows the pool actions", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");

    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));
    loseComputerAndMoveTaskToPool(authority);

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    const send = screen.getByRole("button", { name: "Send" });
    expect(
      send instanceof HTMLButtonElement &&
        (send.disabled || send.getAttribute("aria-disabled") === "true"),
    ).toBe(true);

    fireEvent.compositionEnd(editor);
    expect(
      await screen.findByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(
      JSON.stringify(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ),
    ).toContain("composedword");
  });

  it.each(["without a question", "with a pending simple question"] as const)(
    "keeps an owner-tagged chat's message box while a word is composed as its owner dies and the chat moves to a pool session that has not answered, until the word is in (%s)",
    async (question) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(SEED, "editor");
      chatHarness.install("owner", []);
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      useComposerDraftStore.setState({ drafts: {} });
      const authority = startChatTileLossAuthority(HOST_ID);
      renderChatTileWithNode({ ...CHAT_ARTIFACT, ownerUserId: "owner-1" });
      await waitForChatTileLoaded();
      if (question === "with a pending simple question") {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [],
            settings: null,
            messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
            activeTurn: runningActiveTurn(),
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          });
        });
        await screen.findByRole("region", { name: "Question from the agent" });
      }
      const editor = screen.getByTestId("composer-editor");
      const paragraph = editor.querySelector("p");
      if (paragraph === null) throw new Error("expected the editor paragraph");
      // What the tab body reads to hold its swap to the copy, by this tile's id.
      const tabBodyReads = renderHook(() =>
        useChatTileComposing(CHAT_ARTIFACT.instanceId),
      );
      expect(tabBodyReads.result.current).toBe(false);

      fireEvent.compositionStart(editor);
      paragraph.appendChild(document.createTextNode("composedword"));
      chatHarness.installDeferred();
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      act(() => {
        authority.goCold(HOST_ID);
      });
      await completePoolTask(poolTask);

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(tabBodyReads.result.current).toBe(true);

      fireEvent.compositionEnd(editor);
      await waitFor(() => {
        expect(
          __getChatSessionRegistryForTests()
            .listHandles()
            .some((handle) => handle.servingHostId === POOL_HOST_ID),
        ).toBe(true);
      });
      await waitFor(() => {
        expect(screen.queryByTestId("composer-editor")).toBeNull();
      });
      expect(tabBodyReads.result.current).toBe(false);
      expect(chatDraftPlainText()).toBe("composedword");
    },
  );

  function openChatBeforeComputerLoss(pool: boolean) {
    return openChatOnComputer(pool, "remote");
  }

  async function openChatOnComputer(pool: boolean, owner: "remote" | "local") {
    poolChatRoutingTestState.enabled = pool;
    poolChatRoutingTestState.directoryEnabled = pool;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    harness.teardown();
    chatHarness.teardown();
    harness.install(pool ? null : SEED, "editor");
    chatHarness.installDeferred();
    setLegendListScrollContainerScrollHeightOverride(700);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, owner)],
      localHostId: owner === "local" ? HOST_ID : null,
      readyComputers: [HOST_ID],
      authenticatedSessions: true,
      pool: "ready",
    });
    poolChatRoutingTestState.authority = authority;
    const view = renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      ownerUserId: "owner-1",
    });
    await advanceLegendListTime(0);
    const content = async (messageText: string, canAct: boolean) => {
      act(() => {
        const callbacks = chatHarness.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        const frame = poolWindowedSnapshot({
          ownerUserId: "owner-1",
          messageText,
          canAct,
        });
        callbacks.onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            worktreeBinding: canAct ? testWorktreeBinding() : null,
          },
        });
      });
      await settleLegendList();
    };
    await content("Computer copy", true);
    fireEvent.paste(screen.getByTestId("composer-editor"), {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "kept words" : ""),
      },
    });
    return { authority, content, view };
  }

  it("keeps an offline computer's transcript until the cloud's copy is there, and keeps the box's text", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const connect = () =>
      screen.getByRole("button", { name: "Connect a computer" });

    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);

    expect(screen.getByText("Computer copy")).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(connect()).toBeTruthy();

    await content("Cloud copy", false);

    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText("Computer copy")).toBeNull();
    expect(connect()).toBeTruthy();
    expect(
      screen.queryByText("Reconnecting to your computer. Sending is paused."),
    ).toBeNull();
    expect(chatDraftPlainText()).toBe("kept words");
  });

  it("keeps approvals and dock controls active while the chat stream is still open during a restart", async () => {
    dockChat.forced = true;
    const { authority } = await openChatOnComputer(true, "local");
    act(() => {
      const callbacks = chatHarness.callbacks();
      callbacks.onQueueChanged({
        kind: "queueChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        queue: { status: "running", items: [queuedBeforeFirstTurn] },
      });
      callbacks.onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });
    await advanceLegendListTime(0);
    const expectControls = () => {
      for (const name of [
        "Approve",
        "Edit queued message",
        "Delete queued message",
      ]) {
        expect(
          screen.getByRole("button", { name }).hasAttribute("disabled"),
        ).toBe(false);
      }
    };
    expectControls();
    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
    });
    expect(screen.getByText("Reconnecting to your computer.")).toBeTruthy();
    expectControls();
  });

  it.each([
    "local",
    "remote",
    "missing entry",
    "missing lease",
    "closed with missing entry",
  ] as const)(
    "keeps the live owner editor through a short restart with %s",
    async (kind) => {
      const { authority, content } = await openChatOnComputer(
        true,
        kind === "remote" ? "remote" : "local",
      );
      const editor = screen.getByTestId("composer-editor");
      const check = async () => {
        await advanceLegendListTime(0);
        expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Connect a computer" }),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Start a sandbox" }),
        ).toBeNull();
        expect(
          screen.queryByText(
            /Read-only viewer|showing the last published copy/i,
          ),
        ).toBeNull();
      };
      act(() =>
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
      // A restart announcement can end before the last socket is lost.
      if (kind === "local") {
        act(() => {
          authority.expectRestart(HOST_ID);
          authority.loseSession(HOST_ID);
        });
        await check();
        act(() => {
          authority.connectComputer(HOST_ID);
        });
        await check();
      }
      act(() => {
        authority.loseSession(HOST_ID);
      });
      await check();
      if (kind === "closed with missing entry") {
        act(() =>
          closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
        );
        await check();
      }
      const directory =
        kind === "missing entry" || kind === "closed with missing entry"
          ? vi
              .spyOn(MOCK_HOST_DIRECTORY, "findById")
              .mockImplementation((id) =>
                id === HOST_ID ? null : readAuthorityDirectoryEntry(id),
              )
          : null;
      act(() => {
        authority.stopComputer(
          HOST_ID,
          kind === "missing lease" ? "selection-first" : "snapshot",
        );
        publishPoolDirectoryChange();
      });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(
        authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
          ?.status,
      ).toBe("dead");
      await check();
      await advanceLegendListTime(16500);
      await check();
      act(() => authority.connectOtherWindowFirst(HOST_ID));
      await check();
      act(() => {
        authority.advance(11_000);
      });
      await advanceLegendListTime(11_000);
      await check();
      directory?.mockRestore();
      act(() => {
        authority.connectComputer(HOST_ID);
        publishPoolDirectoryChange();
      });
      await check();
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await check();
      await content("Fresh computer snapshot", true);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("kept words");
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("allows a fresh wait for a second restart after the chat fully recovered", async () => {
    const { authority, content } = await openChatOnComputer(true, "local");
    const editor = screen.getByTestId("composer-editor");
    const lose = () => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      authority.loseSession(HOST_ID);
    };
    act(lose);
    await advanceLegendListTime(0);
    act(() => {
      authority.advance(20_000);
      authority.connectComputer(HOST_ID);
    });
    await content("Returned between restarts", true);
    act(() => {
      authority.advance(65_000);
      lose();
      authority.stopComputer(HOST_ID, "snapshot");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.advance(5_000);
    });
    await advanceLegendListTime(0);
    expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
    expect(editor.textContent).toContain("kept words");
    act(() => {
      authority.advance(85_000);
    });
    await advanceLegendListTime(0);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("releases a closed editor on time when only the other window has reconnected", async () => {
    const { authority, content } = await openChatOnComputer(true, "local");
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    const directory = vi
      .spyOn(MOCK_HOST_DIRECTORY, "findById")
      .mockImplementation((id) =>
        id === HOST_ID ? null : readAuthorityDirectoryEntry(id),
      );
    act(() => {
      authority.stopComputer(HOST_ID, "snapshot");
      publishPoolDirectoryChange();
    });
    const advance = async (ms: number) => {
      act(() => {
        authority.advance(ms);
      });
      await advanceLegendListTime(ms);
    };
    await advance(16_500);
    act(() => authority.connectOtherWindowFirst(HOST_ID));
    await advance(73_499);
    expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
    await advance(1);
    expect(
      authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
    ).toBe("ready");
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    await content("Published copy after a sibling reconnects", false);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("kept words");
    directory.mockRestore();
    act(() => {
      authority.connectComputer(HOST_ID);
      publishPoolDirectoryChange();
    });
    await advanceLegendListTime(0);
    await content("Back on the computer", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps the live editor when a local team computer is briefly listed as remote during restart", async () => {
    const team = { kind: "team", id: "team-1", name: "Team" } as const;
    const listComputer = (kind: "local" | "remote") => {
      const entry =
        kind === "local" ? MOCK_HOST_ENTRY : remoteEntry(HOST_ID, null);
      directoryListTestState.entries = [{ ...entry, owner: team }];
    };
    listComputer("local");
    const { authority, content } = await openChatOnComputer(true, "local");
    const editor = screen.getByTestId("composer-editor");
    const expectEditor = async () => {
      await advanceLegendListTime(0);
      expect(screen.queryByTestId("composer-editor") === editor).toBe(true);
      expect(editor.textContent).toContain("kept words");
      expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
      expect(
        __getChatSessionRegistryForTests()
          .listHandles()
          .some((handle) => handle.servingHostId === POOL_HOST_ID),
      ).toBe(false);
    };
    const publish = (kind: "local" | "remote") => {
      listComputer(kind);
      authority.publishFleet(
        [{ ...fleetHost(HOST_ID, kind), teamOwned: true }],
        kind === "local" ? HOST_ID : null,
      );
      publishPoolDirectoryChange();
      expect(MOCK_HOST_DIRECTORY.findById(HOST_ID)).toMatchObject({
        hostId: HOST_ID,
        kind,
        owner: team,
      });
    };
    // The desktop recorded a brief expected restart, then a live session
    // and a new loss. Discovery changed 11 ms after that loss.
    act(() => {
      publish("local");
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
    });
    await expectEditor();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await expectEditor();
    act(() => {
      authority.loseSession(HOST_ID);
    });
    await expectEditor();
    act(() => {
      authority.advance(11);
      publish("remote");
    });
    await expectEditor();
    // Three refusals in 252 ms, then 19 more in the next 447 ms.
    for (const delay of [489, 55, 197]) {
      act(() => {
        authority.advance(delay);
        authority.refuseDial(HOST_ID);
      });
      await expectEditor();
    }
    act(() => {
      authority.advance(447);
      for (let i = 0; i < 19; i++) authority.refuseDial(HOST_ID);
    });
    expect(
      authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
    ).toBe("dead");
    await expectEditor();
    act(() => {
      authority.advance(9624);
      publish("local");
    });
    await expectEditor();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await expectEditor();
    await content("New session after restart", true);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.textContent).toContain("kept words");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("falls back after three relay absence reports even during an announced restart", async () => {
    const { authority, content } = await openChatOnComputer(true, "remote");
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    for (let i = 0; i < 3; i++) {
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      act(() => {
        if (i !== 0) authority.advance(15_000);
        authority.reportAbsent(HOST_ID);
      });
      await advanceLegendListTime(0);
    }
    expect(
      authority.snapshot().leases.find((l) => l.hostId === HOST_ID)?.status,
    ).toBe("restarting-expected");
    expect(
      __getChatSessionRegistryForTests()
        .listHandles()
        .some((handle) => handle.servingHostId === POOL_HOST_ID),
    ).toBe(true);
    await content("Copy after confirmed absence", false);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(screen.getByText("Copy after confirmed absence")).toBeTruthy();
    expect(chatDraftPlainText()).toBe("kept words");
  });

  it("ends an open editor's wait on the original session deadline even when the lease is already dead", async () => {
    const { authority, content } = await openChatOnComputer(true, "local");
    const editor = screen.getByTestId("composer-editor");
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      authority.stopComputer(HOST_ID, "snapshot");
      authority.advance(89_999);
    });
    await advanceLegendListTime(0);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    act(() => {
      authority.advance(1);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy after expiry", false);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(chatDraftPlainText()).toBe("kept words");
  });

  async function restartChatComputer(drop: "reconnecting" | "closed") {
    const { authority, content } = await openChatOnComputer(true, "local");
    const editor = screen.getByTestId("composer-editor");
    const expectEditor = () => {
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("kept words");
      expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
    };

    act(() => {
      authority.expectRestart(HOST_ID);
      authority.loseSession(HOST_ID);
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(
      authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
        ?.status,
    ).toBe("restarting-expected");
    expectEditor();

    act(() => {
      if (drop === "closed")
        closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
      else
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
    });
    expectEditor();
    return { authority, content, editor, expectEditor };
  }

  it("keeps an open live chat editor while its computer returns, until a fresh snapshot", async () => {
    const { authority, content, editor, expectEditor } =
      await restartChatComputer("closed");
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(0);
    expect(
      authority.snapshot().leases.find((lease) => lease.hostId === HOST_ID)
        ?.status,
    ).toBe("ready");
    expectEditor();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await content("Computer snapshot after return", true);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.textContent).toContain("kept words");
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it.each(["directory-removed", "computer-dead", "signed-out"] as const)(
    "ends the open chat's reconnecting state on %s",
    async (ending) => {
      const { authority, content } = await restartChatComputer("reconnecting");
      act(() => {
        if (ending === "directory-removed") authority.publishFleet([], null);
        else if (ending === "computer-dead") authority.goCold(HOST_ID);
        else useAuthStore.getState().setSignedOut();
      });
      await advanceLegendListTime(0);

      if (ending === "signed-out") {
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        return;
      }
      await content("Pool copy after owner ended", false);
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Connect a computer" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Start a sandbox" }),
      ).toBeTruthy();
      expect(chatDraftPlainText()).toBe("kept words");
    },
  );

  function closeComputerStream(
    owner: ChatStreamCallbacks,
    code:
      | "UNAUTHORIZED"
      | "TEAM_MEMBER_REMOVED"
      | "EPIC_ACCESS_DENIED"
      | "TEAM_MEMBERSHIP_REQUIRED"
      | "INCOMPATIBLE"
      | null,
  ) {
    owner.onConnectionStatus(
      "closed",
      code !== null
        ? {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code,
              retryable: false,
              reason: "The computer restarted",
              ...(code === "TEAM_MEMBERSHIP_REQUIRED"
                ? { doorReason: "membership_removed" as const }
                : {}),
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          }
        : null,
      null,
      null,
    );
  }

  async function holdCopyAcrossComputerRestart(
    code: Parameters<typeof closeComputerStream>[1],
  ) {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(87);
    act(() => closeComputerStream(owner, code));
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    return { before, content, authority };
  }

  it("shows the returning computer's owner a reconnect notice without Clone until the live snapshot", async () => {
    await holdCopyAcrossComputerRestart("UNAUTHORIZED");
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(screen.getByText(/Reconnecting to/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });

  it("keeps the returning computer's owner out of viewer mode when the next stream drops just after a snapshot", async () => {
    const { authority, content } = await holdCopyAcrossComputerRestart(
      "TEAM_MEMBER_REMOVED",
    );
    await content("First return", true);
    const live = chatHarness.callbacks();
    await advanceLegendListTime(8);
    act(() => {
      closeComputerStream(live, "TEAM_MEMBER_REMOVED");
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Second cloud copy", false);
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    });
    await advanceLegendListTime(5000);
    expect(
      screen.getByText("Reconnecting to your computer. Sending is paused."),
    ).toBeTruthy();
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
    await advanceLegendListTime(60_000);
    const stalled = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(stalled + 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expectComputerWritePaused();
    await content("Second return", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it.each([
    "UNAUTHORIZED",
    "TEAM_MEMBER_REMOVED",
    "EPIC_ACCESS_DENIED",
  ] as const)(
    "opens a fresh stream for the returning computer after %s and restores the draft",
    async (code) => {
      const { before, content } = await holdCopyAcrossComputerRestart(code);
      expect(chatHarness.streamCreations()).toBe(before + 1);
      await content("After restart", true);
      expect(screen.getByText("After restart")).toBeTruthy();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("recovers a returning computer after Retry was spent before switching to the copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const deny = () =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
    act(deny);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(deny);
    await advanceLegendListTime(0);
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const before = chatHarness.streamCreations();
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    expectComputerWritePaused();
    await content("Back on owner", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("tries a closed stream only once per returning computer even if refused again", async () => {
    const { before } = await holdCopyAcrossComputerRestart(null);
    expect(chatHarness.streamCreations()).toBe(before + 1);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await settleLegendList();
    expect(chatHarness.streamCreations()).toBe(before + 1);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(screen.queryByText(/Reconnecting to your computer/u)).toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("returns from the copy when the returning computer's old stream closes after ready", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    act(() => {
      owner.onConnectionStatus("reconnecting", null, null, null);
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    act(() => {
      owner.onConnectionStatus("open", null, null, null);
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => closeComputerStream(owner, "TEAM_MEMBER_REMOVED"));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    await content("New live chat", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it("reopens the returning computer's own closed stream without a cloud copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(false);
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    const report = vi.fn();
    const stop = subscribeTeamMemberRemovedClose(report);
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    stop();
    expect(report).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(send);
    expect(chatHarness.sent).toHaveLength(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    const waiting = screen.getByRole("button", { name: "Send" });
    fireEvent.click(waiting);
    expect(chatHarness.sent).toHaveLength(0);
    expect(waiting.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    await content("Computer back", true);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    const ready = screen.getByRole("button", { name: "Send" });
    expect(ready).toHaveProperty("disabled", false);
    expect(ready.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
    expect(chatHarness.sent).toHaveLength(0);

    // A later ordinary reconnect follows the normal transport path.
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    await advanceLegendListTime(0);
    await content("Another connection", true);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("checks the returning computer when reopening a warm closed chat after missing the entire restart", async () => {
    const { authority, view, content } = await openChatBeforeComputerLoss(true);
    const owner = chatHarness.callbacks();
    const original = __getChatSessionRegistryForTests()
      .listHandles()
      .find((h) => h.servingHostId === HOST_ID);
    view.unmount();
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(owner, "TEAM_MEMBER_REMOVED");
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(original?.store.getState().fatalClose?.code).toBe(
      "TEAM_MEMBER_REMOVED",
    );
    expect(chatHarness.streamCreations()).toBe(1);
    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "reopened-chat",
      ownerUserId: "owner-1",
    });
    await advanceLegendListTime(0);
    expect(__getChatSessionRegistryForTests().listHandles()).toContain(
      original,
    );
    expect(chatHarness.streamCreations()).toBe(2);
    await content("Back in the same window", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it("respects a viewer verdict newer than the returning computer's owner snapshot", async () => {
    const { authority } = await openChatBeforeComputerLoss(true);
    act(() => {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    expect(screen.getByText("Read-only viewer.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("leaves the returning computer's own stream closed on confirmed membership removal", async () => {
    const { authority } = await openChatBeforeComputerLoss(true);
    act(() => {
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBERSHIP_REQUIRED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("observes an admission in the same turn as a returning computer's close", async () => {
    const { content } = await openChatBeforeComputerLoss(false);
    act(() => {
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    await content("Still a member", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["TEAM_MEMBER_REMOVED", "UNAUTHORIZED"] as const)(
    "keeps the returning computer notice instead of Clone when wake wins a late %s close",
    async (code) => {
      const { authority, content } = await openChatBeforeComputerLoss(true);
      const runner = new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      const resume = vi.spyOn(runner, "onSystemResumed");
      const dispose = subscribeChatSessionWakeRetry(runner);
      onTestFinished(dispose);
      const wake = resume.mock.calls.at(0)?.[0];
      if (!wake) throw new Error("missing wake listener");
      const revalidate = vi.spyOn(
        poolComposerActionsTestState.auth,
        "revalidateCurrentContext",
      );
      onTestFinished(() => revalidate.mockRestore());
      const original = chatHarness.callbacks();
      act(() => {
        authority.goCold(HOST_ID);
      });
      await advanceLegendListTime(0);
      await content("Cloud copy", false);
      act(() => {
        original.onConnectionStatus("reconnecting", null, null, null);
        wake({ backgroundedForMs: null, screenLocked: false });
        closeComputerStream(original, code);
        expect(chatHarness.streamCreations()).toBe(3);
        expect(revalidate).not.toHaveBeenCalled();
        authority.connectComputer(HOST_ID);
      });
      await advanceLegendListTime(0);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await advanceLegendListTime(0);
      expect(
        screen.getByText("Reconnecting to your computer. Sending is paused."),
      ).toBeTruthy();
      expect(screen.queryByText("Read-only viewer.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clone" })).toBeNull();
      await content("Actual viewer", false);
      expect(screen.getByText("Read-only viewer.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
    },
  );

  it.each(["focus", "admission", "Retry", "lease"] as const)(
    "checks task access once on %s after a returning computer denies the owner",
    async (signal) => {
      const { content, authority } = await openChatBeforeComputerLoss(false);
      const instance = processReleasedHosts.currentInstance(HOST_ID);
      const known = vi
        .spyOn(instance, "observed", "get")
        .mockReturnValue(signal === "focus" ? null : "original");
      onTestFinished(() => {
        known.mockRestore();
      });
      act(() =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
      );
      await advanceLegendListTime(60000);
      expect(
        screen.getByText("Couldn't check your access. Sending is paused."),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(chatHarness.streamCreations()).toBe(1);
      act(() => {
        appHostDoorObserver("different").admitted()();
        appHostDoorObserver(HOST_ID).admitted()();
      });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);
      if (signal === "focus") fireEvent.focus(window);
      if (signal === "Retry")
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      if (signal === "lease") {
        act(() => {
          authority.loseSession(HOST_ID);
        });
        await advanceLegendListTime(0);
        act(() => {
          authority.connectComputer(HOST_ID);
        });
      }
      if (signal === "admission") {
        known.mockReturnValue("replacement");
        act(() => {
          appHostDoorObserver(HOST_ID).admitted()();
        });
      }
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      act(() =>
        chatHarness.callbacks().onConnectionStatus("open", null, null, null),
      );
      await advanceLegendListTime(0);
      expectComputerWritePaused();
      await content("Allowed again", true);
      expect(
        screen.queryByText("Couldn't check your access. Sending is paused."),
      ).toBeNull();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    },
  );

  it.each(["new process", "new lease"] as const)(
    "keeps a returning computer check for a %s when the stopping process refuses twice",
    async (evidence) => {
      const { content, authority } = await openChatBeforeComputerLoss(false);
      const observed = vi
        .spyOn(processReleasedHosts.currentInstance(HOST_ID), "observed", "get")
        .mockReturnValue("stopping");
      onTestFinished(() => {
        observed.mockRestore();
      });
      const deny = () =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      act(deny);
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);
      expect(
        screen.getByText("Couldn't check your access. Sending is paused."),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      act(deny);
      await advanceLegendListTime(0);
      const admit = () => {
        appHostDoorObserver(HOST_ID).admitted()();
      };
      act(admit);
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      if (evidence === "new process") {
        observed.mockReturnValue("replacement");
        act(admit);
        act(admit);
      } else {
        act(() => {
          authority.loseSession(HOST_ID);
        });
        await advanceLegendListTime(0);
        act(() => {
          authority.connectComputer(HOST_ID);
        });
      }
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(3);
      await content("Owner again", true);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(screen.queryByTestId("chat-composer-access-denied")).toBeNull();
    },
  );

  it("withdraws a returning computer Retry when the task loses its editable role without an accessLost event", async () => {
    await openChatBeforeComputerLoss(false);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
    );
    await advanceLegendListTime(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
    const [owner] = __getChatSessionRegistryForTests().listHandles();
    if (!epic) throw new Error("Expected the open task");
    // Read the notice independently so an unrelated tile render cannot mask a missing subscription.
    const notice = renderHook(() => useChatAccessDenial(owner), {
      wrapper: ({ children }) => (
        <EpicSessionContext value={epic}>{children}</EpicSessionContext>
      ),
    });
    expect(notice.result.current).toBe("unconfirmed");
    act(() => {
      __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
        permissionRole: null,
        confirmedPermissionRole: null,
        snapshotLoaded: false,
        accessLost: false,
      });
    });
    await advanceLegendListTime(0);
    expect(notice.result.current).toBe("lost");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen.getByText("You no longer have access to this task."),
    ).toBeTruthy();
  });

  it("lets the returning computer's direct Retry replace a stalled read without granting writes", async () => {
    const { content } = await openChatBeforeComputerLoss(false);
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED"),
    );
    await advanceLegendListTime(0);
    fireEvent.focus(window);
    await advanceLegendListTime(0);
    const opened = () =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
    act(opened);
    await advanceLegendListTime(0);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await advanceLegendListTime(60000);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    expect(chatHarness.streamCreations()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    act(opened);
    await advanceLegendListTime(0);
    expectComputerWritePaused();
    await content("Granted", true);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["task loss", "second refusal"] as const)(
    "shows a returning computer's final access denial on %s and stops",
    async (reason) => {
      const { view } = await openChatBeforeComputerLoss(false);
      const deny = () =>
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      act(deny);
      await advanceLegendListTime(0);
      if (reason === "task loss") {
        act(() => {
          __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.setState({
            permissionRole: null,
            confirmedPermissionRole: null,
            accessLost: true,
          });
        });
      } else {
        fireEvent.focus(window);
        await advanceLegendListTime(0);
        expect(chatHarness.streamCreations()).toBe(2);
        act(deny);
      }
      await advanceLegendListTime(0);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      const editor = screen.getByTestId("composer-editor");
      expect(editor.getAttribute("contenteditable")).toBe("false");
      expect(editor.textContent).toContain("kept words");
      const count = chatHarness.streamCreations();
      act(() => {
        retryClosedChatSessions(
          __getChatSessionRegistryForTests().listHandles(),
          "wake-resume",
        );
      });
      if (reason === "second refusal") {
        view.unmount();
        renderChatTileWithNode({
          ...CHAT_ARTIFACT,
          instanceId: "after-task-denial",
          ownerUserId: "owner-1",
        });
        await advanceLegendListTime(0);
      }
      act(() => {
        appHostDoorObserver(HOST_ID).admitted()();
      });
      fireEvent.focus(window);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(count);
      expect(
        screen.getByText("You no longer have access to this task."),
      ).toBeTruthy();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("waits for another admission on a continuously ready returning computer and stops on a second refusal", async () => {
    const { view } = await openChatBeforeComputerLoss(true);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    onTestFinished(() => {
      visibility.mockRestore();
    });
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    act(() => {
      appHostDoorObserver("unrelated-host").admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(1);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expect(screen.getByTestId("chat-composer-reconnecting")).toBeTruthy();
    act(() =>
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED"),
    );
    await advanceLegendListTime(0);
    act(() => {
      appHostDoorObserver(HOST_ID).admitted()();
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    view.unmount();
    renderChatTileWithNode({
      ...CHAT_ARTIFACT,
      instanceId: "after-second-refusal",
      ownerUserId: "owner-1",
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
  });

  it.each(["TEAM_MEMBERSHIP_REQUIRED", "INCOMPATIBLE"] as const)(
    "keeps a returning computer's final %s refusal",
    async (code) => {
      const { before } = await holdCopyAcrossComputerRestart(code);
      expect(chatHarness.streamCreations()).toBe(before);
      expect(screen.queryByText(/Reconnecting to your computer/u)).toBeNull();
      expect(chatHarness.sent).toHaveLength(0);
    },
  );

  it("reads the returning computer to settle a pending send without replay to a viewer", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      owner.store.getState().sendMessage({
        content: sendable(PENDING_DRAFT_CONTENT),
        sender: { type: "user", userId: "owner-1" },
        settings: SESSION_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
      });
      authority.goCold(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    const sent = chatHarness.sent.at(-1);
    if (sent?.kind !== "send") throw new Error("expected a sent message");
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(3);
    await content("Access changed", false);
    expect(owner.store.getState().pendingActions).toEqual({});
    expect(readUnsentMessage(sent.messageId)).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
  });

  function expectComputerWritePaused() {
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      expect(
        owner.store.getState().sendMessage({
          content: sendable(PENDING_DRAFT_CONTENT),
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
        }),
      ).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);
  }

  it("lets Retry replace a returning computer read held after wake started it on the copy", async () => {
    const { authority, content } = await openChatBeforeComputerLoss(true);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    const original = chatHarness.callbacks();
    act(() => {
      authority.goCold(HOST_ID);
    });
    await advanceLegendListTime(0);
    await content("Cloud copy", false);
    act(() => {
      closeComputerStream(original, "TEAM_MEMBER_REMOVED");
      expect(retryClosedChatSessions([owner], "wake-resume")).toEqual([owner]);
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(60_000);
    expect(screen.getByText("Cloud copy")).toBeTruthy();
    const stalled = chatHarness.streamCreations();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(stalled + 1);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    expectComputerWritePaused();
    await content("Fresh after wake", true);
    expect(screen.getByTestId("composer-editor").textContent).toContain(
      "kept words",
    );
  });

  it.each(["TEAM_MEMBER_REMOVED", "UNAUTHORIZED"] as const)(
    "keeps a returning computer from replaying a send to a viewer when wake retries first after %s",
    async (code) => {
      const { authority, content } = await openChatBeforeComputerLoss(false);
      const owner = __getChatSessionRegistryForTests()
        .listHandles()
        .find((handle) => handle.servingHostId === HOST_ID);
      if (!owner) throw new Error("missing computer");
      act(() => {
        owner.store.getState().sendMessage({
          content: sendable(PENDING_DRAFT_CONTENT),
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: PENDING_DRAFT_CONTENT, browserAnnotations: [] },
        });
        authority.loseSession(HOST_ID);
        closeComputerStream(chatHarness.callbacks(), code);
      });
      const sent = chatHarness.sent.at(-1);
      if (sent?.kind !== "send") throw new Error("expected a sent message");
      act(() => {
        expect(retryClosedChatSessions([owner], "wake-resume")).toEqual([
          owner,
        ]);
      });
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      await content("Access changed", false);
      expect(chatHarness.sent).toHaveLength(1);
      expect(owner.store.getState().pendingActions).toEqual({});
      expect(readUnsentMessage(sent.messageId)).not.toBeNull();
    },
  );

  async function returnWithAcceptedRestore() {
    const { authority, content } = await openChatBeforeComputerLoss(false);
    const owner = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.servingHostId === HOST_ID);
    if (!owner) throw new Error("missing computer");
    act(() => {
      const clientActionId = owner.store
        .getState()
        .restoreCheckpoint("checkpoint-1", false);
      if (clientActionId === null) throw new Error("expected restore");
      chatHarness.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId,
        action: "restoreCheckpoint",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
      authority.loseSession(HOST_ID);
      closeComputerStream(chatHarness.callbacks(), "TEAM_MEMBER_REMOVED");
    });
    await advanceLegendListTime(0);
    act(() => {
      authority.connectComputer(HOST_ID);
    });
    await advanceLegendListTime(0);
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    await advanceLegendListTime(0);
    return { owner, content };
  }

  it("resumes an accepted restore on a returning computer's older person-write grant", async () => {
    const { owner } = await returnWithAcceptedRestore();
    chatHarness.usePersonWriteFrames();
    const first = chatHarness.sent.at(-1);
    const stream = chatHarness.callbacks();
    const frame = poolWindowedSnapshot({ canAct: true });
    const {
      accessVerdict: _verdict,
      chatRole: _role,
      publication: _publication,
      ...snapshot
    } = frame.snapshot;
    act(() =>
      stream.onWindowedSnapshot({
        ...frame,
        snapshot: {
          ...snapshot,
          chatKind: "bot",
          personWriteRefusal: {
            code: "CHAT_BEING_UPDATED",
            reason: "Updating",
          },
        },
      }),
    );
    await settleLegendList();
    expect(owner.store.getState().accessVerdict).toEqual({
      kind: "refused",
      code: "updating",
    });
    expect(chatHarness.sent).toEqual([first]);
    const grant = () =>
      stream.onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: "bot",
        personWriteRefusal: null,
      });
    act(() => {
      grant();
      grant();
    });
    expect(chatHarness.sent).toEqual([first, first]);
  });

  it.each(["grant", "viewer", "finished"] as const)(
    "settles a returning computer's accepted restore on a later %s without another snapshot",
    async (answer) => {
      const { owner } = await returnWithAcceptedRestore();
      const first = chatHarness.sent.at(-1);
      if (first?.kind !== "restoreCheckpoint")
        throw new Error("expected restore");
      const stream = chatHarness.callbacks();
      act(() => {
        stream.onWindowedSnapshot(
          poolWindowedSnapshot({
            canAct: true,
            chatRole: { kind: "historical", historical: { state: "updating" } },
            accessVerdict: { kind: "refused", code: "updating" },
          }),
        );
      });
      await settleLegendList();
      expect(chatHarness.sent).toHaveLength(1);
      expect(
        owner.store.getState().acceptedActions[first.clientActionId],
      ).toBeDefined();
      if (answer === "finished") {
        act(() =>
          stream.onRestoreCompleted({
            kind: "restoreCompleted",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            checkpointId: first.checkpointId,
            finishedAt: 3,
            results: [],
          }),
        );
        expect(
          owner.store.getState().acceptedActions[first.clientActionId],
        ).toBeUndefined();
      }
      const publish = () =>
        stream.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole: { kind: "bot" },
          accessVerdict:
            answer === "viewer"
              ? { kind: "refused", code: "not-owner" }
              : { kind: "allowed" },
          publication: { kind: "published" },
        });
      act(() => {
        publish();
        publish();
      });
      expect(chatHarness.sent).toEqual(
        answer === "grant" ? [first, first] : [first],
      );
      if (answer === "grant") {
        const state = owner.store.getState();
        expect(
          state.acceptedActions[first.clientActionId]?.connectionEpoch,
        ).toBe(state.connectionEpoch);
      }
    },
  );

  it("does not replay a checkpoint or a new press when the returning computer answers viewer", async () => {
    const { content } = await returnWithAcceptedRestore();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await content("Now a viewer", false);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("ends the hold on a composing word when the box loses focus, with the word in the draft", async () => {
    poolChatRoutingTestState.enabled = true;
    poolChatRoutingTestState.directoryEnabled = true;
    poolChatRoutingTestState.directoryConcluded = true;
    poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));
    loseComputerAndMoveTaskToPool(authority);
    expect(screen.getByTestId("composer-editor")).toBe(editor);

    // No compositionend ever comes: the keyboard left the box.
    fireEvent.blur(editor);

    expect(
      await screen.findByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("reads a word being composed into the draft when a sandbox's end takes the message box's place", async () => {
    directoryListTestState.entries = [
      {
        hostId: HOST_ID,
        label: "e2e-sbx-p1",
        kind: "remote",
        websocketUrl: "wss://sbx.example.com/rpc",
        version: "1.0.0",
        transportDialability: "dialable",
      },
    ];
    const authority = startChatTileLossAuthority(HOST_ID);
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    useComposerDraftStore.setState({ drafts: {} });
    renderChatTile();
    await waitForChatTileLoaded();
    const editor = screen.getByTestId("composer-editor");
    const paragraph = editor.querySelector("p");
    if (paragraph === null) throw new Error("expected the editor paragraph");
    fireEvent.compositionStart(editor);
    paragraph.appendChild(document.createTextNode("composedword"));

    // The sandbox ends mid-word; its line does not wait for the word.
    taskSandboxTestState.task = {
      kind: "ended",
      ended: {
        name: "e2e-sbx-p1",
        end: {
          state: "destroyed",
          destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
          cause: "verb",
          actor: "you",
          idleMinutes: null,
        },
      },
    };
    act(() => {
      authority.goCold(HOST_ID);
    });

    expect(
      await screen.findByText(
        "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(chatDraftPlainText()).toBe("composedword");
  });

  it("keeps a real disabled Send inert after the chat stream closes without a pool address", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(HOST_ID, "remote")],
      readyComputers: [HOST_ID],
      pool: "disabled",
    });
    poolChatRoutingTestState.authority = authority;
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("owner", []);
    renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected the owner chat handle");
    const pendingBeforeLoss = handle.store.getState().pendingUserMessages;
    act(() => {
      authority.loseSession(HOST_ID);
      chatHarness.callbacks().onConnectionStatus("closed", null, null, null);
    });

    const send = screen.getByRole("button", { name: "Send" });
    if (!(send instanceof HTMLButtonElement))
      throw new Error("expected a Send button");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    fireEvent.keyDown(send, { key: "Enter", code: "Enter" });
    expect(chatHarness.sent).toHaveLength(0);
    expect(handle.store.getState().pendingUserMessages).toEqual(
      pendingBeforeLoss,
    );
    expectPoolActionsAbsent();
  });

  it("lets a read-only environment viewer clone through the existing fork dialog", async () => {
    harness.teardown();
    chatHarness.teardown();
    harness.install(SEED, "editor");
    chatHarness.install("viewer", []);
    taskSandboxTestState.task = {
      kind: "sandbox",
      name: "Shared environment",
    };
    taskSandboxTestState.sandboxes = [
      sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: "Shared environment",
        environmentId: "env-team-shared",
      }),
    ];
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-2",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-2", username: "Viewer" },
    });

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(await screen.findByLabelText("Fork bot title")).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("gates pending interview controls from the host access role", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(
      await screen.findByText("Which path should we take?"),
    ).not.toBeNull();
    // A choice in a bot's conversation answers at once, so the owner's is
    // found enabled rather than picked.
    const ownerChoice = screen.getByRole("button", { name: "Option A" });
    if (!(ownerChoice instanceof HTMLButtonElement)) {
      throw new Error("expected the question's choice");
    }
    expect(ownerChoice.disabled).toBe(false);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: null,
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(screen.queryByText("Which path should we take?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Option A" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("derives owner controls and off-open viewer flags from accessVerdict rather than stale snapshot.access", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        canAct: false,
        accessVerdict: { kind: "allowed" },
        queueItems: [],
        settings: null,
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        activeTurn: runningActiveTurn(),
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
    });

    expect(
      await screen.findByText("Which path should we take?"),
    ).not.toBeNull();
    const choice = screen.getByRole("button", { name: "Option A" });
    if (!(choice instanceof HTMLButtonElement)) {
      throw new Error("expected the question's choice");
    }
    expect(choice.disabled).toBe(false);
    expect(screen.queryByText("Read-only viewer.")).toBeNull();

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    expect(screen.queryByText("Read-only viewer.")).toBeNull();
  });

  it("renders queued messages with compact row actions", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-same-turn",
        messageId: "message-same-turn",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "same_turn",
        status: "pending",
        targetTurnId: "turn-1",
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        kind: "prompt" as const,
        queueItemId: "queue-next-turn",
        messageId: "message-next-turn",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "fallback",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: "This input cannot be safely steered.",
        createdAt: 3,
        updatedAt: 3,
      },
    ];
    chatHarness.installWithSettings("owner", queueItems, QUEUED_SETTINGS);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.queryByTestId("queue-panel")).toBeNull();
    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByTestId("queued-message-header")).not.toBeNull();
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    expect(screen.queryByText(/After next tool/)).toBeNull();
    expect(screen.queryByText(/After current turn/)).toBeNull();
    expect(screen.queryByText("This turn")).toBeNull();
    expect(screen.queryByText("Up next")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Queued message delivery details",
      }),
    ).toBeNull();
    expect(getButtonByAriaLabel("Steer queued message now").disabled).toBe(
      true,
    );

    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: QUEUED_SETTINGS.harnessId,
          model: QUEUED_SETTINGS.model,
          profileId: null,
          userMessageId: "message-active",
          startedAt: 4,
          updatedAt: 4,
          reasoningEffort: QUEUED_SETTINGS.reasoningEffort,
          serviceTier: QUEUED_SETTINGS.serviceTier,
        },
      });
    });
    const nextTurnRow = screen.getAllByTestId("queued-message-row").at(1);
    if (nextTurnRow === undefined) {
      throw new Error("Expected a next-turn queued row");
    }
    const steerButton = nextTurnRow.querySelector(
      'button[aria-label="Steer queued message now"]',
    );
    if (!(steerButton instanceof HTMLButtonElement)) {
      throw new Error("Expected steer action to render as a button");
    }
    expect(steerButton.disabled).toBe(false);

    fireEvent.click(steerButton);

    expect(chatHarness.sent.at(-1)).toMatchObject({
      kind: "queueSteerNow",
      queueItemId: "queue-next-turn",
    });
  });

  describe("a bot's chat, a person's message waiting for its turn", () => {
    const REASON = "This input cannot be safely steered.";

    function waitingPrompt(
      id: string,
      changes: Partial<Extract<ChatQueuedItem, { kind: "prompt" }>>,
    ): ChatQueuedItem {
      return {
        kind: "prompt" as const,
        queueItemId: `queue-${id}`,
        messageId: `message-${id}`,
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "same_turn",
        status: "pending",
        targetTurnId: "turn-1",
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
        ...changes,
      };
    }

    const AGENT_PROMPT = waitingPrompt("agent", {
      message: {
        kind: "agent",
        content: QUEUED_CONTENT,
        fromAgentId: "agent-1",
        senderTitle: "Reviewer",
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Reviewer",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      delivery: "next_turn",
      targetTurnId: null,
      createdAt: 4,
      updatedAt: 4,
    });

    const TWO_WAITING: ChatQueuedItem[] = [
      waitingPrompt("same-turn", {}),
      waitingPrompt("fallback", {
        delivery: "next_turn",
        status: "fallback",
        targetTurnId: null,
        fallbackReason: REASON,
        createdAt: 3,
        updatedAt: 3,
      }),
    ];

    /** Her message as a bot's chat waits it: the host's downgrade to run next. */
    const NEXT_TURN_WAITING = waitingPrompt("one", {
      delivery: "next_turn",
      targetTurnId: null,
    });

    /**
     * What a waiting message of hers draws on its bubble: the thin bar of a
     * message the host has, over a bubble that is not faded. No bubble reads
     * "Sent · waiting for" the bot as text; only the row's hidden live region
     * does.
     */
    const waitingBars = (): HTMLElement[] => {
      expect(
        screen
          .queryAllByText(/^Sent · waiting for /u)
          .filter((line) => line.closest(".sr-only") === null),
      ).toHaveLength(0);
      return screen
        .queryAllByTestId("courier-sending-bar")
        .filter(
          (bar) =>
            bar.parentElement?.querySelector(
              "[data-courier-stamp-body].opacity-55",
            ) === null,
        );
    };

    async function openWith(items: ChatQueuedItem[]): Promise<void> {
      chatHarness.teardown();
      chatHarness.installWithSettings("owner", items, QUEUED_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
    }

    it("is a sent message waiting for the bot in the conversation, and no row in the queue", async () => {
      await openWith(TWO_WAITING);

      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(waitingBars()).toHaveLength(2);
      expect(screen.getAllByText("Queued prompt").length).toBeGreaterThan(0);
      // A message the host downgraded to run next says only that it waits.
      expect(screen.queryByText(REASON)).toBeNull();
    });

    it("is a queue row with Edit, Delete and Steer now in the Detailed view, and no waiting row", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWith([NEXT_TURN_WAITING]);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      for (const name of [
        "Edit queued message",
        "Delete queued message",
        "Steer queued message now",
      ]) {
        expect(screen.getAllByRole("button", { name })).toHaveLength(1);
      }
      expect(screen.queryByTestId("pause-queue-button")).toBeNull();
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
    });

    it("lists each of two waiting messages as its own queue row in the Detailed view", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWith(TWO_WAITING);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
      expect(screen.queryByText(REASON)).not.toBeNull();
    });

    it("moves from a waiting row to a queue row when the view switches to Detailed, and back out of the queue when it returns", async () => {
      const text = "Queued prompt";
      await openWith([NEXT_TURN_WAITING]);
      const shown = (): number =>
        Array.from(document.querySelectorAll("p, span")).filter(
          (element) =>
            element.textContent === text && element.children.length === 0,
        ).length;
      // The host's answer to the resnapshot a new view asks for.
      const hostAnswers = async (): Promise<void> => {
        act(() => {
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access: "owner",
            queueItems: [NEXT_TURN_WAITING],
            settings: QUEUED_SETTINGS,
            messages: [hostUserMessage()],
            activeTurn: runningActiveTurn(),
          });
        });
        await settleLegendList();
      };

      await waitFor(() => {
        expect(waitingBars()).toHaveLength(1);
      });
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(shown()).toBe(1);

      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      await hostAnswers();

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
      expect(shown()).toBe(1);

      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
      await hostAnswers();

      // The panel lets go of it at once. Its waiting row coming back is pinned
      // where the rows are made (rendered-messages-waiting-sends): jsdom draws
      // no rows in a conversation list that is mounted over a loaded chat.
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
    });

    function expectHeldQueueRow(): void {
      expect(
        screen.getByTestId("queued-message-status-badge").textContent,
      ).toBe("Paused");
      expect(
        screen.queryByRole("button", {
          name: /^(Pause|Resume(?: queue)?|Keep paused)$/,
        }),
      ).toBeNull();
    }

    it("shows a held human message in the conversation", async () => {
      await openWith([waitingPrompt("paused", { status: "paused" })]);

      expectNoQueueBlock("held message");
      expect(waitingBars()).toHaveLength(0);
      expect(
        screen.getByText("Held", { selector: '[aria-hidden="true"]' }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel held message" }),
      );
      expect(chatHarness.sent.at(-1)).toMatchObject({
        kind: "queueCancel",
        queueItemId: "queue-paused",
      });
    });

    it.each(["owner", "viewer"] as const)(
      "shows a held send once on its saved row for the %s",
      async (access) => {
        await openWith([]);
        const saved = hostUserMessage();
        act(() =>
          emitChatSnapshotWithMessages({
            callbacks: chatHarness.callbacks(),
            access,
            queueItems: [
              waitingPrompt("saved", {
                status: "paused",
                messageId: saved.messageId,
              }),
            ],
            settings: QUEUED_SETTINGS,
            messages: [saved],
            activeTurn: null,
          }),
        );
        await settleLegendList();
        expectNoQueueBlock("saved held send");
        expect(
          screen.getAllByText("Held", { selector: '[aria-hidden="true"]' }),
        ).toHaveLength(1);
        expect(screen.getAllByText("Host chat content").length).toBeGreaterThan(
          0,
        );
        expect(
          screen.queryAllByRole("button", { name: "Cancel held message" }),
        ).toHaveLength(access === "owner" ? 1 : 0);
      },
    );

    it("offers legacy Resume only when the complete transcript index excludes the queued prompt", async () => {
      const messageId = "persisted-legacy-prompt";
      const item = waitingPrompt("legacy", {
        messageId,
        delivery: "next_turn",
        status: "paused",
        targetTurnId: null,
      });
      await openWith([]);
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      const frame = poolWindowedSnapshot({ canAct: true });
      act(() => {
        chatHarness.callbacks().onWindowedSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            queue: { status: "paused", pausedReason: "user", items: [item] },
          },
        });
      });

      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      expect(handle.store.getState().transcriptDerived).not.toBeNull();
      const resumeButton = () =>
        screen.queryByRole("button", { name: "Resume queue" });

      const existingRow = {
        ...skeletonEntry("pool-window-message"),
        role: "user" as const,
      };
      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            rowCount: 2,
            skeleton: [existingRow, undefined],
            skeletonComplete: false,
            invalidated: false,
          },
        }));
      });
      expect(resumeButton()).toBeNull();

      const otherRow = {
        ...skeletonEntry("other-message"),
        role: "user" as const,
      };
      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            skeleton: [existingRow, otherRow],
            skeletonComplete: true,
            invalidated: true,
          },
        }));
      });
      expect(resumeButton()).toBeNull();

      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, invalidated: false },
        }));
      });
      expect(resumeButton()).not.toBeNull();

      act(() => {
        handle.store.setState((session) => ({
          transcriptWindow: {
            ...session.transcriptWindow,
            skeleton: [
              existingRow,
              { ...skeletonEntry(messageId), role: "user" },
            ],
          },
        }));
      });
      expect(
        handle.store
          .getState()
          .messages.some((message) => message.messageId === messageId),
      ).toBe(false);
      expect(screen.getByTestId("queued-message-row")).not.toBeNull();
      expect(resumeButton()).toBeNull();
    });

    it("draws nothing of an agent's message waiting to run: no queue row, no queue section and no Sending", async () => {
      await openWith([AGENT_PROMPT]);

      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    });

    it("lists an agent's waiting message as one queue row in the Detailed view, with no Sending", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWith([AGENT_PROMPT]);

      expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
      expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      expect(screen.queryAllByText(/Sending/)).toHaveLength(0);
    });

    it("hides a paused agent message in the conversation", async () => {
      await openWith([{ ...AGENT_PROMPT, status: "paused" }]);

      expectNoQueueBlock("held agent message");
      expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    });

    it("keeps all three human sends in the conversation and hides the agent row", async () => {
      await openWith([
        ...TWO_WAITING,
        AGENT_PROMPT,
        waitingPrompt("paused", { status: "paused", createdAt: 5 }),
      ]);

      expectNoQueueBlock("mixed queue");
      expect(waitingBars()).toHaveLength(2);
      expect(
        screen.getAllByRole("button", { name: "Cancel held message" }),
      ).toHaveLength(1);
    });

    function shellOutput(
      id: string,
      changes: Partial<Extract<ChatQueuedItem, { kind: "managed-command" }>>,
    ): ChatQueuedItem {
      return {
        kind: "managed-command" as const,
        queueItemId: `queue-${id}`,
        commandId: `command-${id}`,
        hostId: null,
        description: "bun test",
        monitoring: true,
        delivery: "same_turn",
        targetTurnId: "turn-1",
        status: "pending",
        createdAt: 6,
        updatedAt: 6,
        ...changes,
      };
    }

    const TWO_SHELL_OUTPUTS: ChatQueuedItem[] = [
      shellOutput("shell-a", {}),
      shellOutput("shell-b", { createdAt: 7, updatedAt: 7 }),
    ];

    /** The host's snapshot with an open question card over the given queue. */
    async function openWithQuestion(items: ChatQueuedItem[]): Promise<void> {
      chatHarness.teardown();
      chatHarness.installWithSettings("owner", items, SESSION_SETTINGS);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: items,
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
          activeTurn: null,
          pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        });
      });
    }

    it("draws the question card and no queue block for shell output waiting on it", async () => {
      await openWithQuestion(TWO_SHELL_OUTPUTS);

      expect(screen.getByText("Which path should we take?")).not.toBeNull();
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByText("Message queue")).toBeNull();
    });

    it("lists the same shell output as two queue rows with Steer and a cancel button in the Detailed view", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openWithQuestion(TWO_SHELL_OUTPUTS);

      expect(screen.getByText("Which path should we take?")).not.toBeNull();
      expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      const rows = screen.getAllByTestId("queued-message-row");
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(within(row).getByText("Shell output")).toBeTruthy();
        expect(within(row).getByText("Steer")).toBeTruthy();
        expect(
          within(row).getByRole("button", {
            name: "Cancel queued command output",
          }),
        ).toBeTruthy();
      }
    });

    it("shows paused shell output only in Detailed view", async () => {
      await openWith([shellOutput("shell-a", {})]);
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: {
            status: "paused",
            pausedReason: "stopped",
            items: [shellOutput("shell-a", { status: "paused" })],
          },
        });
      });

      await settleLegendList();
      expectNoQueueBlock("paused shell output");
      act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
      await waitFor(() => {
        expect(screen.getByTestId("queued-message-rows")).toBeTruthy();
      });
      const rows = screen.getAllByTestId("queued-message-row");
      expect(rows).toHaveLength(1);
      expect(within(rows[0]).getByText("Shell output")).toBeTruthy();
      expectHeldQueueRow();
    });

    function emitQueue(
      queue:
        | {
            readonly status: "idle" | "running";
            readonly items: ChatQueuedItem[];
          }
        | {
            readonly status: "paused";
            readonly pausedReason: string;
            readonly items: ChatQueuedItem[];
          },
    ): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue,
        });
      });
    }

    const expectNoQueueBlock = (step: string): void => {
      expect(screen.queryByTestId("queued-message-rows"), step).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row"), step).toHaveLength(
        0,
      );
    };

    it("never draws the queue block while one person send goes from the composer to the transcript", async () => {
      await openWith([]);
      const sentMessage = (
        changes: Partial<Extract<ChatQueuedItem, { kind: "prompt" }>>,
      ) => waitingPrompt("one", changes);
      const steps: ReadonlyArray<readonly [string, ChatQueuedItem]> = [
        [
          "optimistic",
          sentMessage({
            queueItemId: optimisticQueuedItemId("action-1"),
            delivery: "next_turn",
            targetTurnId: null,
          }),
        ],
        ["pending", sentMessage({ delivery: "next_turn", targetTurnId: null })],
        ["steer_requested", sentMessage({ status: "steer_requested" })],
        ["steering", sentMessage({ status: "steering" })],
        ["injected", sentMessage({ status: "injected" })],
        [
          "fallback",
          sentMessage({
            status: "fallback",
            delivery: "next_turn",
            targetTurnId: null,
            fallbackReason: REASON,
          }),
        ],
      ];

      for (const [step, item] of steps) {
        emitQueue({ status: "running", items: [item] });
        await settleLegendList();

        expectNoQueueBlock(step);
        expect(
          screen.queryAllByText("Queued prompt").length,
          step,
        ).toBeGreaterThan(0);
      }

      emitQueue({ status: "idle", items: [] });
      await settleLegendList();
      expectNoQueueBlock("queue emptied before the saved row");

      act(() => {
        chatHarness.callbacks().onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          message: {
            role: "user",
            messageId: "message-one",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: QUEUED_CONTENT,
              browserAnnotations: [],
            },
            timestamp: 9,
            sessionAnchor: null,
          },
        });
      });
      await settleLegendList();

      expectNoQueueBlock("saved row");
      expect(screen.queryAllByText("Queued prompt").length).toBeGreaterThan(0);
    });

    it("shows a pending send as held only while the whole queue is paused", async () => {
      await openWith([]);
      const items = [NEXT_TURN_WAITING];
      emitQueue({ status: "paused", pausedReason: "user", items });
      await settleLegendList();

      expectNoQueueBlock("whole queue paused");
      expect(waitingBars()).toHaveLength(0);
      expect(
        screen.getByRole("button", { name: "Cancel held message" }),
      ).toBeTruthy();

      emitQueue({ status: "running", items });
      await settleLegendList();

      expect(
        screen.queryByRole("button", { name: "Cancel held message" }),
      ).toBeNull();
      expect(waitingBars()).toHaveLength(1);
    });

    it("keeps a held person send in the transcript through queue handoff", async () => {
      await openWith([]);
      emitQueue({
        status: "paused",
        pausedReason: "stopped",
        items: [waitingPrompt("one", { status: "paused" })],
      });
      await settleLegendList();

      expectNoQueueBlock("paused send");
      expect(
        screen.getByRole("button", { name: "Cancel held message" }),
      ).toBeTruthy();

      emitQueue({ status: "idle", items: [] });

      await settleLegendList();
      expectNoQueueBlock("popped while paused");
      expect(
        screen.queryByRole("button", { name: "Cancel held message" }),
      ).toBeNull();
      expect(waitingBars()).toHaveLength(1);
    });

    it("still draws the person's waiting message in the conversation while shell output waiting beside it draws no queue block", async () => {
      await openWith([NEXT_TURN_WAITING, shellOutput("shell-a", {})]);

      await waitFor(() => {
        expect(waitingBars()).toHaveLength(1);
      });
      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
      expect(screen.queryByText("Message queue")).toBeNull();
    });

    it("draws the bot's reply and no queue block once the host takes the waiting shell output", async () => {
      await openWith([shellOutput("shell-a", {})]);

      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: QUEUED_SETTINGS,
          messages: [hostUserMessage(), sendToPersonAssistantMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();

      expect(screen.queryByTestId("queued-message-rows")).toBeNull();
      expect(screen.queryByText("Message queue")).toBeNull();
      expect(screen.queryByText("All done.")).not.toBeNull();
    });
  });

  it("caps queued message list height and scrolls internally", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install(
      "owner",
      Array.from({ length: 8 }, (_, index) => ({
        kind: "prompt" as const,
        queueItemId: `queue-${index}`,
        messageId: `scroll-message-${index}`,
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: index,
        updatedAt: index,
      })),
    );

    renderChatTile();

    await waitForChatTileLoaded();

    const list = screen.getByTestId("queued-message-list");
    expect(list.className).toContain("max-h-[min(40dvh,24rem)]");
    expect(list.className).toContain("overflow-y-auto");
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(8);
  });

  it("shows read-only queue chrome for viewers", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    const queueItems: ChatQueuedItem[] = [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "TEAM" as const, teamId: "team-test" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    chatHarness.install("viewer", queueItems);

    renderChatTile();

    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems,
        settings: null,
        messages: [hostUserMessage()],
        activeTurn: null,
      });
    });

    expect(screen.getByText("Owner manages queue")).not.toBeNull();
    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Steer queued message now" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("updates queued item settings from composer toolbar while editing", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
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
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    expect(screen.getByTestId("queued-message-rows")).not.toBeNull();
    expect(screen.getByText("1 message")).not.toBeNull();
    expect(screen.queryByText("After current turn")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    const focusedComposer = getFocusedComposerControls();
    if (focusedComposer === null) {
      throw new Error("expected focused composer controls");
    }

    act(() => {
      focusedComposer.controls.selectModel(
        UPDATED_QUEUE_SETTINGS.harnessId,
        UPDATED_QUEUE_SETTINGS.model,
      );
      focusedComposer.controls.setPermission("full_access");
      focusedComposer.controls.setReasoning(
        UPDATED_QUEUE_SETTINGS.reasoningEffort ?? "",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent.map((frame) => frame.kind)).toEqual([
      "queueEdit",
      "queueSettingsUpdate",
    ]);
    const settingsFrame = chatHarness.sent.find(
      (
        frame,
      ): frame is Extract<
        ChatSubscribeClientFrame,
        { readonly kind: "queueSettingsUpdate" }
      > => frame.kind === "queueSettingsUpdate",
    );
    expect(settingsFrame?.queueItemId).toBe("queue-1");
    expect(settingsFrame?.settings).toEqual(UPDATED_QUEUE_SETTINGS);
  });

  // The save-and-steer routing (mod-enter → after_safe_point →
  // queueEdit + queueSteerNow) lives in chat-tile-queue-edit-steer.test.tsx,
  // which drives the real useChatComposerSubmit + the tile's edit-arm logic
  // without depending on TipTap DOM key events under jsdom. Plain Enter edit
  // → queueSettingsUpdate remains covered by the settings-update test above.

  it("cancels queued edit mode from the composer and clears the queued content when there was no previous draft", async () => {
    dockChat.forced = true;
    useComposerDraftStore.setState({ drafts: {} });
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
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
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe("");

    const sendButton = screen.getByRole("button", { name: "Send" });
    if (!(sendButton instanceof HTMLButtonElement)) {
      throw new Error("expected send button");
    }
    expect(sendButton.disabled).toBe(true);
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("cancels queued edit mode from the composer and restores the previous draft", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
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
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );
    expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.content).toEqual(PENDING_DRAFT_CONTENT);
  });

  it("keeps the original draft snapshot when switching queued items before cancelling edit", async () => {
    dockChat.forced = true;
    chatHarness.teardown();
    chatHarness.install("owner", [
      {
        kind: "prompt" as const,
        queueItemId: "queue-1",
        messageId: "message-queue-1",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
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
      },
      {
        kind: "prompt" as const,
        queueItemId: "queue-2",
        messageId: "message-queue-2",
        message: {
          kind: "user",
          content: SECOND_QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: QUEUED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 3,
        updatedAt: 3,
      },
    ]);

    renderChatTile();

    await waitForChatTileLoaded();

    const editButtons = screen.getAllByRole("button", {
      name: "Edit queued message",
    });
    const firstEditButton = editButtons[0];
    const secondEditButton = editButtons[1];
    if (
      !(firstEditButton instanceof HTMLButtonElement) ||
      !(secondEditButton instanceof HTMLButtonElement)
    ) {
      throw new Error("expected queued edit buttons");
    }

    fireEvent.click(firstEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Queued prompt",
    );

    fireEvent.click(secondEditButton);
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "Second queued prompt",
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel queued message editing",
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
    });
    expect(screen.getByTestId("composer-editor").textContent).toBe(
      "pending message",
    );
  });

  /**
   * Cross-tile transcript jumps (the communication-graph timeline parks one,
   * this tile performs it).
   *
   * The load-bearing case is a WARM tile: the graph stream and the chat stream
   * are independent, so the timeline routinely exposes a row before this tile's
   * own transcript has it. Consuming the request then would burn it - the
   * transcript marks the request handled and only afterwards finds it has no
   * index entry - and the row would arrive with nothing left parked.
   */
  it("holds a parked transcript jump until its target message streams in", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          // A2A rows anchor on the DELIVERED message, which reaches the receiving
          // chat as a user row - and user rows are the ones keyed by `messageId`.
          messageId: DELIVERED_A2A_MESSAGE_ID,
        });
    });

    // Warm tile, target absent: the request must SURVIVE, not be swallowed.
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
      ],
    ).not.toBeUndefined();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), deliveredA2aUserMessage()],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
  });

  it("consumes an end jump without waiting for a transcript row", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, { kind: "end" });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
  });

  /**
   * Find in one tile navigates THAT tile to an older hit through this same
   * jump. The chat can be open in a second tile (`duplicateTab`), which must
   * neither move nor swallow a jump addressed to the other.
   */
  it("leaves a jump addressed to another tile of the same chat to that tile", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

    // Parked by find in the chat's other tile.
    act(() => {
      useChatTranscriptJumpStore.setState({
        requestsByChatId: {
          [key]: {
            target: { kind: "end" },
            requestId: 1_000,
            tileInstanceId: "inst-chat-2",
          },
        },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).not.toBeUndefined();

    // The same wait is enough for this tile to act on its own jump.
    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestTileJump(HOST_ID, CHAT_ARTIFACT.id, CHAT_ARTIFACT.instanceId, {
          kind: "end",
        });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).toBeUndefined();
  });

  it("resolves a durable assistant message id to its projected transcript row", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          // Notification rows persist the protocol message id. Assistant
          // transcript rows are keyed by turn (`assistant:<turnId>`), so the
          // jump must resolve through ChatMessageModel.persistentMessageId.
          messageId: "next-steps-msg",
        });
    });

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-next-steps"]'),
    ).not.toBeNull();
  });

  /**
   * History's own case: a hit names the record it matched, and a turn folded
   * from several records renders under the LAST one's id. A hit on an earlier
   * record named no row, so the jump stayed parked until its TTL dropped it.
   */
  it("resolves an earlier record of a turn folded from several records", async () => {
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "message",
          messageId: "folded-first",
        });
    });

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [
          hostUserMessage(),
          foldedTurnRecord("folded-first", 2),
          foldedTurnRecord("folded-last", 3),
        ],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });
    expect(
      document.querySelector('[data-message-id="assistant:turn-folded"]'),
    ).not.toBeNull();
  });

  it("lands an event jump on the exact inline queued-preparation failure", async () => {
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "event",
          eventId: "queued-preparation-failure",
        });
    });

    const failure = {
      eventId: "queued-preparation-failure",
      type: "send.failed",
      timestamp: 2_000,
      clientActionId: null,
      actor: null,
      message: "The queued prompt could not be prepared.",
      turnId: null,
      messageId: null,
      queueItemId: "queue-item-1",
      approvalId: null,
      blockId: null,
      severity: "warning",
      metadata: {
        code: "QUEUED_PROMPT_PREPARATION_FAILED",
        notificationAnchor: true,
      },
    } satisfies ChatEvent;
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        events: [failure],
        activeTurn: null,
      });
    });

    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
    // A bot's conversation folds the failure's own words under Details.
    const failureRow = document.querySelector<HTMLElement>(
      `[data-message-id="${chatTranscriptEventRowId(failure.eventId)}"]`,
    );
    if (failureRow === null) {
      throw new Error("expected the failure's own row");
    }
    fireEvent.click(
      within(failureRow).getByRole("button", { name: "Details" }),
    );
    expect(
      within(failureRow).getByText("The queued prompt could not be prepared."),
    ).not.toBeNull();
  });

  it("expands the target card once a parked block jump resolves", async () => {
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    renderChatTile();
    await waitForChatTileLoaded();

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "block",
          blockId: "next-steps-block",
        });
    });
    await act(async () => {
      await Promise.resolve();
    });
    // Nothing opened yet - the block's message has not arrived.
    expect(
      useToolOpenStore
        .getState()
        .openIds.has(
          scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
        ),
    ).toBe(false);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });

    // The scroll path ran: landing on a card expands it.
    await waitFor(() => {
      expect(
        useToolOpenStore
          .getState()
          .openIds.has(
            scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
          ),
      ).toBe(true);
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
      ],
    ).toBeUndefined();
  });

  it("lands a request jump on the card of the open request it names", async () => {
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    renderChatTile();
    await waitForChatTileLoaded();
    const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "request",
          requestId: "request-1",
        });
    });
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    // The card's row is here, but nothing says yet that it is the request's.
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).not.toBeUndefined();

    act(() => {
      chatHarness.callbacks().onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        request: {
          kind: "secret",
          id: "request-1",
          blockId: "next-steps-block",
          responders: "owner",
          settlement: null,
          payload: { name: "API_TOKEN" },
        },
      });
    });

    await waitFor(() => {
      expect(
        useToolOpenStore
          .getState()
          .openIds.has(
            scopedChatOpenId(CHAT_ARTIFACT.instanceId, "next-steps-block"),
          ),
      ).toBe(true);
    });
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[key],
    ).toBeUndefined();
  });

  it("opens the closed subagents around a request it lands on", async () => {
    useSubagentOpenStore.getState().reset(CHAT_ARTIFACT.instanceId);
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    const base = subagentAssistantMessage();
    if (base.role !== "assistant") throw new Error("expected an assistant row");
    const card = base.blocks[0];
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [
          hostUserMessage(),
          {
            ...base,
            blocks: [
              card,
              {
                ...card,
                blockId: "nested-subagent",
                parentBlockId: SUBAGENT_BLOCK_ID,
              },
              toolCallBlockSchema.parse({
                type: "tool_call",
                blockId: "nested-request-block",
                parentBlockId: "nested-subagent",
                status: "completed",
                timestamp: 3,
                startedAt: 3,
                toolName: "Bash",
                error: null,
                agentMessageSend: null,
                agentMessageReceipt: null,
              }),
            ],
          },
        ],
        activeTurn: null,
      });
    });
    await settleLegendList();
    const requestCard = () =>
      document.querySelector('[data-block-id="nested-request-block"]');
    expect(
      document.querySelector("[data-subagent-open-as-chat]"),
    ).not.toBeNull();
    expect(requestCard()).toBeNull();

    act(() => {
      chatHarness.callbacks().onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        request: {
          kind: "secret",
          id: "request-1",
          blockId: "nested-request-block",
          responders: "owner",
          settlement: null,
          payload: { name: "API_TOKEN" },
        },
      });
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "request",
          requestId: "request-1",
        });
    });

    await waitFor(() => {
      expect(requestCard()).not.toBeNull();
    });
  });

  it("routes a cold block jump through the pool and scrolls when its row arrives", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        ownerUserId: "owner-1",
      }),
    );
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    await waitFor(() =>
      expect(screen.getByText("Windowed pool message")).toBeTruthy(),
    );

    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
          kind: "block",
          blockId: "pool-located-block",
        });
    });
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(1));
    expect(chatLocateTestState.requests[0]?.hostId).toBe(POOL_HOST_ID);

    await act(async () => {
      await chatLocateTestState.requests[0].respond(1);
    });
    await waitFor(() => {
      expect(handle?.store.getState().jumpTargetOrdinal).toBe(1);
    });

    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          messageText: "Earlier pool row",
          additionalMessages: [poolLocatedAssistantMessage()],
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(screen.getByText("Pool located assistant text")).toBeTruthy();
    });
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-block-id="pool-located-block"][data-navigation-highlighted="true"]',
        ),
      ).not.toBeNull();
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    });
    expect(screen.getByText("Pool located assistant text")).toBeTruthy();
  });

  it("drops a late direct locate from the prior pool subscription before it can move the tile", async () => {
    poolChatRoutingTestState.enabled = true;
    harness.teardown();
    chatHarness.teardown();
    harness.install(null, "editor");
    chatHarness.installDeferred();
    mountColdNamedChatOwner(HOST_ID, true);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const directNode = { ...CHAT_ARTIFACT, ownerUserId: "owner-1" };
    render(chatTileTestTree(queryClient, true, directNode));
    await advanceLegendListTime(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((candidate) => candidate.servingHostId === POOL_HOST_ID);
    expect(handle).toBeDefined();
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    await waitFor(() =>
      expect(screen.getByText("Windowed pool message")).toBeTruthy(),
    );
    const oldSubscriptionId =
      handle?.store.getState().poolSnapshotSubscriptionId;
    expect(oldSubscriptionId).not.toBeNull();

    const target = { kind: "block", blockId: "pool-located-block" } as const;
    act(() => {
      useChatTranscriptJumpStore
        .getState()
        .requestTileJump(
          HOST_ID,
          CHAT_ARTIFACT.id,
          directNode.instanceId,
          target,
        );
    });
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(1));

    act(() => handle?.store.getState().retry());
    expect(chatHarness.streamCreations()).toBe(2);
    act(() => {
      chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      chatHarness
        .callbacks()
        .onWindowedSnapshot(poolWindowedSnapshot(undefined));
    });
    const currentSubscriptionId =
      handle?.store.getState().poolSnapshotSubscriptionId;
    expect(currentSubscriptionId).not.toBe(oldSubscriptionId);
    await waitFor(() => expect(chatLocateTestState.requests).toHaveLength(2));
    expect(
      chatLocateTestState.requests.map((request) => request.hostId),
    ).toEqual([POOL_HOST_ID, POOL_HOST_ID]);

    await act(async () => {
      await chatLocateTestState.requests[0].respond(1);
    });
    await waitFor(() =>
      expect(handle?.store.getState().jumpTargetOrdinal).toBeNull(),
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
      ],
    ).toMatchObject({
      target,
      tileInstanceId: directNode.instanceId,
    });
    expect(
      document.querySelector('[data-navigation-highlighted="true"]'),
    ).toBeNull();

    await act(async () => {
      await chatLocateTestState.requests[1].respond(1);
    });
    await waitFor(() => {
      expect(handle?.store.getState().jumpTargetOrdinal).toBe(1);
    });
    act(() => {
      chatHarness.callbacks().onWindowedSnapshot(
        poolWindowedSnapshot({
          messageText: "Earlier pool row",
          additionalMessages: [poolLocatedAssistantMessage()],
        }),
      );
    });
    await settleLegendList();
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-block-id="pool-located-block"][data-navigation-highlighted="true"]',
        ),
      ).not.toBeNull();
    });
    expect(screen.getByText("Pool located assistant text")).toBeTruthy();
  });

  it.each([
    [
      "assistant block",
      { kind: "block", blockId: "pool-located-block" },
      poolLocatedAssistantMessage(),
      "pool-located-block",
    ],
    [
      "sent-message body fallback",
      {
        kind: "sent-message",
        receiverAgentId: "agent-recipient-test",
        messageText: "Made-up sent body for locate coverage",
        timestamp: 2,
      },
      poolLocatedSentMessageAssistant(),
      "pool-located-send",
    ],
  ] as const)(
    "keeps same-epoch %s locate answers isolated between two real pool tiles",
    async (_path, target, locatedMessage, locatedBlockId) => {
      poolChatRoutingTestState.enabled = true;
      harness.teardown();
      chatHarness.teardown();
      harness.install(null, "editor");
      chatHarness.installDeferred();
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      const authority = startChatTileLossAuthority(HOST_ID);
      expect(authority.goCold(HOST_ID).servingPeer).toEqual({ kind: "pool" });
      const poolTask = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setLegendListScrollContainerScrollHeightOverride(900);

      const olderNode: ChatTileTestNode = {
        ...CHAT_ARTIFACT,
        instanceId: "inst-chat-locate-older",
        name: "Older chat view",
        ownerUserId: "owner-1",
      };
      const newerNode: ChatTileTestNode = {
        ...CHAT_ARTIFACT,
        instanceId: "inst-chat-locate-newer",
        name: "Newer chat view",
        ownerUserId: "owner-2",
      };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const rendered = render(chatTileLocatePairTree(queryClient, [olderNode]));
      await completePoolTask(poolTask);
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(1);

      const registry = __getChatSessionRegistryForTests();
      const olderHandle = registry.peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: olderNode.instanceId },
        HOST_ID,
      );
      if (olderHandle === null) {
        throw new Error("expected the older tile's pool chat session");
      }
      expect(olderHandle.servingHostId).toBe(POOL_HOST_ID);
      const initialSnapshot = poolWindowedSnapshot({ indexRevision: null });
      act(() => {
        const callbacks = chatHarness.callbacksAt(0);
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(initialSnapshot);
        callbacks.onSkeletonChunk(poolSkeletonChunk(initialSnapshot, 1));
      });

      const olderTile = within(
        screen.getByTestId(`chat-tile-${olderNode.instanceId}`),
      );
      await waitFor(() => {
        expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      });
      const oldSubscriptionId =
        olderHandle.store.getState().poolSnapshotSubscriptionId;
      expect(oldSubscriptionId).not.toBeNull();
      expect(olderHandle.store.getState().transcriptWindow.epoch).toBe(1);
      await settleLegendList();

      const olderScroll = olderTile.getByTestId("chat-messages-scroll");
      fireEvent.wheel(olderScroll, { deltaY: -80 });
      act(() => {
        olderScroll.scrollTop = 0;
        fireEvent.scroll(olderScroll);
      });
      await waitFor(() => {
        expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      });

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestTileJump(
            HOST_ID,
            CHAT_ARTIFACT.id,
            olderNode.instanceId,
            target,
          );
      });
      await waitFor(() => {
        expect(chatLocateTestState.requests).toHaveLength(1);
      });
      const lateOlderAnswer = chatLocateTestState.requests[0];
      expect(lateOlderAnswer.hostId).toBe(POOL_HOST_ID);
      expect(lateOlderAnswer.target).toEqual(target);

      act(() => {
        chatHarness.callbacksAt(0).onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "STREAM_REAUTHORIZED",
            reason: "The chat stream is reauthorizing.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
          null,
        );
      });
      expect(olderHandle.store.getState()).toMatchObject({
        connectionStatus: "reconnecting",
        snapshotLoaded: true,
        poolSnapshotSubscriptionId: null,
      });
      expect(olderHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        oldSubscriptionId,
      );
      expect(olderHandle.store.getState().transcriptWindow.epoch).toBe(1);
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      await settleLegendList();
      await waitFor(() => {
        expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      });
      const olderScrollBeforeAnswers = olderScroll.scrollTop;

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestTileJump(
            HOST_ID,
            CHAT_ARTIFACT.id,
            newerNode.instanceId,
            target,
          );
      });

      rendered.rerender(
        chatTileLocatePairTree(queryClient, [olderNode, newerNode]),
      );
      await advanceLegendListTime(0);
      expect(chatHarness.streamCreations()).toBe(2);
      const newerHandle = registry.peek(
        EPIC_ID,
        { chatId: CHAT_ARTIFACT.id, tileInstanceId: newerNode.instanceId },
        HOST_ID,
      );
      if (newerHandle === null) {
        throw new Error("expected the newer tile's pool chat session");
      }
      expect(newerHandle.store).not.toBe(olderHandle.store);
      expect(newerHandle.servingHostId).toBe(POOL_HOST_ID);
      const newerSnapshot = poolWindowedSnapshot({
        ownerUserId: newerNode.ownerUserId,
        indexRevision: null,
      });
      act(() => {
        const callbacks = chatHarness.callbacksAt(1);
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(newerSnapshot);
        callbacks.onSkeletonChunk(poolSkeletonChunk(newerSnapshot, 1));
      });
      expect(newerHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        oldSubscriptionId,
      );
      const newerTile = within(
        screen.getByTestId(`chat-tile-${newerNode.instanceId}`),
      );
      await waitFor(() => {
        expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
        expect(newerTile.getByText("Windowed pool message")).toBeTruthy();
        expect(chatLocateTestState.requests).toHaveLength(2);
      });
      expect(olderScroll.dataset.scrollMode).toBe("free-scrolling");
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);
      const newerAnswer = chatLocateTestState.requests[1];
      expect(
        chatLocateTestState.requests.map((request) => request.hostId),
      ).toEqual([POOL_HOST_ID, POOL_HOST_ID]);
      expect(
        chatLocateTestState.requests.map((request) => request.target),
      ).toEqual([target, target]);

      await act(async () => {
        await lateOlderAnswer.respond(1);
      });
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      expect(
        olderTile
          .queryByTestId("chat-messages-scroll")
          ?.querySelector(
            `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
          ),
      ).toBeNull();
      expect(olderHandle.store.getState().jumpTargetOrdinal).toBeNull();

      await act(async () => {
        await newerAnswer.respond(1);
      });
      await waitFor(() => {
        expect(newerHandle.store.getState().jumpTargetOrdinal).toBe(1);
      });
      expect(olderHandle.store.getState().jumpTargetOrdinal).toBeNull();
      expect(olderScroll.scrollTop).toBe(olderScrollBeforeAnswers);

      const beforeAppend =
        newerHandle.store.getState().poolSnapshotSubscriptionId;
      const locatedSnapshot = poolWindowedSnapshot({
        ownerUserId: newerNode.ownerUserId,
        indexRevision: 1,
        additionalMessages: [locatedMessage],
      });
      const locatedSkeleton = poolSkeletonChunk(locatedSnapshot, 1);
      const appendedEntry = locatedSkeleton.chunk.entries.at(1);
      if (appendedEntry === undefined) {
        throw new Error("expected the located row in the projected skeleton");
      }
      act(() => {
        const callbacks = chatHarness.callbacksAt(1);
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          epoch: 1,
          rowCount: 2,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [appendedEntry] }],
        });
        callbacks.onWindowedSnapshot(locatedSnapshot);
      });
      expect(newerHandle.store.getState().poolSnapshotSubscriptionId).not.toBe(
        beforeAppend,
      );
      await settleLegendList();
      await waitFor(() => {
        expect(
          screen
            .getByTestId(`chat-tile-${newerNode.instanceId}`)
            .querySelector(
              `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
            ),
        ).not.toBeNull();
      });
      expect(olderHandle.store.getState().jumpTargetOrdinal).toBeNull();
      expect(olderTile.getByText("Windowed pool message")).toBeTruthy();
      expect(
        olderTile
          .queryByTestId("chat-messages-scroll")
          ?.querySelector(
            `[data-block-id="${locatedBlockId}"][data-navigation-highlighted="true"]`,
          ),
      ).toBeNull();
    },
  );

  it("drops a parked jump quietly when its target never arrives", async () => {
    // `shouldAdvanceTime` keeps every other timer in the tile running on the
    // real clock; only the jump's TTL is fast-forwarded.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestJump(HOST_ID, CHAT_ARTIFACT.id, {
            kind: "message",
            messageId: "message-that-never-arrives",
          });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).not.toBeUndefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });

      // Cleared, with no error surfaced: the tile is open on the right agent,
      // which is the degrade this feature already accepts for anchor-less rows.
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id)
        ],
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  function stageChatWorktreeDraft(worktreePath: string): void {
    const entry: WorktreeFolderIntent = {
      kind: "import",
      workspacePath: "/Users/test/project",
      repoIdentifier: null,
      isPrimary: true,
      worktreePath,
    };
    useWorktreeIntentStagingStore.getState().stageIntent(
      {
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      },
      { entries: [entry] },
    );
  }

  function runningShellOnProject(): ManagedCommand {
    return {
      id: "sh-dropped",
      monitoring: false,
      description: "watch",
      command: "npm run dev",
      cwd: "/Users/test/project/apps",
      cadence: null,
      status: { state: "running", pid: 42, startedAtMs: 1 },
      chatId: CHAT_ARTIFACT.id,
      relaunchOnHostRestart: false,
      createdAtMs: 1,
      updatedAtMs: 1,
    };
  }

  async function loadChatWithDroppedShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  async function loadBusyChatWithShell(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });
  }

  function submitComposerWithEnter(): void {
    // The composer's prompt editor is the only textbox while the inline
    // message editor is closed; its accessible name is the placeholder,
    // which varies with narrow/steer-hint state, so the bare role query is
    // the stable handle.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  }

  it("sends clean during a running turn when no workspace draft is staged", async () => {
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("sends clean during a running turn when the staged draft restates the binding", async () => {
    useWorktreeIntentStagingStore.getState().stageIntent(
      {
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      },
      {
        entries: [
          {
            kind: "local",
            workspacePath: "/Users/test/project",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    );
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  // The composer's own text through the dialog: kept while it asks, cleared
  // by the confirmed send (which used to leave it behind as a duplicate of
  // the queued message), kept by a dismiss.
  it("clears the composer once Send and switch dispatches its send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
    expect(screen.getByTestId("teardown-commit-immediate").textContent).toBe(
      "Send and switch",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("refuses a second gated send while the folder dialog asks about the first", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    // A next-step send arriving under the dialog must not replace the
    // composer send the dialog is about.
    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(JSON.stringify(frame.content)).not.toContain(
      "/implementation-validation",
    );
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    });
  });

  it("keeps the composer text when the folder dialog is dismissed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadBusyChatWithShell();

    submitComposerWithEnter();
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(PENDING_DRAFT_CONTENT);
  });

  // A bot's or a thread's chat runs a send once the turn has ended, so the
  // question about leaving the folder never lists the chat's own running turn
  // as something that will stop.
  async function loadBusyChat(
    managedCommands: ManagedCommand[],
  ): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands,
      });
    });
  }

  // A person's send while a turn runs never stops it, in any view of any chat:
  // it runs once the turn has ended, so the question about leaving the folder
  // never lists the chat's own running turn as something that will stop.
  it.each([
    ["a bot's chat in the bots view", false, false],
    ["a bot's chat in the Detailed view", true, false],
    ["a chat that is not a bot's", false, true],
  ] as const)(
    "in %s, a send during a running turn asks about the shell and not about the turn",
    async (_name, detailed, classic) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      dockChat.forced = classic;
      stageChatWorktreeDraft("/wt/a");
      await loadBusyChatWithShell();

      submitComposerWithEnter();

      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
      const labels = screen.getAllByTestId("teardown-holder-label");
      expect(labels).toHaveLength(1);
      expect(labels[0].textContent).toContain("Shell");
      expect(screen.getByTestId("teardown-disclosure").textContent).not.toMatch(
        /agent is still working|Agent .* will be stopped/,
      );
    },
  );

  it.each([
    ["a bot's chat in the bots view", false, false],
    ["a bot's chat in the Detailed view", true, false],
    ["a chat that is not a bot's", false, true],
  ] as const)(
    "in %s, a send during a running turn with no shell asks nothing and goes out with the folder change",
    async (_name, detailed, classic) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      dockChat.forced = classic;
      stageChatWorktreeDraft("/wt/a");
      await loadBusyChat([]);

      submitComposerWithEnter();

      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      expect(frame.worktreeIntent?.entries[0]).toMatchObject({
        kind: "import",
        worktreePath: "/wt/a",
      });
    },
  );

  // What a send from the composer asks of its host while a turn runs: in a
  // bot's chat shown as a conversation every send steers into the turn; in the
  // Detailed view Enter queues and Cmd/Ctrl+Enter steers, as in any chat.
  function sendKeys(chord: "enter" | "mod-enter"): void {
    fireEvent.keyDown(screen.getByRole("textbox"), {
      key: "Enter",
      ...(chord === "mod-enter" ? { ctrlKey: true } : {}),
    });
  }

  /** A turn the composer's own settings can join: same tuple, steerable. */
  async function loadSteerableTurn(): Promise<void> {
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: {
          ...runningActiveTurn(),
          sameTurnSteeringSupported: true,
          harnessId: SESSION_SETTINGS.harnessId,
          model: SESSION_SETTINGS.model,
          reasoningEffort: SESSION_SETTINGS.reasoningEffort,
          serviceTier: SESSION_SETTINGS.serviceTier,
        },
      });
    });
  }

  async function policyOfSendFrom(chord: "enter" | "mod-enter") {
    await loadSteerableTurn();
    sendKeys(chord);
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    return frame.deliveryPolicy;
  }

  it.each([["enter"], ["mod-enter"]] as const)(
    "in a bot's chat in the bots view, %s steers into the running turn, whatever the Steer setting says",
    async (chord) => {
      useSettingsStore.setState({ steerOnModEnterEnabled: false });

      expect(await policyOfSendFrom(chord)).toBe("after_safe_point");
    },
  );

  it.each([
    ["enter", "auto"],
    ["mod-enter", "after_safe_point"],
  ] as const)(
    "in a bot's chat in the Detailed view, %s sends as %s",
    async (chord, policy) => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      useSettingsStore.setState({ steerOnModEnterEnabled: true });

      expect(await policyOfSendFrom(chord)).toBe(policy);
    },
  );

  it("in the same chat, Enter steers in the bots view and queues once the view is switched to Detailed", async () => {
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    expect(document.body.innerHTML).not.toContain("to queue");

    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));

    expect(document.body.innerHTML).toContain("to queue");
    sendKeys("enter");
    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("auto");
  });

  it("in the Detailed view with the Steer setting off, Cmd/Ctrl+Enter queues too", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: false });

    expect(await policyOfSendFrom("mod-enter")).toBe("auto");
  });

  /** The running turn's settings differ from the composer's: a steer would end it. */
  function turnWithOtherSettings(): void {
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          ...runningActiveTurn(),
          sameTurnSteeringSupported: true,
          harnessId: SESSION_SETTINGS.harnessId,
          model: "claude-other",
          reasoningEffort: SESSION_SETTINGS.reasoningEffort,
          serviceTier: SESSION_SETTINGS.serviceTier,
        },
        turnInProgress: true,
        sendWouldQueue: true,
      });
    });
  }

  it("in a bot's chat in the bots view, a send under other settings than the turn's asks nothing and runs next", async () => {
    await loadSteerableTurn();
    turnWithOtherSettings();

    sendKeys("enter");

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    expect(screen.queryByTestId("steer-settings-conflict-dialog")).toBeNull();
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("auto");
  });

  it("in the Detailed view, Cmd/Ctrl+Enter under other settings asks whether to send after the turn, and Send dispatches a send that joins no turn and ends none", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    turnWithOtherSettings();

    sendKeys("mod-enter");

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(chatHarness.sent).toHaveLength(0);
    expect(dialog.textContent).toContain("Send this after the current turn?");
    expect(dialog.textContent).toContain(
      "so this message can't join it. It will run next, under the new settings.",
    );
    expect(dialog.textContent).not.toContain("End the current turn");
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toMatch(/^Send/);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.deliveryPolicy).toBe("after_safe_point");
    // The send frame carries no restart confirmation to hand the host.
    expect("restartConfirmed" in frame).toBe(false);
    expect(chatHarness.sent.some((sent) => sent.kind === "queueSteerNow")).toBe(
      false,
    );
  });

  it("in the Detailed view, a queued message's edit saved with Cmd/Ctrl+Enter under other settings keeps the end-the-turn question, and confirming steers it with the restart confirmed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    chatHarness.teardown();
    chatHarness.installWithSettings(
      "owner",
      [
        {
          kind: "prompt",
          queueItemId: "queue-edit-steer",
          messageId: "message-queue-edit-steer",
          message: {
            kind: "user",
            content: QUEUED_CONTENT,
            browserAnnotations: [],
          },
          sender: { type: "user", userId: "owner-1" },
          settings: SESSION_SETTINGS,
          accountContext: { type: "PERSONAL" as const },
          sentFromHostId: null,
          delivery: "next_turn",
          status: "pending",
          targetTurnId: null,
          steerRequest: null,
          fallbackReason: null,
          createdAt: 2,
          updatedAt: 2,
        },
      ],
      SESSION_SETTINGS,
    );
    renderChatTile();
    await waitForChatTileLoaded();
    turnWithOtherSettings();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message" }),
    );

    sendKeys("mod-enter");

    const dialog = await screen.findByTestId("steer-settings-conflict-dialog");
    expect(dialog.textContent).toContain(
      "End the current turn to send with new settings?",
    );
    expect(dialog.textContent).not.toContain(
      "Send this after the current turn",
    );
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toContain("End turn");

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

    await waitFor(() => {
      expect(
        chatHarness.sent.some((sent) => sent.kind === "queueSteerNow"),
      ).toBe(true);
    });
    const steer = chatHarness.sent.find(
      (sent) => sent.kind === "queueSteerNow",
    );
    if (steer === undefined) throw new Error("expected queueSteerNow frame");
    expect(steer.restartConfirmed).toBe(true);
  });

  it("names both keys in the empty composer in the Detailed view, and not in the bots view", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    useSettingsStore.setState({ steerOnModEnterEnabled: true });
    await loadSteerableTurn();
    expect(document.body.innerHTML).toContain("to queue");

    cleanup();
    chatHarness.teardown();
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    chatHarness.install("owner", []);
    await loadSteerableTurn();

    expect(document.body.innerHTML).not.toContain("to queue");
  });

  it("gates a next-step click on a staged rebind with the teardown dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => {
      expect(chatHarness.sent).toHaveLength(1);
    });
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") throw new Error("expected send frame");
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/a",
    });
    await waitFor(() => {
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual(
        frame.worktreeIntent,
      );
    });
  });

  describe("the seeded worktree overlay", () => {
    const PROJECT = "/Users/test/project";
    const SIBLING = "/Users/test/sibling";

    function seededWorktree(
      workspacePath: string,
      branchName: string,
    ): WorktreeFolderIntent {
      return {
        kind: "worktree",
        workspacePath,
        repoIdentifier: null,
        isPrimary: workspacePath === PROJECT,
        branch: {
          type: "new",
          name: branchName,
          source: "main",
          carryUncommittedChanges: false,
        },
        scripts: null,
      };
    }

    const PROJECT_SEED = seededWorktree(PROJECT, "polite-turtle");
    const SIBLING_SEED = seededWorktree(SIBLING, "polite-otter");

    function seededDelivery(
      state: ChatMessageDeliveryV142["state"],
      entries: ReadonlyArray<WorktreeFolderIntent>,
    ): ChatMessageDeliveryV142 {
      return {
        messageId: "message-1",
        revision: 1,
        state,
        worktreeIntent: { entries: [...entries] },
      };
    }

    function emitSeededSnapshot(
      messageDelivery: ChatMessageDeliveryV142 | null,
      worktreeBinding: WorktreeBinding | null,
    ): void {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
          messageDelivery,
          worktreeBinding,
        });
      });
    }

    function emitDeliveryChanged(delivery: ChatMessageDeliveryV142): void {
      act(() => {
        chatHarness.callbacks().onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          delivery,
        });
      });
    }

    it.each([
      ["the placeholder local binding", testWorktreeBinding()],
      ["no binding yet", null],
    ])(
      "shows only the worktree entries from a pending snapshot over %s",
      async (_label, binding) => {
        renderChatTile();
        await waitForChatTileLoaded();

        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, [
            PROJECT_SEED,
            {
              kind: "local",
              workspacePath: SIBLING,
              repoIdentifier: null,
              isPrimary: false,
            },
          ]),
          binding,
        );

        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries: [PROJECT_SEED],
          });
        });
      },
    );

    const WITHDRAWN_STATE: ChatMessageDeliveryV142["state"] = {
      phase: "withdrawn",
      code: "WORKTREE_SETUP_FAILED",
      reason: "The worktree could not be created.",
      missingHashes: [],
      restore: null,
      restoreClaimed: false,
    };

    it.each<[string, ChatMessageDeliveryV142["state"]]>([
      [
        "started",
        { phase: "started", turnId: "turn-1", assistantMessageId: "reply-1" },
      ],
      ["withdrawn", WITHDRAWN_STATE],
    ])(
      "shows the owed worktree through preparing, then marks it failed at %s",
      async (_label, terminalState) => {
        renderChatTile();
        await waitForChatTileLoaded();
        const entries = [PROJECT_SEED];
        emitSeededSnapshot(
          seededDelivery({ phase: "pending" }, entries),
          testWorktreeBinding(),
        );

        emitDeliveryChanged(seededDelivery({ phase: "preparing" }, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
            entries,
          });
        });
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([]);

        emitDeliveryChanged(seededDelivery(terminalState, entries));
        await waitFor(() => {
          expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
            PROJECT,
          ]);
        });
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries,
        });
      },
    );

    it("drops a failed folder from the overlay and the failed list once the binding has its worktree", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery(WITHDRAWN_STATE, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          SIBLING,
        ]);
      });
      expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
        entries: [SIBLING_SEED],
      });
    });

    it("retires the overlay when the host nulls the intent during preparing", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      emitSeededSnapshot(
        seededDelivery({ phase: "preparing" }, [PROJECT_SEED]),
        testWorktreeBinding(),
      );
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED],
        });
      });

      emitDeliveryChanged({
        messageId: "message-1",
        revision: 2,
        state: { phase: "preparing" },
        worktreeIntent: null,
      });
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toBeNull();
      });
    });

    it("drops a landed folder and keeps its pending sibling", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      const delivery = seededDelivery({ phase: "preparing" }, [
        PROJECT_SEED,
        SIBLING_SEED,
      ]);
      emitSeededSnapshot(delivery, testWorktreeBinding());
      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED],
        });
      });

      emitSeededSnapshot(delivery, {
        entries: testWorktreeBinding().entries.map((entry) => ({
          ...entry,
          mode: "worktree",
          worktreePath: "/wt/polite-turtle",
          branch: "polite-turtle",
        })),
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [SIBLING_SEED],
        });
      });
    });

    it("puts a newer dispatched intent after the seed, which is what lets it win that folder", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: seededDelivery({ phase: "preparing" }, [
            PROJECT_SEED,
            SIBLING_SEED,
          ]),
        });
      });

      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      await waitFor(() => {
        expect(workspaceSelectorTestState.inFlightWorktreeIntent).toEqual({
          entries: [PROJECT_SEED, SIBLING_SEED, ...dispatched],
        });
      });
    });

    it("takes the folder a dispatched intent names off the failed list of a withdrawn seed", async () => {
      stageChatWorktreeDraft("/wt/a");
      // The agent's own prose is drawn in the Detailed view alone.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
          messageDelivery: {
            ...seededDelivery(WITHDRAWN_STATE, [PROJECT_SEED, SIBLING_SEED]),
            // A withdrawn message is not part of the transcript; naming the
            // visible user message would hide the next-step button.
            messageId: "unrelated-message",
          },
        });
      });

      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual([
          PROJECT,
          SIBLING,
        ]);
      });
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
      await waitFor(() => {
        expect(chatHarness.sent).toHaveLength(1);
      });
      const frame = chatHarness.sent[0];
      if (frame.kind !== "send") throw new Error("expected send frame");
      const dispatched = frame.worktreeIntent?.entries ?? [];
      expect(dispatched).toHaveLength(1);

      const dispatchedPaths = dispatched.map((entry) => entry.workspacePath);
      const expectedFailed = [PROJECT, SIBLING].filter(
        (path) => !dispatchedPaths.includes(path),
      );
      expect(expectedFailed).toHaveLength(1);
      await waitFor(() => {
        expect(workspaceSelectorTestState.failedWorktreePaths).toEqual(
          expectedFailed,
        );
      });
    });
  });

  it("sends a next-step click clean when no workspace draft is staged", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));

    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("refuses a confirmed next-step send when a blocking approval arrived under the dialog", async () => {
    stageChatWorktreeDraft("/wt/a");
    // The agent's own prose is drawn in the Detailed view alone.
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("/implementation-validation all"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-under-dialog", "tool"),
      });
    });

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(
      readStagedWorktreeIntent({
        surface: "owner",
        hostId: HOST_ID,
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: CHAT_ARTIFACT.id,
      }),
    ).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-under-dialog",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(chatHarness.sent).toHaveLength(1);
    expect(chatHarness.sent[0]?.kind).toBe("send");
  });

  it("holds an implement-plan click to the next-step send rule under a blocking approval", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), planAssistantMessage()],
        activeTurn: runningActiveTurn(),
        managedCommands: [runningShellOnProject()],
      });
      chatHarness.callbacks().onApprovalRequested({
        kind: "approvalRequested",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approval: approvalState("approval-1", "tool"),
      });
    });

    // One send rule at every point: the Implement button disables exactly like
    // a next-step chip, a click stays refused with or without a staged rebind
    // (identical to the no-draft immediate path), and nothing is sent.
    const implementButton = screen.getByRole("button", { name: "Implement" });
    if (!(implementButton instanceof HTMLButtonElement)) {
      throw new Error("expected implement button");
    }
    expect(implementButton.disabled).toBe(true);
    fireEvent.click(implementButton);
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      chatHarness.callbacks().onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: "approval-1",
        decision: { approved: true },
        resolvedAt: 3,
      });
    });

    // Rule flips back with the approval: the click now reaches the rebind
    // gate, which discloses the staged rebind instead of sending silently.
    expect(implementButton.disabled).toBe(false);
    fireEvent.click(implementButton);
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("answers a setup card's ask once the person has confirmed the send", async () => {
    installFreshIndexedDb();
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    stageChatWorktreeDraft("/wt/a");
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), setupProposalAssistantMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });

    fireEvent.click(getButtonContainingText("Ask with a file"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(setupAsk.answer).toBeInstanceOf(Promise);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await expect(setupAsk.answer).resolves.toBe(true);
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("re-discloses the next send while the draft stays staged after a deferral", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    fireEvent.click(screen.getByTestId("teardown-commit-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    });
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("keeps the send confirmation open with a reason when it cannot proceed", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "viewer",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(screen.getByTestId("teardown-commit-refusal").textContent).toBe(
      "You don't have permission to send.",
    );

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("re-discloses when staging mutates under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      stageChatWorktreeDraft("/wt/b");
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
    const frame = chatHarness.sent[0];
    if (frame.kind !== "send") {
      throw new Error("expected send frame");
    }
    expect(frame.worktreeIntent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: "/wt/b",
    });
  });

  it("drops an armed send when the tile repoints to another chat", async () => {
    stageChatWorktreeDraft("/wt/a");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const rendered = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [runningShellOnProject()],
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    rendered.rerender(
      chatTileTestTree(queryClient, true, {
        ...CHAT_ARTIFACT,
        id: "chat-2",
        instanceId: "inst-chat-2",
        name: "Chat 2",
      }),
    );
    expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
  });

  it("re-discloses when the holder set changes under an armed chat send", async () => {
    stageChatWorktreeDraft("/wt/a");
    await loadChatWithDroppedShell();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage()],
        activeTurn: null,
        managedCommands: [
          runningShellOnProject(),
          {
            ...runningShellOnProject(),
            id: "sh-other",
            command: "sleep 1",
          },
        ],
      });
    });
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();
    expect(chatHarness.sent).toHaveLength(0);
    expect(screen.getByTestId("teardown-disclosure").textContent).toContain(
      "sleep 1",
    );

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    expect(chatHarness.sent).toHaveLength(1);
  });

  it("the pane's Try again reaches retryFromUser", async () => {
    chatHarness.installDeferred();
    renderChatTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile")).toBeTruthy();
    });
    await waitFor(() => {
      expect(() => chatHarness.callbacks()).not.toThrow();
    });

    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) {
      throw new Error("expected chat session handle");
    }
    const retryFromUser = vi.fn();
    const original = handle.store.getState().retryFromUser;
    handle.store.setState({
      retryFromUser: () => {
        retryFromUser();
        original();
      },
    });

    act(() => {
      chatHarness.callbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason: "CHAT_INVALID: gone",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(retryFromUser).toHaveBeenCalledTimes(1);
  });

  it("opens a subagent's conversation over the transcript with a notice naming it, and Back to chat returns", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    renderChatTile();
    await waitForChatTileLoaded();
    act(() => {
      emitChatSnapshotWithMessages({
        callbacks: chatHarness.callbacks(),
        access: "owner",
        queueItems: [],
        settings: SESSION_SETTINGS,
        messages: [hostUserMessage(), subagentAssistantMessage()],
        activeTurn: null,
      });
    });
    await settleLegendList();

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();

    const openControl = Array.from(
      document.querySelectorAll<HTMLElement>("[data-subagent-open-as-chat]"),
    ).find(
      (element) => element.dataset.subagentOpenAsChat === SUBAGENT_BLOCK_ID,
    );
    if (openControl === undefined) {
      throw new Error("expected the subagent card's open-as-chat control");
    }
    fireEvent.click(openControl);

    expect(screen.getByTestId("subagent-chat-view")).not.toBeNull();
    expect(screen.getByTestId("subagent-view-notice").textContent).toContain(
      "You're viewing Mendel's conversation.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Back to agent" }));

    expect(screen.queryByTestId("subagent-view-notice")).toBeNull();
    expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
  });

  describe("turn-completed announcement title", () => {
    const REF_NAME = "Untitled agent";

    function seedChatTitled(title: string): EpicHarnessSeed {
      return {
        ...SEED,
        chats: SEED.chats.map((row) => ({ ...row, title })),
      };
    }

    function liveRegionText(): string {
      const region = document.querySelector(
        '[role="status"][aria-live="polite"][aria-atomic="true"]',
      );
      return region === null ? "" : region.textContent;
    }

    async function announcedAfterCompletedTurn(input: {
      readonly liveTitle: string;
      readonly stateTitle: string;
      readonly namesake: boolean;
      /** The turn that completes: one the bot's view draws, or not. */
      readonly turn: Message;
    }): Promise<string> {
      harness.teardown();
      chatHarness.teardown();
      harness.install(seedChatTitled(input.liveTitle), "editor");
      chatHarness.install("owner", []);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // The tile ref keeps its opening-name snapshot, as a chat opened before
      // its title was generated does.
      render(
        chatTileTestTree(queryClient, true, {
          ...CHAT_ARTIFACT,
          name: REF_NAME,
          ...(input.namesake ? { ownerUserId: "owner-1" } : {}),
        }),
      );
      await waitForChatTileLoaded();

      if (input.namesake) {
        const epic = __getOpenEpicRegistryForTests().get(EPIC_ID);
        if (epic === null) throw new Error("missing epic");
        const state = epic.store.getState();
        const chat = state.chats.byId[CHAT_ARTIFACT.id];
        act(() => {
          state.applyChatRecordRefs(
            [
              {
                chatId: chat.id,
                ownerUserId: "namesake-owner",
                originHostId: HOST_ID,
                ownerEpoch: 0,
                title: input.liveTitle,
                publicId: null,
                pendingMove: false,
                runSettingsSummary: null,
              },
            ],
            null,
            true,
            "owner-1",
          );
          epic.store.setState({
            chats: {
              ...state.chats,
              byId: {
                ...state.chats.byId,
                [chat.id]: { ...chat, userId: "namesake-owner" },
              },
            },
          });
        });
      }
      const callbacks = chatHarness.callbacks();
      const withStateTitle: ChatStreamCallbacks = {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, title: input.stateTitle },
            },
          });
        },
      };
      const assistant = input.turn;
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: withStateTitle,
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), assistant],
          activeTurn: null,
        });
      });
      await settleLegendList();
      return liveRegionText();
    }

    it("announces the projected live title, not the ref's opening-name snapshot", async () => {
      // Restoring `taskTitle={props.node.name}` announces "Untitled agent
      // finished responding." here: the ref name is REF_NAME while the store
      // holds "Real Title", so the exact-text assertion goes red.
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Real Title finished responding.");
    });

    it("falls back to the chat state title when the live title is empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("State Title finished responding.");
    });

    it("falls back to the ref name when both titles are empty", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "",
        stateTitle: "",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Untitled agent finished responding.");
    });
    it("uses the authorized in-tile title when the task projection holds a namesake", async () => {
      expect(
        await announcedAfterCompletedTurn({
          liveTitle: "Namesake title",
          stateTitle: "Authorized session title",
          namesake: true,
          turn: sendToPersonAssistantMessage(),
        }),
      ).toBe("Authorized session title finished responding.");
    });
    it("announces nothing when a turn the bot's view hides finishes", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: nextStepsAssistantMessage(),
      });
      expect(text).toBe("");
    });

    it("announces a finishing turn that sends the person a message, as the control", async () => {
      const text = await announcedAfterCompletedTurn({
        liveTitle: "Real Title",
        stateTitle: "State Title",
        namesake: false,
        turn: sendToPersonAssistantMessage(),
      });
      expect(text).toBe("Real Title finished responding.");
    });
  });

  it("shows the store's OpenCode line hold beside the composer, and drops it when the store clears it", async () => {
    renderChatTile();
    await waitForChatTileLoaded();
    const handle = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      HOST_ID,
    );
    if (handle === null) throw new Error("expected chat session handle");
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();

    act(() => {
      handle.store.setState({
        opencodeLineHeld: { line: 1, reason: "model_unavailable" },
      });
    });
    expect(
      screen.getByTestId("chat-composer-opencode-line-held").textContent,
    ).toBe(
      "Stays on OpenCode 1.x because OpenCode 2.x can't run this message.",
    );

    act(() => {
      handle.store.setState({ opencodeLineHeld: undefined });
    });
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();
  });

  describe("the accumulated-changes panel while a turn streams", () => {
    const HOST_FILE_COUNT = 200;
    const LIVE_FILE = "src/live-only-file.ts";

    function hostChange(index: number): ChatAccumulatedFileChange {
      return {
        filePath: `src/host/file-${String(index).padStart(3, "0")}.ts`,
        operation: "edit",
        diffSource: "snapshot",
        beforeContent: "const a = 1;\n",
        afterContent: "const a = 2;\nconst b = 3;\n",
        reason: "snapshot",
        undoable: true,
        artifact: null,
      };
    }

    async function openPanelOverStreamingTurn(): Promise<void> {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          accumulatedFileChanges: Array.from(
            { length: HOST_FILE_COUNT },
            (_, index) => hostChange(index),
          ),
          activeTurn: runningActiveTurn(),
        });
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("accumulated-changes-summary"),
        ).not.toBeNull();
      });
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          screen.getByText("file-199.ts", { exact: false }),
        ).not.toBeNull();
      });
    }

    it("does not re-render any row when a reasoning delta streams in", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      await advanceLegendListTime(500);
      trustedMarkupSpy.calls = 0;
      // Idle time alone repaints nothing, so a count after the delta is the delta's.
      await advanceLegendListTime(500);
      expect(trustedMarkupSpy.calls).toBe(0);

      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Picking the cheaper path.",
      });
      // The delta rides the flush coordinator, so it is on screen only once the
      // coordinator has applied it.
      await waitFor(() => {
        expect(
          screen.getByText("Picking the cheaper path.", { exact: false }),
        ).not.toBeNull();
      });
      await advanceLegendListTime(500);

      expect(trustedMarkupSpy.calls).toBe(0);
    });

    it("re-renders no panel row on a reasoning delta while the turn has its own file row", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await openPanelOverStreamingTurn();
      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-live",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      const panel = () => screen.getByTestId("accumulated-changes-panel");
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        trustedMarkupSpy.calls = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(trustedMarkupSpy.calls).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return trustedMarkupSpy.calls;
      };

      // The live file also has a card in the transcript, which re-renders with
      // its message on every delta and draws the same icon. Fold the panel away
      // to measure that alone, then the panel open must add nothing to it.
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).toBeNull();
      });
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await waitFor(() => {
        expect(
          within(panel()).queryByLabelText(`Undo changes to ${LIVE_FILE}`),
        ).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });

    it("lists a file only the active turn wrote, and moves its counts on a later edit", async () => {
      await openPanelOverStreamingTurn();
      const rowText = (): string | null => {
        const undo = within(
          screen.getByTestId("accumulated-changes-panel"),
        ).queryByLabelText(`Undo changes to ${LIVE_FILE}`);
        return undo?.closest(".group")?.textContent ?? null;
      };

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-1",
        timestamp: 4,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "a".repeat(64),
        afterHash: "b".repeat(64),
        additions: 3,
        deletions: 1,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+3\u22121$/);
      });

      deliverBlockEvent({
        type: "file_change.completed",
        blockId: "edit-2",
        timestamp: 5,
        filePath: LIVE_FILE,
        operation: "edit",
        diffSource: "snapshot",
        beforeHash: "b".repeat(64),
        afterHash: "c".repeat(64),
        additions: 2,
        deletions: 0,
        reason: "snapshot",
      });
      await waitFor(() => {
        expect(rowText()).toMatch(/\+5\u22121$/);
      });
    });
  });

  describe("the pinned todo list while a turn streams", () => {
    it("re-renders no todo row on a reasoning delta", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage(), streamingAssistantMessage()],
          activeTurn: runningActiveTurn(),
        });
      });
      deliverBlockEvent({
        type: "todo.updated",
        blockId: "todo-live",
        timestamp: 4,
        items: [
          { id: "todo-a", text: "Draft the plan", status: "pending" },
          { id: "todo-b", text: "Ship the fix", status: "pending" },
        ],
      });
      const panel = () => screen.getByTestId("pinned-todo-panel");
      await waitFor(() => {
        expect(panel()).not.toBeNull();
      });
      const toggle = () => within(panel()).getByRole("button");
      const streamOneDelta = async (
        delta: string,
        timestamp: number,
      ): Promise<number> => {
        await advanceLegendListTime(500);
        pendingTodoIconSpy.renders = 0;
        // Idle time alone repaints nothing, so a count after the delta is the delta's.
        await advanceLegendListTime(500);
        expect(pendingTodoIconSpy.renders).toBe(0);
        deliverBlockEvent({
          type: "reasoning.delta",
          blockId: "think-live",
          timestamp,
          delta,
        });
        await waitFor(() => {
          expect(
            screen.getByText(delta.trim(), { exact: false }),
          ).not.toBeNull();
        });
        await advanceLegendListTime(500);
        return pendingTodoIconSpy.renders;
      };

      // The same checklist may also be drawn in the transcript, and that card
      // re-renders with its message on every delta. Measure it alone with the
      // dock's list folded; opening the list must then add nothing to it.
      expect(screen.queryByTestId("pinned-todo-list")).toBeNull();
      const transcriptOnly = await streamOneDelta(" First thought.", 5);

      fireEvent.click(toggle());
      await waitFor(() => {
        expect(
          screen.getByText("Ship the fix", { selector: "span" }),
        ).not.toBeNull();
        expect(screen.getByTestId("pinned-todo-list")).not.toBeNull();
      });
      expect(await streamOneDelta(" Second thought.", 6)).toBe(transcriptOnly);
    });
  });

  // The composer render-count proof lives in `chat-tile-composer-rerender.test.tsx`
  // (it instruments composer renders directly). Behaviour coverage for the
  // stop/running transitions is exercised by the other tests above.

  describe("a hidden chat tile whose turn is streaming still acts on the live session", () => {
    interface HiddenStreamingTile {
      readonly setPaneVisible: (paneVisible: boolean) => void;
    }

    function renderHiddenStreamingTile(): HiddenStreamingTile {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      // One element for good: a task switch does not draw what holds the tile.
      const tile = chatTileTestTree(queryClient, true, CHAT_ARTIFACT);
      const tree = (paneVisible: boolean) => (
        <KeptSurface visible={paneVisible} focused={paneVisible}>
          {tile}
        </KeptSurface>
      );
      const rendered = render(tree(true));
      return {
        setPaneVisible: (paneVisible: boolean): void => {
          rendered.rerender(tree(paneVisible));
        },
      };
    }

    function emitStreamingSnapshot(input: {
      readonly messages: ReadonlyArray<Message>;
      readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
    }): void {
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: input.queueItems,
          settings: SESSION_SETTINGS,
          messages: input.messages,
          activeTurn: runningActiveTurn(),
          pendingInterviews: input.pendingInterviews,
        });
      });
    }

    async function mountHiddenStreamingTile() {
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      // Composer focus also blocks fullscreen; only the approval or interview
      // may be what holds it here.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      emitStreamingSnapshot({
        messages: [hostUserMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      return tile;
    }

    it("catches up a frozen streaming transcript on reveal, holds paint through layout, and skips the hold when current", async () => {
      prepareShortChat();
      advanceElapsedTimeWithListClock();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = await mountHiddenStreamingTile();
      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingAssistantMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      await screen.findByText("Weighing the options.", { exact: false });
      await settleLegendList();
      const instanceId = CHAT_ARTIFACT.instanceId;
      const holds: boolean[] = [];
      onTestFinished(
        subscribeTileSurfacePaintHold(instanceId, () => {
          holds.push(isTileSurfacePaintHeld(instanceId));
        }),
      );
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (!handle) throw new Error("missing streaming session");
      const visibility = vi.spyOn(handle, "setSurfaceVisibility");
      // The body asks for it once each time it is drawn, and nothing else does.
      const body = vi.spyOn(
        backgroundTranscriptModule,
        "useBackgroundTranscript",
      );
      const debug = vi.spyOn(appLogger, "debug");
      tile.setPaneVisible(false);
      expect(visibility).toHaveBeenCalledWith("tab-test", false);
      expect(body).not.toHaveBeenCalled();
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Comparing costs.",
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        screen.queryByText("Comparing costs.", { exact: false }),
      ).toBeNull();
      expect(
        screen.getByText("Weighing the options.", { exact: false }),
      ).toBeTruthy();
      visibility.mockClear();
      body.mockClear();
      // It missed something: it is drawn once, in the render that shows it.
      tile.setPaneVisible(true);
      expect(
        body.mock.invocationCallOrder.filter(
          (call) => call < visibility.mock.invocationCallOrder[0],
        ),
      ).toHaveLength(1);
      expect(holds).toEqual([true]);
      await screen.findByText("Comparing costs.", { exact: false });
      let heldMs = 0;
      while (isTileSurfacePaintHeld(instanceId)) {
        if (heldMs >= REVEAL_PAINT_HOLD_CAP_MS) {
          throw new Error("the hold was never released by the transcript");
        }
        await advanceLegendListFrames(1);
        heldMs += 16;
      }
      expect(heldMs).toBeLessThan(REVEAL_PAINT_HOLD_CAP_MS / 2);
      // The wait above can outlast the cap before `heldMs` starts counting.
      expect(debug).not.toHaveBeenCalledWith(
        "[chat-tile] revealed transcript painted before laid out",
        expect.anything(),
      );
      expect(holds).toEqual([true, false]);
      // Unchanged hide + reveal takes no paint hold.
      tile.setPaneVisible(false);
      tile.setPaneVisible(true);
      expect(holds).toEqual([true, false]);
      // Streaming delta followed by turn end catches up at idle, so a later
      // reveal is already current and takes no paint hold.
      tile.setPaneVisible(false);
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 5,
        delta: " Settled at rest.",
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        screen.queryByText("Settled at rest.", { exact: false }),
      ).toBeNull();
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "idle",
          activeTurn: null,
        });
      });
      await waitFor(() => {
        expect(
          screen.getByText("Settled at rest.", { exact: false }),
        ).toBeTruthy();
      });
      await settleLegendList();
      tile.setPaneVisible(true);
      expect(holds).toEqual([true, false]);
    });

    it("keeps a visible unfocused split partner following live rows while a hidden tab on the same handle stays frozen", async () => {
      advanceElapsedTimeWithListClock();
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const twin = { ...CHAT_ARTIFACT, instanceId: "inst-split-partner" };
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      onTestFinished(() => queryClient.clear());
      const splitTree = (secondSelected: boolean) =>
        chatTileProviders(
          queryClient,
          <>
            <div data-testid="visible-unfocused-partner">
              <PaneSurfaceActivityContext
                value={{ visible: true, focused: false }}
              >
                <TabBodySelectedContext value>
                  <ChatTile
                    node={CHAT_ARTIFACT}
                    viewTabId="tab-split-visible"
                    tileId="pane-visible"
                    isActive={false}
                  />
                </TabBodySelectedContext>
              </PaneSurfaceActivityContext>
            </div>
            <div data-testid="hidden-background-partner">
              <PaneSurfaceActivityContext
                value={{ visible: true, focused: false }}
              >
                <TabBodySelectedContext value={secondSelected}>
                  <ChatTile
                    node={twin}
                    viewTabId="tab-split-hidden"
                    tileId="pane-hidden"
                    isActive={false}
                  />
                </TabBodySelectedContext>
              </PaneSurfaceActivityContext>
            </div>
          </>,
          HOST_ID,
        );
      const mounted = render(splitTree(true));
      onTestFinished(() => mounted.unmount());
      await waitFor(() => {
        expect(
          screen.queryAllByTestId("chat-tile-pre-content-chat-1"),
        ).toHaveLength(0);
      });
      await settleLegendList();
      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingAssistantMessage()],
        pendingInterviews: [],
        queueItems: [],
      });
      const visiblePartner = screen.getByTestId("visible-unfocused-partner");
      const hiddenPartner = screen.getByTestId("hidden-background-partner");
      await within(visiblePartner).findByText("Weighing the options.", {
        exact: false,
      });
      await within(hiddenPartner).findByText("Weighing the options.", {
        exact: false,
      });
      // Hide only the second view on the shared handle, then stream.
      mounted.rerender(splitTree(false));
      deliverBlockEvent({
        type: "reasoning.delta",
        blockId: "think-live",
        timestamp: 4,
        delta: " Unfocused split keeps up.",
      });
      await within(visiblePartner).findByText("Unfocused split keeps up.", {
        exact: false,
      });
      await advanceLegendListTime(HIDDEN_FLUSH_INTERVAL_MS);
      expect(
        within(hiddenPartner).getByText("Weighing the options.", {
          exact: false,
        }),
      ).toBeTruthy();
      expect(
        within(hiddenPartner).queryByText("Unfocused split keeps up.", {
          exact: false,
        }),
      ).toBeNull();
    });

    it("B1 - an approval answered elsewhere releases the fullscreen blocker while hidden", async () => {
      const tile = await mountHiddenStreamingTile();
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: {
            kind: "tool",
            approvalId: "approval-1",
            toolName: "edit",
            description: "Apply change",
            input: null,
            planId: null,
            actions: [],
            requestedAt: 2,
            reason: null,
            reviewing: null,
          },
        });
      });
      expect(isAppFullscreenBlocked()).toBe(true);

      tile.setPaneVisible(false);
      act(() => {
        chatHarness.callbacks().onApprovalResolved({
          kind: "approvalResolved",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approvalId: "approval-1",
          decision: { approved: true },
          resolvedAt: 3,
        });
      });

      await waitFor(() => {
        expect(isAppFullscreenBlocked()).toBe(false);
      });
    });

    it("B1 - an interview that arrives while hidden blocks MCP app fullscreen", async () => {
      const tile = await mountHiddenStreamingTile();
      tile.setPaneVisible(false);
      expect(isAppFullscreenBlocked()).toBe(false);

      emitStreamingSnapshot({
        messages: [hostUserMessage(), streamingInterviewAssistantMessage()],
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
        queueItems: [],
      });

      await waitFor(() => {
        // The blocker, not composer focus (which also blocks fullscreen).
        expect(
          document.activeElement?.closest("[data-composer-editor]") ?? null,
        ).toBeNull();
        expect(isAppFullscreenBlocked()).toBe(true);
      });
    });

    const D_QUEUE_ITEM: ChatQueuedItem = {
      kind: "prompt",
      queueItemId: "queue-hidden-item",
      messageId: "message-hidden-item",
      message: {
        kind: "user",
        content: QUEUED_CONTENT,
        browserAnnotations: [],
      },
      sender: { type: "user", userId: "owner-1" },
      settings: SESSION_SETTINGS,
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

    function emitQueue(
      status: "running" | "paused",
      items: ReadonlyArray<ChatQueuedItem>,
    ): void {
      act(() => {
        chatHarness.callbacks().onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          queue: { status, items: [...items] },
        });
      });
    }

    it("B2 - a missing-attachment send failure for a paused queued item is repaired while hidden", async () => {
      installFreshIndexedDb();
      resetQueuedPromptBlobRepairForTests();
      const toastError = vi.spyOn(toast, "error").mockReturnValue("toast-id");
      const tile = await mountHiddenStreamingTile();
      emitQueue("paused", [D_QUEUE_ITEM]);
      tile.setPaneVisible(false);

      act(() => {
        chatHarness.callbacks().onEventAppended({
          kind: "eventAppended",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          event: {
            eventId: "event-missing-bytes",
            type: "send.failed",
            timestamp: 4,
            clientActionId: null,
            actor: null,
            message: "Couldn't attach an image.",
            turnId: null,
            messageId: null,
            queueItemId: D_QUEUE_ITEM.queueItemId,
            approvalId: null,
            blockId: null,
            severity: "error",
            metadata: {
              code: "MISSING_ATTACHMENT_BYTES",
              queueItemId: D_QUEUE_ITEM.queueItemId,
              messageId: D_QUEUE_ITEM.messageId,
              missingHashes: ["a".repeat(64)],
            },
          },
        });
      });

      // No local bytes for the hash: the pass ran and told the person.
      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith("Couldn't attach an image");
      });
    });

    it("B5 - a HOST_OLDER_THAN_DATA close is recorded while hidden, before the transcript catches up", async () => {
      resetHostOlderThanDataRefusalsForTests();
      const tile = await mountHiddenStreamingTile();
      tile.setPaneVisible(false);

      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: HOST_OLDER_THAN_DATA_FATAL_CODE,
              reason: "The host is older than the data",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });

      // Read in the same act: a close also ends the turn, so the frozen
      // transcript would catch up at idle shortly after.
      expect(
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: null,
        }),
      ).toBe(true);
    });

    it("keeps a refused build blocked during a transcript-preserving retry until a new baseline lands", async () => {
      resetHostOlderThanDataRefusalsForTests();
      await mountHiddenStreamingTile();
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected live chat");
      const refused = () =>
        hostRefusesEpicStore({
          hostId: HOST_ID,
          epicId: EPIC_ID,
          hostVersion: null,
        });
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: HOST_OLDER_THAN_DATA_FATAL_CODE,
              reason: "The host is older than the data",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
      expect(refused()).toBe(true);
      chatHarness.installDeferred();
      act(() => {
        handle.store.getState().retryKeepingTranscript();
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
      });
      expect(handle.store.getState().snapshotLoaded).toBe(true);
      expect(handle.store.getState().fatalClose).toBeNull();
      expect(refused()).toBe(true);
      act(() => {
        emitChatSnapshot(
          chatHarness.callbacks(),
          "owner",
          [],
          SESSION_SETTINGS,
        );
      });
      expect(refused()).toBe(false);
    });

    it("B6 - an accepted inline edit ends while hidden, releasing the epic's park veto", async () => {
      // The message's Edit is in the transcript's Detailed view.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      fireEvent.click(getButtonByAriaLabel("Edit message"));
      pasteInlineEditText(" updated");
      fireEvent.click(getButtonByAriaLabel("Send edit"));
      await waitFor(() => {
        expect(chatHarness.sent.at(-1)?.kind).toBe("editUserMessage");
      });
      const frame = chatHarness.sent.at(-1);
      if (frame === undefined || frame.kind !== "editUserMessage") {
        throw new Error("expected editUserMessage frame");
      }
      expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      tile.setPaneVisible(false);
      act(() => {
        chatHarness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          clientActionId: frame.clientActionId,
          action: "editUserMessage",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });

      expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
    });

    it("B7 - a queue edit whose prompt persisted while hidden is closed", async () => {
      dockChat.forced = true;
      const tile = renderHiddenStreamingTile();
      await waitForChatTileLoaded();
      emitStreamingSnapshot({
        messages: [hostUserMessage()],
        pendingInterviews: [],
        queueItems: [D_QUEUE_ITEM],
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit queued message" }),
      );
      expect(screen.getByTestId("queue-edit-draft-pill")).not.toBeNull();

      tile.setPaneVisible(false);
      emitStreamingSnapshot({
        messages: [
          hostUserMessage(),
          { ...hostUserMessage(), messageId: D_QUEUE_ITEM.messageId },
        ],
        pendingInterviews: [],
        queueItems: [D_QUEUE_ITEM],
      });

      await waitFor(() => {
        expect(screen.queryByTestId("queue-edit-draft-pill")).toBeNull();
      });
    });

    it("B4 - a deferred first settings edit is dropped once rows arrive while hidden", async () => {
      installSignedOutCodexAccounts();
      const accounts = composerProvidersTestState.providers ?? [];
      // The real query, which this suite's host never answers.
      composerProvidersTestState.providers = null;
      recordNegotiatedHostMethods(HOST_ID, [
        "chat.prestartRuntime",
        "epic.updateChatRunSettings",
      ]);
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(
          EPIC_ID,
          HOST_ID,
          { ...QUEUED_SETTINGS, profileId: "profile-work" },
          1,
        );
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("codex", "profile-home");
      useComposerDraftStore.setState({ drafts: {} });
      chatHarness.teardown();
      chatHarness.installDeferred();
      const tile = renderHiddenStreamingTile();
      await advanceLegendListTime(0);
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [],
          activeTurn: null,
        });
      });
      await settleLegendList();
      await waitFor(() =>
        expect(getFocusedComposerControls()?.catalogSelection.profileId).toBe(
          "profile-work",
        ),
      );
      const composer = getFocusedComposerControls();
      if (composer === null) {
        throw new Error("expected focused composer controls");
      }
      // Before the account list answers, the first edit of a blank chat waits.
      act(() => composer.controls.setReasoning("medium"));
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);

      // The first turn starts while the tile is behind another, and its rows
      // arrive there.
      tile.setPaneVisible(false);
      act(() => {
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: runningActiveTurn(),
        });
      });
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: null,
          messages: [hostUserMessage()],
          activeTurn: runningActiveTurn(),
        });
      });
      act(() => composerProvidersTestState.publish([...accounts]));
      await advanceLegendListTime(500);

      // The chat has rows, so the deferred edit is no longer the first one.
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    /** A streaming hidden tile with a row the hidden transcript has not drawn, then an approval. */
    async function hiddenTileAsksApproval(
      reviewing: "checking" | null,
    ): Promise<void> {
      const tile = await mountHiddenStreamingTile();
      await settleLegendList();
      tile.setPaneVisible(false);
      emitStreamingSnapshot({
        messages: [
          hostUserMessage(),
          { ...hostUserMessage(), messageId: "message-while-hidden" },
        ],
        pendingInterviews: [],
        queueItems: [],
      });
      await settleLegendList();
      expect(screen.getAllByText("Host chat content")).toHaveLength(1);

      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: {
            kind: "tool",
            approvalId: "approval-hidden",
            toolName: "edit",
            description: "Apply change",
            input: null,
            planId: null,
            actions: [],
            requestedAt: 2,
            reason: null,
            reviewing,
          },
        });
      });
      await settleLegendList();
    }

    it("catches the hidden transcript up when the streaming turn stops for an approval", async () => {
      await hiddenTileAsksApproval(null);

      await waitFor(() => {
        expect(screen.getAllByText("Host chat content")).toHaveLength(2);
      });
    });

    it("keeps the hidden transcript frozen while a judge checks the approval and the stream goes on", async () => {
      await hiddenTileAsksApproval("checking");

      await advanceLegendListTime(500);
      expect(screen.getAllByText("Host chat content")).toHaveLength(1);
    });
  });

  describe("the fixed greeting recorded for an added bot", () => {
    const GREETED_AT = Date.now();

    function recordFixed(taskId: string): void {
      recordChatGreeting({
        chatId: CHAT_ARTIFACT.id,
        taskId,
        script: "bot",
        mode: "fixed",
        at: GREETED_AT,
      });
    }

    function recordedMode(): string | null {
      return readChatGreeting(CHAT_ARTIFACT.id)?.mode ?? null;
    }

    /** A user message as the host's snapshot stores it. */
    function storedRow(
      messageId: string,
      text: string,
      sender: OpenMessage["sender"],
    ): OpenMessage {
      return {
        role: "user",
        messageId,
        sender,
        message: {
          kind: "user",
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
          browserAnnotations: [],
        },
        timestamp: 5,
        sessionAnchor: null,
      };
    }

    function liveHandle(): ChatSessionStoreHandle {
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      return handle;
    }

    /** The session as a loaded chat with no row in it. */
    function loadEmpty(handle: ChatSessionStoreHandle): void {
      act(() => {
        handle.store.setState((session) => ({
          snapshotLoaded: true,
          messages: [],
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
        }));
      });
    }

    afterEach(() => {
      forgetChatGreeting(CHAT_ARTIFACT.id);
    });

    it("draws the greeting above the first message of a chat that opens with an ordinary row", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      expect(screen.getByTestId("chat-greeting-intro")).not.toBeNull();
    });

    it("draws no fixed greeting over a chat that opens with a greeting row of its own", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
          messages: [
            storedRow(
              botGreetingMessageId(CHAT_ARTIFACT.id),
              "Greet the person.",
              {
                type: "agent",
                harnessId: "claude",
                agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
                displayName: null,
                reply: { expectsReply: false },
                inReplyTo: null,
              },
            ),
            storedRow("person-row", "Historical hello", {
              type: "user",
              userId: "owner-1",
            }),
          ],
        }));
      });
      await settleLegendList();

      expect(
        document.querySelector('[data-message-id="person-row"]'),
      ).not.toBeNull();
      expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
      expect(recordedMode()).toBe("fixed");
    });

    it("draws no fixed greeting while rows exist and the first one is not delivered yet", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();
      expect(screen.getByTestId("chat-greeting-intro")).not.toBeNull();

      act(() => {
        liveHandle().store.setState((session) => ({
          messages: [
            storedRow("later-row", "A later row", {
              type: "user",
              userId: "owner-1",
            }),
          ],
          transcriptDerived: {
            latestAssistantUsage: null,
            pinnedTodo: null,
            pinnedTaskTodoItems: [],
            latestForkableAssistantMessageId: null,
            restorableSetupInterruption: null,
            interviewAnswerability: [],
            latestAssistantAuthFailureTurnKey: null,
            setupCardWindows: [],
          },
          transcriptWindow: {
            ...session.transcriptWindow,
            rowCount: 3,
            skeleton: [
              undefined,
              skeletonEntry("row-1"),
              skeletonEntry("row-2"),
            ],
          },
        }));
      });
      await settleLegendList();

      expect(screen.queryByTestId("chat-greeting-intro")).toBeNull();
    });

    it("stays fixed while the first snapshot arrives with rows, as a delayed populated one does", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      expect(recordedMode()).toBe("fixed");
    });

    it("turns to none when the tile's own live session loads empty", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());

      await waitFor(() => {
        expect(recordedMode()).toBe("none");
      });
    });

    it("stays fixed while the only row so far is a settled setup card the Focused index does not list", async () => {
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState((session) => ({
          snapshotLoaded: true,
          messages: [],
          transcriptDerived: {
            latestAssistantUsage: null,
            pinnedTodo: null,
            pinnedTaskTodoItems: [],
            latestForkableAssistantMessageId: null,
            restorableSetupInterruption: null,
            interviewAnswerability: [],
            latestAssistantAuthFailureTurnKey: null,
            setupCardWindows: [
              {
                createdAt: 4,
                windowIndex: 0,
                isActive: false,
                hasCreatingEvent: true,
              },
            ],
          },
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
        }));
      });
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
    });

    it("turns to none in the Detailed view too, where no greeting is drawn", async () => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      recordFixed(EPIC_ID);
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());

      await waitFor(() => {
        expect(recordedMode()).toBe("none");
      });
    });

    it("stays fixed for a record of another task under the same chat id", async () => {
      recordFixed("another-task");
      renderChatTile();
      await waitForChatTileLoaded();

      loadEmpty(liveHandle());
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
      expect(readChatGreeting(CHAT_ARTIFACT.id)?.taskId).toBe("another-task");
    });

    it("stays fixed in a published copy that loaded empty", async () => {
      recordFixed(EPIC_ID);
      const liveTile = renderChatTile();
      await waitForChatTileLoaded();
      const handle = liveHandle();
      liveTile.unmount();
      loadEmpty(handle);

      renderRestingCopy(handle, READ_ON_ITS_HOST);
      await settleLegendList();

      expect(recordedMode()).toBe("fixed");
    });
  });

  describe("reply quote glide jump", () => {
    function liveHandle(): ChatSessionStoreHandle {
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the chat session handle");
      return handle;
    }

    function loadReplyRows(): void {
      act(() => {
        liveHandle().store.setState((session) => ({
          transcriptWindow: { ...session.transcriptWindow, rowCount: 0 },
          messages: [
            {
              role: "user",
              messageId: "msg-early",
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: {
                  type: "doc",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Early question" }],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: 5,
              sessionAnchor: null,
            },
            {
              role: "user",
              messageId: "msg-reply",
              sender: { type: "user", userId: "owner-1" },
              message: {
                kind: "user",
                content: {
                  type: "doc",
                  content: [
                    courierReplyQuoteNode({
                      author: "You",
                      text: "Early question",
                      quoted: { kind: "message", messageId: "msg-early" },
                    }),
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Follow-up reply" }],
                    },
                  ],
                },
                browserAnnotations: [],
              },
              timestamp: 10,
              sessionAnchor: null,
            },
          ],
        }));
      });
    }

    it("pressing a reply quote parks a tile-scoped glide jump request", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      loadReplyRows();
      await settleLegendList();

      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);
      const parked: ChatTranscriptJumpRequest[] = [];
      const unsubscribe = useChatTranscriptJumpStore.subscribe((state) => {
        const request = state.requestsByChatId[key];
        if (request !== undefined) parked.push(request);
      });
      onTestFinished(unsubscribe);

      fireEvent.click(
        screen.getByRole("button", {
          name: /Early question.*go to message/i,
        }),
      );

      expect(parked).toHaveLength(1);
      expect(parked[0]).toMatchObject({
        target: { kind: "message", messageId: "msg-early" },
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        glide: "conversation",
      });
    });

    it("pressing a reply quote in Detailed view lands the detailed glide", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const surface = vi.spyOn(chatMessagesModule, "ChatMessages");
      onTestFinished(() => surface.mockRestore());
      renderChatTile();
      await waitForChatTileLoaded();
      loadReplyRows();
      await settleLegendList();

      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);
      fireEvent.click(
        screen.getByRole("button", {
          name: /Early question.*go to message/i,
        }),
      );
      await waitFor(() => {
        expect(
          useChatTranscriptJumpStore.getState().requestsByChatId[key],
        ).toBeUndefined();
        const request = surface.mock.calls
          .map(([props]) => props.scrollRequest)
          .find(
            (candidate) =>
              candidate?.kind === "message" &&
              candidate.messageId === "msg-early",
          );
        expect(request).toBeDefined();
        if (request?.kind !== "message")
          throw new Error("expected a message scroll request");
        expect(request.glide).toBe("detailed");
      });
    });

    it("keeps an unloaded Detailed glide parked until the tile switches to the conversation", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      renderChatTile();
      await waitForChatTileLoaded();
      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);

      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestTileGlideJump(
            HOST_ID,
            CHAT_ARTIFACT.id,
            CHAT_ARTIFACT.instanceId,
            {
              target: { kind: "message", messageId: "msg-not-loaded-yet" },
              view: "detailed",
            },
          );
      });
      await settleLegendList();
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toMatchObject({
        target: { kind: "message", messageId: "msg-not-loaded-yet" },
        glide: "detailed",
      });

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      await settleLegendList();
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });

    it("an open-request jump from the same tile parks a request without glide", async () => {
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => {
        liveHandle().store.setState({
          pendingRequests: [
            inputRequest(
              "req-currency",
              questionInput("Currency", [choiceField("c", {})]),
              {},
            ),
          ],
        });
      });
      await settleLegendList();

      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);
      const parked: ChatTranscriptJumpRequest[] = [];
      const unsubscribe = useChatTranscriptJumpStore.subscribe((state) => {
        const request = state.requestsByChatId[key];
        if (request !== undefined) parked.push(request);
      });
      onTestFinished(unsubscribe);

      fireEvent.click(screen.getByTestId("chat-dock-requests-chip"));
      const list = screen.getByTestId("open-requests-list");
      fireEvent.click(
        within(list).getByRole("button", { name: "Next request" }),
      );

      expect(parked).toHaveLength(1);
      expect(parked[0]?.glide).toBeUndefined();
      expect("glide" in (parked[0] ?? {})).toBe(false);
    });

    it("consumes a parked unloaded glide request when the tile switches to the Detailed view", async () => {
      onTestFinished(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, false);
      });
      renderChatTile();
      await waitForChatTileLoaded();

      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);
      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestTileGlideJump(
            HOST_ID,
            CHAT_ARTIFACT.id,
            CHAT_ARTIFACT.instanceId,
            {
              target: { kind: "message", messageId: "msg-not-loaded-yet" },
              view: "conversation",
            },
          );
      });
      await settleLegendList();

      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toMatchObject({
        target: { kind: "message", messageId: "msg-not-loaded-yet" },
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        glide: "conversation",
      });

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
      });
      await settleLegendList();

      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });

    it("lands a parked reply quote without glide after its row arrives", async () => {
      const surface = vi.spyOn(chatMessagesModule, "ChatMessages");
      onTestFinished(() => surface.mockRestore());
      renderChatTile();
      await waitForChatTileLoaded();

      const targetMessageId = "msg-arrives-after-quote";
      const key = chatTranscriptJumpKey(HOST_ID, CHAT_ARTIFACT.id);
      act(() => {
        useChatTranscriptJumpStore
          .getState()
          .requestTileGlideJump(
            HOST_ID,
            CHAT_ARTIFACT.id,
            CHAT_ARTIFACT.instanceId,
            {
              target: { kind: "message", messageId: targetMessageId },
              view: "conversation",
            },
          );
      });
      await waitFor(() => {
        expect(
          useChatTranscriptJumpStore.getState().requestsByChatId[key],
        ).toMatchObject({
          target: { kind: "message", messageId: targetMessageId },
          glide: "conversation",
        });
      });

      const arrivingMessage = {
        role: "user" as const,
        messageId: targetMessageId,
        sender: { type: "user" as const, userId: "owner-1" },
        message: {
          kind: "user" as const,
          content: {
            type: "doc" as const,
            content: [
              {
                type: "paragraph" as const,
                content: [{ type: "text" as const, text: "Arrived question" }],
              },
            ],
          },
          browserAnnotations: [],
        },
        timestamp: 5,
        sessionAnchor: null,
      };
      act(() => {
        liveHandle().store.setState((session) => ({
          messages: [...session.messages, arrivingMessage],
        }));
      });

      await waitFor(() => {
        const request = surface.mock.calls
          .map(([props]) => props.scrollRequest)
          .find(
            (candidate) =>
              candidate?.kind === "message" &&
              candidate.messageId === targetMessageId,
          );
        expect(request).toBeDefined();
        if (request?.kind !== "message")
          throw new Error("expected a message scroll request");
        expect(request.glide).toBeUndefined();
        expect("glide" in request).toBe(false);
      });
    });
  });

  describe("a chat moving live to another computer", () => {
    const CARRIED_MESSAGE: OpenMessage = {
      role: "user",
      messageId: "message-carried",
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Carried across the move" }],
            },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: 1,
      sessionAnchor: null,
    };

    afterEach(() => {
      resetChatLiveMovesForTests();
      __resetAppLocalNotificationsStoreForTests();
      closeChangeHost(CHAT_TILE_TAB_ID);
      useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
    });

    /** The dialog draws only while the chat has a tab on the task's canvas. */
    function openThisChatTab(): void {
      openMovedChatTab({
        tabId: CHAT_TILE_TAB_ID,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: HOST_ID,
      });
    }

    function move(sourceHostId: string, targetHostId: string) {
      return {
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        sourceHostId,
        targetHostId,
        targetLabel: "Studio",
      };
    }

    /** A move onto this tile's host, whose session has no snapshot yet. */
    function renderDestinationMidMove() {
      chatHarness.installDeferred();
      beginChatLiveMove({
        ...move("host-source", HOST_ID),
        carriedMessages: [CARRIED_MESSAGE],
        carriedTranscriptWindow: null,
        retry: null,
      });
      return renderChatTile();
    }

    /** Send refused: `aria-disabled` when it carries a hint, `disabled` without. */
    function sendRefused(): boolean {
      const button = screen.getByRole("button", { name: "Send" });
      return (
        button.getAttribute("aria-disabled") === "true" ||
        button.hasAttribute("disabled")
      );
    }

    it("keeps the conversation up and locks only the composer until the destination session is live", async () => {
      renderDestinationMidMove();

      const status = await screen.findByTestId("chat-live-move-status");
      expect(status.textContent).toContain("Moving to Studio…");
      await settleLegendList();
      expect(await screen.findByText("Carried across the move")).toBeTruthy();
      expect(sendRefused()).toBe(true);

      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshot(chatHarness.callbacks(), "owner", [], null);
      });

      await waitFor(() => {
        expect(screen.queryByTestId("chat-live-move-status")).toBeNull();
      });
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
      expect(sendRefused()).toBe(false);
    });

    it("withdraws the old host's stream failure raised mid-move once the destination is live", async () => {
      renderDestinationMidMove();
      await screen.findByTestId("chat-live-move-status");
      useAppLocalNotificationsStore.getState().activateIdentity("owner-1");
      act(() => {
        emitChatStreamErrorNotification({
          hostId: "host-source",
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          details: {
            code: "CHAT_NOT_VISIBLE",
            reason: "The chat is not on this computer.",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        });
      });

      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshot(chatHarness.callbacks(), "owner", [], null);
      });

      await waitFor(() => {
        expect(useAppLocalNotificationsStore.getState().byId).toEqual({});
      });
    });

    it("releases the move when the destination's lease goes dead, rather than staying on Moving", async () => {
      poolChatRoutingTestState.enabled = true;
      poolChatRoutingTestState.directoryEnabled = true;
      poolChatRoutingTestState.directoryConcluded = true;
      poolChatRoutingTestState.directoryEntryHostId = HOST_ID;
      const authority = startChatTileLossAuthority(HOST_ID);
      renderDestinationMidMove();
      await screen.findByTestId("chat-live-move-status");

      act(() => {
        authority.loseSession(HOST_ID);
        authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
      });

      await waitFor(() => {
        expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
      });
      expect(screen.queryByTestId("chat-live-move-status")).toBeNull();
    });

    it.each([
      { code: "CHAT_NOT_VISIBLE", phase: null },
      { code: "CHAT_STORE_UNUSABLE", phase: "failed" },
    ])(
      "ends the wait when the destination closes $code, leaving phase $phase",
      async ({ code, phase }) => {
        renderDestinationMidMove();
        await screen.findByTestId("chat-live-move-status");

        act(() => {
          chatHarness.callbacks().onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code,
                reason: "The chat could not be opened.",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            null,
            null,
          );
        });

        await waitFor(() => {
          expect(
            getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase ?? null,
          ).toBe(phase);
        });
      },
    );

    /** The destination closes this tile's chat: a move there ended without it. */
    function closeForFailedMove(): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "CHAT_MOVE_FAILED",
              reason: "The move did not finish.",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    it("moves the chat again from a failed move's Try again, waiting until the host takes it", async () => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      renderDestinationMidMove();
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.accepted).toBe(false);
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });
      const streams = chatHarness.streamCreations();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(chatHarness.streamCreations()).toBe(streams);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase).toBe("moving");

      // Once the host has taken the move, that close is this move's failure.
      act(() => {
        completeChatLiveMoveRequest({
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
          ownerHostId: HOST_ID,
          targetLabel: null,
        });
      });

      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.phase).toBe("failed");
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)?.retry).toBe(retry);
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it("keeps the carried conversation up while a second try waits, until that try fails", async () => {
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      renderDestinationMidMove();
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: [CARRIED_MESSAGE],
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await settleLegendList();

      expect(await screen.findByText("Carried across the move")).toBeTruthy();

      act(() => {
        completeChatLiveMoveRequest({
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
          ownerHostId: HOST_ID,
          targetLabel: null,
        });
      });

      expect(screen.queryByText("Carried across the move")).toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    it.each([
      { tracked: "no tracked move", targetHostId: null },
      { tracked: "a move to another host", targetHostId: "host-other" },
    ])(
      "opens the chat again from a failed move's Try again with $tracked",
      async ({ targetHostId }) => {
        chatHarness.installDeferred();
        renderChatTile();
        await advanceLegendListTime(0);
        closeForFailedMove();
        const retry = vi.fn();
        if (targetHostId !== null) {
          act(() => {
            failChatLiveMove({
              ...move("host-source", targetHostId),
              errorMessage: null,
              retry,
            });
          });
        }
        expect(
          screen.getByText("This bot couldn’t move to the host."),
        ).toBeTruthy();
        expect(screen.getByText("The move did not finish.")).toBeTruthy();
        const streams = chatHarness.streamCreations();

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));

        expect(retry).not.toHaveBeenCalled();
        expect(chatHarness.streamCreations()).toBe(streams + 1);
      },
    );

    it("shows a failed move with Retry and Change host, leaving the composer usable", async () => {
      directoryListTestState.entries = [
        remoteEntry(HOST_ID, null),
        remoteEntry("host-target", null),
      ];
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();
      const retry = vi.fn();

      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry,
        });
      });

      expect(screen.getByText("Couldn't move to Studio.")).toBeTruthy();
      expect(sendRefused()).toBe(false);
      fireEvent.click(screen.getByTestId("chat-live-move-retry"));
      expect(retry).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId("chat-live-move-change-host"));
      expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("Couldn't move to Studio.")).toBeTruthy();
    });

    function nonAnsweringHostRows(hostId: string): ReadonlyArray<{
      readonly target: string;
      readonly listed: ReadonlyArray<HostDirectoryEntry>;
    }> {
      return [
        {
          target: "sleeps",
          listed: [
            remoteEntry(hostId, {
              ...sandboxFacts(null),
              state: "suspended",
            }),
          ],
        },
        {
          target: "is offline",
          listed: [offline(remoteEntry(hostId, null))],
        },
        { target: "is not listed", listed: [] },
      ];
    }

    it.each(nonAnsweringHostRows("host-target"))(
      "opens the list from a failed move's Retry, sending nothing, while its host $target",
      async ({ listed }) => {
        directoryListTestState.entries = [
          remoteEntry(HOST_ID, null),
          ...listed,
        ];
        openThisChatTab();
        renderChatTile();
        await waitForChatTileLoaded();
        const retry = vi.fn();
        act(() => {
          failChatLiveMove({
            ...move(HOST_ID, "host-target"),
            errorMessage: null,
            retry,
          });
        });

        fireEvent.click(screen.getByTestId("chat-live-move-retry"));

        expect(retry).not.toHaveBeenCalled();
        expect(
          screen.getByRole("dialog", { name: "Change host" }),
        ).toBeTruthy();
      },
    );

    it.each(nonAnsweringHostRows(HOST_ID))(
      "opens the list from a failed move's Try again, sending nothing, while its host $target",
      async ({ listed }) => {
        directoryListTestState.entries = listed;
        openThisChatTab();
        renderDestinationMidMove();
        await screen.findByTestId("chat-live-move-status");
        closeForFailedMove();
        const retry = vi.fn();
        act(() => {
          failChatLiveMove({
            ...move("host-source", HOST_ID),
            errorMessage: null,
            retry,
          });
        });

        fireEvent.click(screen.getByRole("button", { name: "Try again" }));

        expect(retry).not.toHaveBeenCalled();
        expect(
          screen.getByRole("dialog", { name: "Change host" }),
        ).toBeTruthy();
        expect(
          useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
        ).toMatchObject({
          chatId: CHAT_ARTIFACT.id,
          sourceHostId: "host-source",
        });
      },
    );

    it("opens the list when a second try waits past the deadline while its host goes offline", async () => {
      advanceElapsedTimeWithListClock();
      directoryListTestState.entries = [remoteEntry(HOST_ID, null)];
      openThisChatTab();
      const rendered = renderDestinationMidMove();
      await screen.findByTestId("chat-live-move-status");
      closeForFailedMove();
      const retry = vi.fn(() => {
        beginChatLiveMove({
          ...move("host-source", HOST_ID),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry,
        });
      });
      act(() => {
        failChatLiveMove({
          ...move("host-source", HOST_ID),
          errorMessage: null,
          retry,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

      directoryListTestState.entries = [offline(remoteEntry(HOST_ID, null))];
      rendered.rerender(
        chatTileTestTree(rendered.queryClient, true, CHAT_ARTIFACT),
      );
      await advanceLegendListTime(CHAT_LOAD_DEADLINE_MS + 1);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(retry).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
      ).toMatchObject({
        chatId: CHAT_ARTIFACT.id,
        sourceHostId: "host-source",
      });
    });

    it("asks to move to the computer picked in the message box's own computer control", async () => {
      const target = computer("host-target", "Studio");
      directoryListTestState.entries = [remoteEntry(HOST_ID, null), target];
      const binding = personalBinding(target.hostId);
      hostBindingsTestState.byHostId = new Map([
        [
          target.hostId,
          {
            ...binding,
            environment: { ...binding.environment, ownerId: "owner-1" },
          },
        ],
      ]);
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();

      act(() => workspaceSelectorTestState.moveToHost?.(target.hostId));

      expect(
        screen.getByRole("dialog", { name: "Move to Studio?" }),
      ).toBeTruthy();
      expect(
        useChangeHostDialogStore.getState().byTabId[CHAT_TILE_TAB_ID]?.chat,
      ).toMatchObject({ chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID });
    });

    it("keeps the Change host dialog open while a new move starts and is refused", async () => {
      openThisChatTab();
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry: null,
        });
      });
      fireEvent.click(screen.getByTestId("chat-live-move-change-host"));

      act(() => {
        beginChatLiveMove({
          ...move(HOST_ID, "host-target"),
          carriedMessages: null,
          carriedTranscriptWindow: null,
          retry: null,
        });
      });
      expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();

      // A refused move leaves no move behind.
      act(() => {
        clearChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id);
      });
      expect(screen.getByRole("dialog", { name: "Change host" })).toBeTruthy();
    });

    it("drops a failed move's banner on Dismiss", async () => {
      renderChatTile();
      await waitForChatTileLoaded();
      act(() => {
        failChatLiveMove({
          ...move(HOST_ID, "host-target"),
          errorMessage: null,
          retry: null,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

      expect(screen.queryByTestId("chat-live-move-failed")).toBeNull();
      expect(getChatLiveMove(EPIC_ID, CHAT_ARTIFACT.id)).toBeNull();
    });
  });

  describe("picks made while the chat's sandbox sleeps", () => {
    const OWN: ChatRunSettings = {
      harnessId: "codex",
      model: "queued-model",
      permissionMode: "full_access",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    };
    const ON_AUTO: ChatRunSettings = { ...OWN, permissionMode: "auto" };
    const PICKED_MODEL = "claude-live, Thinking high";
    const AUTO_LABEL = "Auto — Experimental";

    function catalogRow(
      id: GuiHarnessCatalogEntry["id"],
      supportedPermissionModes: GuiHarnessCatalogEntry["supportedPermissionModes"],
      slug: string,
    ): GuiHarnessCatalogEntry {
      return {
        ...harnessCatalogRow({ id, supportedPermissionModes }),
        models: [modelCatalogRow(id, slug)],
      };
    }

    const EVERY_MODE: GuiHarnessCatalogEntry["supportedPermissionModes"] = [
      "supervised",
      "full_access",
      "auto",
    ];

    beforeEach(() => {
      // The line Auto is offered from.
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.toolbarModelsReady = true;
      harnessCatalogTestState.harnesses = [
        catalogRow("claude", EVERY_MODE, "claude-live"),
        catalogRow("codex", EVERY_MODE, "queued-model"),
        catalogRow("cursor", ["full_access"], "composer-live"),
      ];
      workspaceRpcTestState.answerSettingsWrite = null;
    });

    afterEach(() => {
      workspaceRpcTestState.answerSettingsWrite = null;
      useKeptPicksStore.setState({ byChat: {} });
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
    });

    function composer() {
      const focused = getFocusedComposerControls();
      if (focused === null) throw new Error("expected composer controls");
      return focused;
    }

    /** A model with its effort, and Auto, as a person picks them in the box. */
    function pickModelAndAuto(): void {
      act(() => composer().controls.selectModel("claude", "claude-live"));
      act(() => composer().controls.setReasoning("high"));
      act(() => composer().controls.setPermission("auto"));
    }

    interface SleepingCopy {
      readonly copy: string;
      readonly render: (handle: ChatSessionStoreHandle) => RenderResult;
    }

    const PERSONAL: SleepingCopy = {
      copy: "a personal sandbox's copy",
      render: (handle) => renderRestingCopy(handle, READ_ON_ITS_HOST),
    };
    const COPIES: ReadonlyArray<SleepingCopy> = [
      PERSONAL,
      {
        copy: "a team sandbox's chat the cloud serves",
        render: (handle) =>
          renderServedAtRest({ ...handle, servingHostId: POOL_HOST_ID }),
      },
    ];

    /** Opens the live chat on `own`, closes it, and gives back its session. */
    async function closedChat(
      own: ChatRunSettings,
    ): Promise<ChatSessionStoreHandle> {
      const live = await openHydratedChat({ ...BLANK_CHAT, settings: own });
      const handle = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (handle === null) throw new Error("expected the live session");
      live.unmount();
      return handle;
    }

    async function showCopy(
      copy: SleepingCopy,
      handle: ChatSessionStoreHandle,
    ) {
      const rendered = copy.render(handle);
      await waitFor(() => expect(getFocusedComposerControls()).not.toBeNull());
      await advanceLegendListTime(0);
      return rendered;
    }

    async function sleepingChat(copy: SleepingCopy, own: ChatRunSettings) {
      return showCopy(copy, await closedChat(own));
    }

    /** The host's snapshot of the chat once it is awake, or again. */
    function hostShows(input: {
      readonly settings: ChatRunSettings;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly messages: ReadonlyArray<Message>;
      readonly activeTurn: ChatActiveTurn | null;
      readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
    }): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          ...input,
        });
      });
    }

    const IDLE = {
      queueItems: [],
      messages: [hostUserMessage()],
      activeTurn: null,
      pendingInterviews: [],
    };

    /** The live tile after the wake, before the host has said anything. */
    async function wakingTile() {
      chatHarness.teardown();
      chatHarness.installDeferred();
      const rendered = renderChatTile();
      await advanceLegendListTime(0);
      return rendered;
    }

    async function wake(settings: ChatRunSettings) {
      const rendered = await wakingTile();
      hostShows({ ...IDLE, settings });
      await settleLegendList();
      return rendered;
    }

    function heldMessages() {
      return Object.values(usePendingSandboxSendStore.getState().sends);
    }

    function sentFrames(kind: ChatSubscribeClientFrame["kind"]) {
      return chatHarness.sent.filter((frame) => frame.kind === kind);
    }

    describe.each(COPIES)("over $copy", (copy) => {
      it("sends the host nothing at the pick, and puts a picked model, effort and Auto in the live box and on the host after the wake", async () => {
        const asleep = await sleepingChat(copy, OWN);
        pickModelAndAuto();
        await advanceLegendListTime(0);
        expect(workspaceRpcTestState.settingsWrites).toEqual([]);
        expect(chatHarness.sent).toEqual([]);
        asleep.unmount();

        await wake(OWN);

        expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
        expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
        expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toEqual({
          ...ON_AUTO,
          harnessId: "claude",
          model: "claude-live",
          reasoningEffort: "high",
        });
      });

      it("keeps a permission mode the host changed meanwhile when only the model was picked", async () => {
        const asleep = await sleepingChat(copy, OWN);
        act(() => composer().controls.selectModel("claude", "claude-live"));
        act(() => composer().controls.setReasoning("high"));
        asleep.unmount();

        await wake(ON_AUTO);

        expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
        expect(workspaceRpcTestState.writtenRunSettings.at(-1)).toEqual({
          ...ON_AUTO,
          harnessId: "claude",
          model: "claude-live",
          reasoningEffort: "high",
        });
      });

      it("shows the pick in a reopened tile and in a second one, and a message sent there carries it", async () => {
        const handle = await closedChat(OWN);
        const first = await showCopy(copy, handle);
        pickModelAndAuto();
        first.unmount();

        await showCopy(copy, handle);
        await showCopy(copy, handle);

        const models = screen.getAllByRole("button", { name: PICKED_MODEL });
        expect(models).toHaveLength(2);
        expect(
          screen.getAllByRole("button", { name: AUTO_LABEL }),
        ).toHaveLength(2);
        fireEvent.click(screen.getAllByRole("button", { name: "Send" })[0]);
        expect(heldMessages().map((held) => held.settings)).toEqual([
          {
            ...ON_AUTO,
            harnessId: "claude",
            model: "claude-live",
            reasoningEffort: "high",
          },
        ]);
      });
    });

    it("gives the host a model picked over a chat stored on a mode that was removed", async () => {
      const stored: ChatRunSettings = { ...OWN, permissionMode: "supervised" };
      const asleep = await sleepingChat(PERSONAL, stored);
      act(() => composer().controls.selectModel("claude", "claude-live"));
      asleep.unmount();

      await wake(stored);

      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    it("keeps nothing, and writes nothing more, when a down session comes back already on the model picked", async () => {
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({ hostId: HOST_ID }),
      ];
      await openHydratedChat({ ...BLANK_CHAT, settings: OWN });
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      const [written] = workspaceRpcTestState.writtenRunSettings;
      workspaceRpcTestState.writtenRunSettings.length = 0;

      hostShows({ ...IDLE, settings: written });
      await settleLegendList();

      expect(useKeptPicksStore.getState().byChat).toEqual({});
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([]);
    });

    it.each([
      {
        other: "another account",
        chat: { userId: "owner-2", epicId: EPIC_ID, hostId: HOST_ID },
      },
      {
        other: "a chat with the same id in another task",
        chat: { userId: "owner-1", epicId: "epic-other", hostId: HOST_ID },
      },
      {
        other: "the chat on another host",
        chat: { userId: "owner-1", epicId: EPIC_ID, hostId: "host-other" },
      },
    ])("shows nothing picked for $other", async ({ chat }) => {
      useKeptPicksStore
        .getState()
        .keep(
          { ...chat, chatId: CHAT_ARTIFACT.id },
          { agent: null, permissionMode: "auto" },
          OWN,
          null,
        );

      await sleepingChat(PERSONAL, OWN);

      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(queryButtonByAriaLabel(AUTO_LABEL)).toBeNull();
    });

    function failedTurnMessage(): Message {
      const base = streamingInterviewAssistantMessage();
      if (base.role !== "assistant")
        throw new Error("expected an assistant row");
      return {
        ...base,
        messageId: "failed-turn-msg",
        turnId: "turn-failed",
        blocks: [
          {
            type: "error",
            blockId: "failed-turn-block",
            status: "completed",
            timestamp: 2,
            message: "The provider stopped answering",
            recoverable: true,
            code: null,
            failure: null,
          },
        ],
      };
    }

    async function pickAutoWhileAsleep(): Promise<void> {
      const asleep = await sleepingChat(PERSONAL, OWN);
      act(() => composer().controls.setPermission("auto"));
      asleep.unmount();
    }

    it("shows the live chat, with its failed turn, question and approval, only once the host has Auto", async () => {
      await pickAutoWhileAsleep();
      let take: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          take = () => resolve({ updated: true });
        });
      await wakingTile();
      hostShows({
        ...IDLE,
        settings: OWN,
        messages: [
          hostUserMessage(),
          failedTurnMessage(),
          streamingInterviewAssistantMessage(),
        ],
        pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
      });
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: {
            kind: "tool",
            approvalId: "approval-1",
            toolName: "edit",
            description: "Apply change",
            input: null,
            planId: null,
            actions: [],
            requestedAt: 2,
            reason: null,
            reviewing: null,
          },
        });
      });
      await advanceLegendListTime(1_000);

      expect(
        screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeTruthy();
      expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
      expect(screen.queryByText("Which path should we take?")).toBeNull();

      act(() => take());
      await settleLegendList();

      expect(screen.getByText("The bot couldn't reply.")).toBeTruthy();
      expect(screen.getByText("Which path should we take?")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
      expect(screen.queryByText(LATE_LINE)).toBeNull();
    });

    it.each([
      {
        answer: "refuses Auto",
        write: () => Promise.reject(new Error("refused")),
      },
      {
        answer: "never answers",
        // Answered only when the case ends: writes to one chat go out in turn,
        // so one left open would hold back every later case's.
        write: () =>
          new Promise<{ updated: boolean }>((resolve) => {
            onTestFinished(() => resolve({ updated: true }));
          }),
      },
      {
        answer: "takes no update",
        write: () => Promise.resolve({ updated: false }),
      },
    ])(
      "shows the chat on Full access after ten seconds when the host $answer",
      async ({ write }) => {
        await pickAutoWhileAsleep();
        workspaceRpcTestState.answerSettingsWrite = write;
        await wakingTile();
        hostShows({ ...IDLE, settings: OWN });
        await advanceLegendListTime(9_000);
        expect(
          screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
        ).toBeTruthy();

        await advanceLegendListTime(1_000);
        await settleLegendList();

        expect(screen.getByText(LATE_LINE)).toBeTruthy();
        expect(getButtonByAriaLabel("Full access")).toBeTruthy();
        expect((await sendDraft()).permissionMode).toBe("full_access");
      },
    );

    /** Full access picked while asleep, over a chat on Auto with work open. */
    async function wakeBusyWithFullAccessKept(
      messages: ReadonlyArray<Message>,
    ): Promise<void> {
      // The view that lists the waiting messages with their own buttons.
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.setPermission("full_access"));
      asleep.unmount();
      await wakingTile();
      hostShows({
        settings: ON_AUTO,
        queueItems: [waitingMessage()],
        messages,
        // On the chat's own model, so a waiting message can be steered into it.
        activeTurn: {
          ...runningActiveTurn(),
          model: ON_AUTO.model,
          reasoningEffort: ON_AUTO.reasoningEffort,
          sameTurnSteeringSupported: true,
        },
        pendingInterviews: [],
      });
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: {
            kind: "tool",
            approvalId: "approval-1",
            toolName: "edit",
            description: "Apply change",
            input: null,
            planId: null,
            actions: [],
            requestedAt: 2,
            reason: null,
            reviewing: null,
          },
        });
      });
      await settleLegendList();
    }

    function waitingMessage(): ChatQueuedPromptItem {
      return {
        kind: "prompt",
        queueItemId: "queue-waiting",
        messageId: "message-waiting",
        message: {
          kind: "user",
          content: QUEUED_CONTENT,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: "owner-1" },
        settings: ON_AUTO,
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
    }

    it("sends nothing for a kept Full access until the person sends a message, which carries it", async () => {
      await wakeBusyWithFullAccessKept([hostUserMessage()]);

      expect(chatHarness.sent).toEqual([]);
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);

      answerApprovalElsewhere();
      fireEvent.click(
        screen.getByRole("button", { name: "Steer queued message now" }),
      );
      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "queueSteerNow"
            ? [frame.newSettings?.permissionMode]
            : [],
        ),
      ).toEqual(["auto"]);

      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      expect(
        workspaceRpcTestState.writtenRunSettings.map((written) => [
          written.model,
          written.permissionMode,
        ]),
      ).toEqual([["claude-live", "auto"]]);
      expect(sentFrames("activePermissionModeUpdate")).toEqual([]);
      expect(sentFrames("approvalDecision")).toEqual([]);

      // The turn still runs, so the next message goes by Enter and waits.
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "send" ? [frame.settings.permissionMode] : [],
        ),
      ).toEqual(["full_access"]);
    });

    /** An open approval holds back a next step and a steer alike. */
    function answerApprovalElsewhere(): void {
      act(() => {
        chatHarness.callbacks().onApprovalResolved({
          kind: "approvalResolved",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approvalId: "approval-1",
          decision: { approved: true },
          resolvedAt: 3,
        });
      });
    }

    it("carries a kept Full access on a next step", async () => {
      await wakeBusyWithFullAccessKept([
        hostUserMessage(),
        nextStepsAssistantMessage(),
      ]);

      answerApprovalElsewhere();
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );

      expect(
        chatHarness.sent.flatMap((frame) =>
          frame.kind === "send" ? [frame.settings.permissionMode] : [],
        ),
      ).toEqual(["full_access"]);
    });

    it("shows a picked Cursor with Full access over a chat on Auto, writes nothing after the wake, and sends both with the next message", async () => {
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.selectModel("cursor", "composer-live"));
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("cursor");
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      asleep.unmount();

      await wake(ON_AUTO);

      expect(composer().catalogSelection.harnessId).toBe("cursor");
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);
      expect(chatHarness.sent).toEqual([]);
      expect(await sendDraft()).toMatchObject({
        harnessId: "cursor",
        model: "composer-live",
        permissionMode: "full_access",
      });
    });

    function unlisted(
      id: GuiHarnessCatalogEntry["id"],
    ): GuiHarnessCatalogEntry {
      return {
        ...harnessCatalogRow({ id, supportedPermissionModes: EVERY_MODE }),
        modelsLoading: true,
      };
    }

    /** The computer lists `id`'s models, and the host speaks again. */
    async function listModels(
      id: GuiHarnessCatalogEntry["id"],
      slug: string,
    ): Promise<void> {
      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) => (row.id === id ? catalogRow(id, EVERY_MODE, slug) : row),
      );
      hostShows({ ...IDLE, settings: OWN });
      await advanceLegendListTime(0);
    }

    function writtenAgents() {
      return workspaceRpcTestState.writtenRunSettings.map((written) => [
        written.harnessId,
        written.model,
      ]);
    }

    async function wakeWithUnlistedProviderKept(): Promise<void> {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
        unlisted("amp"),
      ];
      const asleep = await sleepingChat(PERSONAL, OWN);
      act(() => composer().controls.switchHarness("opencode"));
      asleep.unmount();
      await wake(OWN);
    }

    it("holds a provider with no listed models in the live box without sending, and gives it to the host once listed", async () => {
      await wakeWithUnlistedProviderKept();

      expect(composer().catalogSelection.harnessId).toBe("opencode");
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(writtenAgents()).toEqual([]);

      await listModels("opencode", "open-live");

      expect(writtenAgents().at(-1)).toEqual(["opencode", "open-live"]);
    });

    it("stays on a second provider with no listed models picked in the live box, and gives that one to the host", async () => {
      await wakeWithUnlistedProviderKept();

      act(() => composer().controls.switchHarness("amp"));
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("amp");
      // The chat's mode changes on the host before amp's models are listed.
      hostShows({ ...IDLE, settings: ON_AUTO });
      await advanceLegendListTime(0);
      expect(composer().catalogSelection.harnessId).toBe("amp");

      await listModels("amp", "amp-live");

      expect(composer().catalogSelection.harnessId).toBe("amp");
      expect(writtenAgents().at(-1)).toEqual(["amp", "amp-live"]);
    });

    /** The store of the live chat's session, as the app's driver has it. */
    function liveSession(): ChatSessionStoreHandle["store"] {
      const session = __getChatSessionRegistryForTests().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        HOST_ID,
      );
      if (!session) throw new Error("the chat has no session");
      return session.store;
    }

    it("shows a model picked after the press all the time, and writes it only once the chat shows the held message", async () => {
      const asleep = await sleepingChat(PERSONAL, OWN);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const [held] = heldMessages();
      act(() => composer().controls.selectModel("claude", "claude-live"));
      act(() => composer().controls.setReasoning("high"));
      asleep.unmount();
      // The held message waits on: waking the tile must not drop it.
      expect(heldMessages()).toEqual([held]);

      await wake(OWN);
      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents()).toEqual([]);

      // What the app's driver records when the host takes the message.
      const messageId = "message-held";
      act(() => {
        useKeptPicksStore.getState().messageSent(
          {
            userId: "owner-1",
            epicId: EPIC_ID,
            chatId: CHAT_ARTIFACT.id,
            hostId: HOST_ID,
          },
          {
            messageId,
            settings: OWN,
            answeredOver: liveSession().getState().chat,
          },
        );
        usePendingSandboxSendStore.setState({ sends: {} });
      });
      await advanceLegendListTime(0);
      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents()).toEqual([]);

      hostShows({
        ...IDLE,
        settings: OWN,
        queueItems: [
          {
            ...waitingMessage(),
            messageId,
            settings: OWN,
          },
        ],
      });
      await settleLegendList();

      expect(getButtonByAriaLabel(PICKED_MODEL)).toBeTruthy();
      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    it("writes a pick made while a sandbox's session is down, and keeps it for after the wake", async () => {
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({ hostId: HOST_ID }),
      ];
      const live = await openHydratedChat({ ...BLANK_CHAT, settings: OWN });
      act(() => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      act(() => composer().controls.selectModel("claude", "claude-live"));
      await advanceLegendListTime(0);
      expect(writtenAgents()).toEqual([["claude", "claude-live"]]);
      live.unmount();
      workspaceRpcTestState.writtenRunSettings.length = 0;

      // The sandbox slept before the write reached the chat.
      await wake(OWN);

      expect(composer().catalogSelection.harnessId).toBe("claude");
      expect(writtenAgents().at(-1)).toEqual(["claude", "claude-live"]);
    });

    const THIS_CHAT = {
      userId: "owner-1",
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: HOST_ID,
    };
    const AUTO_PICK = { agent: null, permissionMode: "auto" } as const;

    /** The tile's text a second after the host refuses the chat's stream. */
    function hostCloses(code: string): void {
      act(() => {
        chatHarness.callbacks().onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code,
              reason: "The chat could not be opened.",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      });
    }

    async function textOfRefusedChat(code: string): Promise<string | null> {
      const rendered = await wakingTile();
      hostCloses(code);
      await advanceLegendListTime(1_000);
      const text = rendered.container.textContent;
      rendered.unmount();
      return text;
    }

    it.each([
      "CHAT_STORE_UNUSABLE",
      "CHAT_NOT_VISIBLE",
      HOST_OLDER_THAN_DATA_FATAL_CODE,
    ])(
      "shows a chat refused with %s before it loaded as it does without a pick",
      async (code) => {
        const without = await textOfRefusedChat(code);
        resetHostOlderThanDataRefusalsForTests();
        useKeptPicksStore.getState().keep(THIS_CHAT, AUTO_PICK, OWN, null);

        expect(await textOfRefusedChat(code)).toBe(without);
      },
    );

    it("shows the chat at once when the host closes one that a kept Auto holds closed", async () => {
      useKeptPicksStore.getState().keep(THIS_CHAT, AUTO_PICK, OWN, null);
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          onTestFinished(() => resolve({ updated: true }));
        });
      await wakingTile();
      hostShows({ ...IDLE, settings: OWN });
      await advanceLegendListTime(1_000);
      const preContent = `chat-tile-pre-content-${CHAT_ARTIFACT.id}`;
      expect(screen.getByTestId(preContent)).toBeTruthy();

      hostCloses(HOST_OLDER_THAN_DATA_FATAL_CODE);
      await settleLegendList();

      expect(screen.queryByTestId(preContent)).toBeNull();
      expect(screen.getByText("Host chat content")).toBeTruthy();
    });

    it("opens a chat whose agent knows no Auto at once, on Full access, and says Auto is not on", async () => {
      harnessCatalogTestState.harnesses = [
        {
          ...catalogRow("claude", EVERY_MODE, "claude-live"),
          models: [
            modelCatalogRow("claude", "claude-live"),
            modelCatalogRow("claude", "claude-other"),
          ],
        },
        catalogRow("cursor", ["full_access"], "composer-live"),
      ];
      const asleep = await sleepingChat(PERSONAL, {
        ...OWN,
        harnessId: "claude",
        model: "claude-live",
      });
      act(() => composer().controls.selectModel("claude", "claude-other"));
      act(() => composer().controls.setPermission("auto"));
      asleep.unmount();

      await wake({ ...OWN, harnessId: "cursor", model: "composer-live" });

      expect(
        screen.queryByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeNull();
      expect(getButtonByAriaLabel("Full access")).toBeTruthy();
      expect(screen.getByText(LATE_LINE)).toBeTruthy();
      expect(workspaceRpcTestState.settingsWrites).toEqual([]);
    });

    it("shows the cloud's copy at once with Auto kept, and the live chat of the same tile only once the host has Auto", async () => {
      let take: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((resolve) => {
          take = () => resolve({ updated: true });
        });
      // jsdom draws no transcript row without a height.
      setLegendListScrollContainerScrollHeightOverride(700);
      const tabId = "team-chat-kept-auto";
      // The viewer is in this chat's team, so the cloud's copy takes their
      // messages and shows its box.
      cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
      cloudChatListTestState.creatorUserId = "owner-1";
      cloudChatListTestState.ownerUserId = "env_team";
      teamListTestState.teamIds = ["env_team"];
      taskSandboxTestState.sandboxes = [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          state: "stopped",
          environmentId: "team-env",
        }),
      ];
      poolComposerActionsTestState.auth.getTeamEnvironment.mockResolvedValue({
        kind: "ok",
        environmentId: "team-env",
      });
      poolComposerActionsTestState.account.user = userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 100,
        }),
        [teamSubscription(100)],
      );
      sandboxCatalogueTestState.catalogue = { providers: [] };
      const { node } = placeFreshPoolTile(tabId, "env_team");
      useKeptPicksStore
        .getState()
        .keep({ ...THIS_CHAT, chatId: node.id }, AUTO_PICK, OWN, null);
      function snapshot(messageText: string, canAct: boolean) {
        const frame = poolWindowedSnapshot({
          ownerUserId: "env_team",
          messageText,
          canAct,
        });
        return {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, settings: OWN },
          },
        };
      }
      const { opened } = mountedPoolWire(node, true, tabId, null);
      await advanceLegendListTime(0);

      act(() =>
        opened[0].session.emit(snapshot("The cloud's copy", false), null),
      );
      await settleLegendList();

      expect(screen.getByText("The cloud's copy")).toBeTruthy();
      expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      act(() => setTeamHost("running"));
      await advanceLegendListTime(0);
      act(() => opened[1].session.emit(snapshot("The live chat", true), null));
      await settleLegendList();

      expect(screen.queryByText("The live chat")).toBeNull();

      act(() => take());
      await settleLegendList();

      expect(screen.getByText("The live chat")).toBeTruthy();
      expect(getButtonByAriaLabel(AUTO_LABEL)).toBeTruthy();
    });

    async function keepUnlistedProvider(own: ChatRunSettings): Promise<void> {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const asleep = await sleepingChat(PERSONAL, own);
      act(() => composer().controls.switchHarness("opencode"));
      asleep.unmount();
    }

    it.each([
      [
        "a next-step suggestion",
        nextStepsAssistantMessage,
        () => getButtonContainingText("/implementation-validation all"),
      ],
      [
        "Implement",
        planAssistantMessage,
        () =>
          screen.getByRole<HTMLButtonElement>("button", { name: "Implement" }),
      ],
      [
        "an edited message",
        nextStepsAssistantMessage,
        async () => {
          await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");
          return getButtonByAriaLabel("Send edit");
        },
      ],
    ] as const)(
      "does not send %s while a kept provider has no listed models, and says why",
      async (_name, answer, button) => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        await keepUnlistedProvider(OWN);
        await wakingTile();
        hostShows({
          ...IDLE,
          settings: OWN,
          messages: [hostUserMessage(), answer()],
        });
        await settleLegendList();

        expectPressSays(
          await button(),
          "The agent's model is loading — try again in a moment.",
        );
      },
    );

    it("keeps React off while a kept provider has no listed models, saying why, and sends the reaction once they are listed", async () => {
      // React is offered on a bot's bubble, on a chat line that takes it.
      setCourierDetailedView(CHAT_ARTIFACT.id, false);
      setLegendListScrollContainerScrollHeightOverride(700);
      recordNegotiatedStreamMethodVersions(
        HOST_ID,
        new Map([
          [
            "chat.subscribe",
            { major: 1, minor: CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR },
          ],
        ]),
      );
      onTestFinished(() => resetNegotiatedStreamVersions());
      await keepUnlistedProvider(OWN);
      await wakingTile();
      const conversation = {
        ...IDLE,
        settings: OWN,
        messages: [opening(), botSend()],
      };
      hostShows(conversation);
      await settleLegendList();
      const react = (): HTMLButtonElement =>
        screen.getByRole<HTMLButtonElement>("button", { name: "React" });

      expectPressSays(
        react(),
        "The agent's model is loading — try again in a moment.",
      );

      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) =>
          row.id === "opencode"
            ? catalogRow("opencode", EVERY_MODE, "open-live")
            : row,
      );
      hostShows(conversation);
      await advanceLegendListTime(0);

      expect(react().getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(react());
      fireEvent.click(await screen.findByRole("button", { name: "Heart" }));
      expect(sentFrames("send")).toHaveLength(1);
    });

    it("refuses a next step confirmed after a provider with no listed models was picked, and says why", async () => {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const asleep = await sleepingChat(PERSONAL, ON_AUTO);
      act(() => composer().controls.setPermission("full_access"));
      asleep.unmount();
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      await wakingTile();
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: ON_AUTO,
          messages: [hostUserMessage(), nextStepsAssistantMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      await settleLegendList();
      fireEvent.click(
        getButtonContainingText("/implementation-validation all"),
      );
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      act(() => composer().controls.switchHarness("opencode"));
      await advanceLegendListTime(0);
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(sentFrames("send")).toEqual([]);
      expect(toastTexts().slice(toastsBefore)).toContain(
        "The agent's model is loading — try again in a moment.",
      );
    });

    it("ends a provider picked over the copy when the chat got another model before that provider's models were listed", async () => {
      harnessCatalogTestState.harnesses = [
        ...harnessCatalogTestState.harnesses,
        unlisted("opencode"),
      ];
      const handle = await closedChat(OWN);
      const copy = await showCopy(PERSONAL, handle);
      act(() => composer().controls.switchHarness("opencode"));
      const moved: ChatRunSettings = { ...OWN, model: "other-model" };
      hostShows({ ...IDLE, settings: moved });
      await advanceLegendListTime(0);
      harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
        (row) =>
          row.id === "opencode"
            ? catalogRow("opencode", EVERY_MODE, "open-live")
            : row,
      );
      hostShows({ ...IDLE, settings: moved });
      await advanceLegendListTime(0);
      expect(
        Object.values(useKeptPicksStore.getState().byChat).map(
          (kept) => kept.agent?.model,
        ),
      ).toEqual(["open-live"]);
      copy.unmount();

      await wake(moved);

      expect(useKeptPicksStore.getState().byChat).toEqual({});
      expect(writtenAgents()).toEqual([]);
    });
  });

  describe("the message box while the chat's sandbox wakes", () => {
    const SANDBOX_NAME = "resting-box";
    const AWAKE_SOON = `You can send once ${SANDBOX_NAME} is awake.`;

    function boxRow(overrides: Partial<SandboxSummary>): SandboxSummary {
      return sandboxSummaryFixture({
        hostId: HOST_ID,
        displayName: SANDBOX_NAME,
        environmentId: PERSONAL_SANDBOX_ENVIRONMENT,
        ...overrides,
      });
    }

    /**
     * A viewer whose sandbox starts are sent and stay unanswered. The sign-in
     * is the case's own, so it joins no start an earlier case left open.
     */
    function signInWithStartsHeldOpen() {
      const { chosenSignIn, signInCurrent, runSandboxVerb } =
        poolComposerActionsTestState.auth;
      const signIn = {
        identityGeneration: 0,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "owner-1",
      };
      chosenSignIn.mockReturnValue(signIn);
      signInCurrent.mockImplementation((asked) => asked === signIn);
      runSandboxVerb.mockImplementation(() => new Promise(() => undefined));
      onTestFinished(() => {
        chosenSignIn.mockReset();
        signInCurrent.mockReset();
        runSandboxVerb.mockReset();
      });
      return { runSandboxVerb };
    }

    /** The viewer's own sandbox under the live chat, as the list first says it. */
    async function mountOverSandbox(first: SandboxSummary) {
      poolChatRoutingTestState.directoryEnabled = true;
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      poolComposerActionsTestState.auth.supportsCapacityWait.mockReturnValue(
        true,
      );
      // jsdom has no Web Locks, and only the window holding a confirmed
      // message's lock may give it back.
      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: (
            _name: string,
            _options: LockOptions,
            granted: () => Promise<void>,
          ) => Promise.resolve().then(granted),
        },
      });
      onTestFinished(() => {
        if (originalLocks === undefined)
          Reflect.deleteProperty(navigator, "locks");
        else Object.defineProperty(navigator, "locks", originalLocks);
        listSandboxes.mockReset();
        poolComposerActionsTestState.auth.supportsCapacityWait.mockReset();
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      });
      taskSandboxTestState.personalEnvironmentId = PERSONAL_SANDBOX_ENVIRONMENT;
      taskSandboxTestState.sandboxes = [first];
      sandboxCatalogueTestState.catalogue = { providers: [] };
      const queryClient = createAppQueryClient();
      onTestFinished(() => queryClient.clear());
      const view = render(chatTileTestTree(queryClient, true, CHAT_ARTIFACT));
      await waitForChatTileLoaded();
      return { ...view, queryClient };
    }

    async function listAnswers(
      queryClient: QueryClient,
      row: SandboxSummary,
    ): Promise<void> {
      taskSandboxTestState.sandboxes = [row];
      await act(() =>
        queryClient.refetchQueries({ queryKey: sandboxQueryKeys.listAll() }),
      );
      await advanceLegendListTime(0);
    }

    function pasteIntoBox(text: string): void {
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? text : ""),
        },
      });
    }

    /** A box that takes a file: its sandbox's owner is known, `null` for the viewer. */
    function attachesFilesOver(
      team: { readonly id: string; readonly name: string } | null,
    ): void {
      installHostDirectory([sandboxHostEntry(HOST_ID, team)]);
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        resetHostConnectionRegistryForTest();
        vi.unstubAllGlobals();
      });
    }

    function attachToBox(files: File[]): void {
      fireEvent.drop(screen.getByTestId("composer-editor"), {
        dataTransfer: fileTransfer(files),
      });
    }

    function pasteImage(): void {
      const html = buildComposerClipboardHtml(
        {
          type: "doc",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "pasted-image",
                fileName: "shot.png",
                b64content: btoa("image-bytes"),
                mimeType: "image/png",
                size: 11,
              },
            },
          ],
        },
        "",
      );
      fireEvent.paste(screen.getByTestId("composer-editor"), {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/html"],
          getData: (type: string) => (type === "text/html" ? html : ""),
        },
      });
    }

    function boxContent(): string {
      return JSON.stringify(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      );
    }

    function sendButton(): HTMLElement {
      return screen.getByRole("button", { name: "Send" });
    }

    function boxSelection() {
      return useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.selection;
    }

    const ANY_MOMENT = `${SANDBOX_NAME} is suspending. You can send again in a moment.`;

    /** The live chat on screen as `messages` and `queueItems`, on its way to sleep. */
    async function suspendUnder(input: {
      readonly messages: ReadonlyArray<Message>;
      readonly queueItems: ReadonlyArray<ChatQueuedItem>;
      readonly settings: ChatRunSettings;
    }) {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const mounted = await mountOverSandbox(boxRow({ state: "awake" }));
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: input.queueItems,
          settings: input.settings,
          messages: input.messages,
          activeTurn: null,
        });
      });
      await settleLegendList();
      await listAnswers(mounted.queryClient, boxRow({ state: "suspending" }));
      return mounted;
    }

    /** Claude with two models and Auto, as the box offers it. */
    function offerAutoOnClaude(): void {
      // The line Auto is offered from.
      recordNegotiatedHostManifest(HOST_ID, {
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      harnessCatalogTestState.toolbarModelsReady = true;
      harnessCatalogTestState.harnesses = [
        {
          ...harnessCatalogRow({
            id: "claude",
            supportedPermissionModes: ["supervised", "full_access", "auto"],
          }),
          models: [
            modelCatalogRow("claude", "claude-live"),
            modelCatalogRow("claude", "claude-other"),
          ],
        },
      ];
      onTestFinished(() => {
        useKeptPicksStore.setState({ byChat: {} });
        workspaceRpcTestState.answerSettingsWrite = null;
      });
    }

    function controls() {
      const focused = getFocusedComposerControls();
      if (focused === null) throw new Error("expected composer controls");
      return focused.controls;
    }

    it("shows Auto and writes it again when a pick made as the sandbox suspended did not arrive", async () => {
      offerAutoOnClaude();
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      let lose: () => void = () => undefined;
      workspaceRpcTestState.answerSettingsWrite = () =>
        new Promise((_resolve, reject) => {
          lose = () => reject(new Error("the connection closed"));
        });
      workspaceRpcTestState.writtenRunSettings.length = 0;

      act(() => controls().setPermission("auto"));
      await advanceLegendListTime(0);
      const onAuto = { ...SESSION_SETTINGS, permissionMode: "auto" };
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([onAuto]);
      expect(
        Object.values(useKeptPicksStore.getState().byChat).map(
          (kept) => kept.permissionMode,
        ),
      ).toEqual(["auto"]);

      // The host never answers: the write fails with the connection.
      workspaceRpcTestState.answerSettingsWrite = null;
      await act(async () => {
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
        lose();
        await Promise.resolve();
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      await listAnswers(queryClient, boxRow({ state: "awake" }));
      act(() => {
        chatHarness.callbacks().onConnectionStatus("open", null, null, null);
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();

      expect(getButtonByAriaLabel("Auto — Experimental")).toBeTruthy();
      expect(workspaceRpcTestState.writtenRunSettings).toEqual([
        onAuto,
        onAuto,
      ]);
    });

    it("takes a write the host answered as made: no line while the sandbox suspends, after a refused suspend, or in a reopened tile", async () => {
      offerAutoOnClaude();
      const mounted = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      act(() => controls().setPermission("auto"));
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      // The suspend was refused: the same session, and no newer record.
      await listAnswers(mounted.queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(11_000);
      expect(screen.queryByText(LATE_LINE)).toBeNull();

      mounted.unmount();
      render(chatTileTestTree(mounted.queryClient, true, CHAT_ARTIFACT));
      await advanceLegendListTime(0);

      expect(
        screen.queryByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`),
      ).toBeNull();
      expect(screen.queryByText(LATE_LINE)).toBeNull();
    });

    it.each([
      {
        answer: "takes no update",
        write: () => Promise.resolve({ updated: false }),
      },
      {
        answer: "refuses",
        write: () => Promise.reject(new Error("refused")),
      },
    ])(
      "keeps Auto and says it is not on after ten seconds when the host $answer the write made as the sandbox suspended",
      async ({ write }) => {
        offerAutoOnClaude();
        await suspendUnder({
          messages: [hostUserMessage()],
          queueItems: [],
          settings: SESSION_SETTINGS,
        });
        workspaceRpcTestState.answerSettingsWrite = write;
        act(() => controls().setPermission("auto"));
        await advanceLegendListTime(10_000);

        expect(screen.getByText(LATE_LINE)).toBeTruthy();
        expect(
          Object.values(useKeptPicksStore.getState().byChat).map(
            (kept) => kept.permissionMode,
          ),
        ).toEqual(["auto"]);
      },
    );

    it("never writes Auto with the old model after a model picked while awake", async () => {
      offerAutoOnClaude();
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "awake" }),
      );
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
      });
      await settleLegendList();
      workspaceRpcTestState.writtenRunSettings.length = 0;
      act(() => controls().selectModel("claude", "claude-other"));
      await advanceLegendListTime(0);
      expect(
        workspaceRpcTestState.writtenRunSettings.map((sent) => sent.model),
      ).toEqual(["claude-other"]);

      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      workspaceRpcTestState.writtenRunSettings.length = 0;
      act(() => controls().setPermission("auto"));
      await settleLegendList();

      expect(
        workspaceRpcTestState.writtenRunSettings.map((sent) => [
          sent.model,
          sent.permissionMode,
        ]),
      ).toEqual([["claude-other", "auto"]]);
    });

    describe("one message box through a sandbox's sleep and wake", () => {
      const TEAM_ENVIRONMENT = "team-env";

      function teamRow(state: SandboxSummary["state"]): SandboxSummary {
        return boxRow({ state, environmentId: TEAM_ENVIRONMENT });
      }

      const CONNECTING = `Connecting to ${SANDBOX_NAME}…`;
      const ONCE_CONNECTED = `You can send once Traycer is connected to ${SANDBOX_NAME}.`;

      /** The list's answers: `answer` replaces the rows, `hold` keeps one read open. */
      function sandboxList(first: SandboxSummary) {
        taskSandboxTestState.sandboxes = [first];
        const { listSandboxes } = poolComposerActionsTestState.auth;
        const rows = () =>
          Promise.resolve({
            kind: "ok" as const,
            response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
          });
        listSandboxes.mockImplementation(rows);
        return {
          hold: () => {
            const held = Promise.withResolvers<void>();
            listSandboxes.mockImplementation(() => held.promise.then(rows));
            return {
              answer: (next: SandboxSummary) => {
                taskSandboxTestState.sandboxes = [next];
                held.resolve();
              },
              fail: () => held.reject(new Error("the list read failed")),
            };
          },
        };
      }

      /**
       * The creator's chat on a team sandbox, served by Traycer cloud while the
       * sandbox is away and by the sandbox while it runs.
       */
      async function mountTeamSandboxChat(first: SandboxSummary) {
        return mountTeamSandboxTile(
          first,
          { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
          null,
          "owner-1",
        );
      }

      /** `tabId` draws the tile from that canvas tab, and `node` from the tree. */
      async function mountTeamSandboxTile(
        first: SandboxSummary,
        node: typeof CHAT_ARTIFACT & { readonly ownerUserId?: string },
        tabId: string | null,
        creator: "owner-1" | "somebody-else",
      ) {
        installResolvedToolbarCatalog();
        setLegendListScrollContainerScrollHeightOverride(700);
        const list = sandboxList(first);
        const { listSandboxes, getTeamEnvironment } =
          poolComposerActionsTestState.auth;
        getTeamEnvironment.mockResolvedValue({
          kind: "ok",
          environmentId: TEAM_ENVIRONMENT,
        });
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
        onTestFinished(() => {
          listSandboxes.mockReset();
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
          useWokenSandboxStore.setState({ byHostId: {} });
          remoteSessionTestState.hostIds.clear();
        });
        sandboxCatalogueTestState.catalogue = { providers: [] };
        poolComposerActionsTestState.account.user = userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 100,
          }),
          [teamSubscription(100)],
        );
        cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
        cloudChatListTestState.creatorUserId = creator;
        cloudChatListTestState.ownerUserId = "env_team";
        teamListTestState.teamIds = ["env_team"];
        const mounted = mountedPoolWire(node, true, tabId, null);
        const sessionOf = (hostId: string): FakeStreamSession => {
          const open = mounted.opened.findLast((o) => o.hostId === hostId);
          if (open === undefined) throw new Error(`no session with ${hostId}`);
          return open.session;
        };
        const emit = async (
          hostId: string,
          frame: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
        ): Promise<void> => {
          act(() => sessionOf(hostId).emit(frame, null));
          await settleLegendList();
        };
        const host = async (state: TeamHostState): Promise<void> => {
          act(() => setTeamHost(state));
          await advanceLegendListTime(0);
        };
        const cloudFrame = () => {
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            messageText: "Cloud copy",
          });
          return {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              access: {
                role: "viewer" as const,
                ownerUserId: "env_team",
                canAct: false,
              },
            },
          };
        };
        const hostFrame = () => {
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            hostId: HOST_ID,
            messageText: "Host copy",
            canAct: true,
          });
          // A chat's own folder binding: the send gate reads it.
          return {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              worktreeBinding: testWorktreeBinding(),
            },
          };
        };
        const cloudCopy = () => emit(POOL_HOST_ID, cloudFrame());
        const hostCopy = () => emit(HOST_ID, hostFrame());
        await advanceLegendListTime(0);
        return {
          ...mounted,
          list,
          sessionOf,
          emit,
          host,
          cloudFrame,
          hostFrame,
          cloudCopy,
          hostCopy,
          rows: (row: SandboxSummary) => listAnswers(mounted.queryClient, row),
        };
      }

      interface TeamSandboxChat {
        readonly sessionOf: (hostId: string) => FakeStreamSession;
        readonly emit: (
          hostId: string,
          frame: Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0],
        ) => Promise<void>;
        readonly host: (state: TeamHostState) => Promise<void>;
        readonly rows: (row: SandboxSummary) => Promise<void>;
        readonly cloudFrame: () => Parameters<
          ChatStreamCallbacks["onWindowedSnapshot"]
        >[0];
        readonly hostFrame: () => Parameters<
          ChatStreamCallbacks["onWindowedSnapshot"]
        >[0];
        readonly cloudCopy: () => Promise<void>;
        readonly hostCopy: () => Promise<void>;
      }

      /** The chat of an awake sandbox, with the host's copy on screen. */
      async function mountAwakeChat() {
        const chat = await mountTeamSandboxChat(teamRow("awake"));
        await chat.host("running");
        await chat.hostCopy();
        return chat;
      }

      const box = (): HTMLElement => screen.getByTestId("composer-editor");
      const boxText = (): string => box().textContent;
      const sendIsOff = (): boolean =>
        sendButton().getAttribute("aria-disabled") === "true";

      async function refusalShown(): Promise<string> {
        fireEvent.keyDown(box(), { key: "Enter", code: "Enter" });
        return (await screen.findByRole("tooltip")).textContent;
      }

      it("keeps one box, with its text and undo, from the cloud's copy to the host's", async () => {
        prepareShortChat();
        signInWithStartsHeldOpen();
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        const editor = box();
        // Send stays on over the sleeping sandbox, and this wake is not its
        // own: a message held here would keep Send off after it.
        expect(sendIsOff()).toBe(false);
        const before = boxText();
        const typed = () => boxText().slice(before.length);
        pasteIntoBox("a");

        await chat.rows(teamRow("resuming"));
        pasteIntoBox("b");
        await chat.rows(teamRow("awake"));
        pasteIntoBox("c");
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        expect(sendIsOff()).toBe(true);
        expect(await refusalShown()).toContain(ONCE_CONNECTED);
        await chat.host("running");
        pasteIntoBox("d");
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        const caret = boxSelection();
        await chat.hostCopy();
        expect(boxSelection()).toEqual(caret);
        pasteIntoBox("e");

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(screen.queryByText("Cloud copy")).toBeNull();
        expect(box()).toBe(editor);
        expect(typed()).toBe("abcde");
        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(sendIsOff()).toBe(false);
        fireEvent.keyDown(editor, { key: "z", code: "KeyZ", ctrlKey: true });
        expect(typed()).not.toBe("abcde");
        expect("abcde".startsWith(typed())).toBe(true);
      });

      /** A tile with no owner key, over a chat the team sandbox's record names. */
      async function mountUntaggedTile(state: SandboxSummary["state"]) {
        harness.teardown();
        harness.install(
          {
            ...SEED,
            chats: [
              listedChatRecord({
                chatId: CHAT_ARTIFACT.id,
                title: CHAT_ARTIFACT.name,
                parentChatId: null,
                ownerUserId: "env_team",
                originHostId: HOST_ID,
                docResident: true,
              }),
            ],
          },
          "editor",
        );
        const tabId = "untagged-tab";
        const canvas = useEpicCanvasStore.getState();
        canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
        onTestFinished(() => {
          useEpicCanvasStore.getState().discardTabState(tabId);
        });
        canvas.openTileInTab(tabId, CHAT_ARTIFACT);
        const chat = await mountTeamSandboxTile(
          teamRow(state),
          CHAT_ARTIFACT,
          tabId,
          "owner-1",
        );
        const ownerKey = () =>
          Object.values(
            useEpicCanvasStore.getState().canvasByTabId[tabId]
              ?.tilesByInstanceId ?? {},
          ).map((ref) =>
            ref?.type === "chat" ? (ref.ownerUserId ?? null) : null,
          );
        return { ...chat, ownerKey };
      }

      it("gives a tile with no owner key the one its chat's record names, so its creator keeps a box while the sandbox sleeps", async () => {
        const chat = await mountUntaggedTile("awake");
        // The cloud's list says that the chat has a copy.
        cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
          headSha256: "a".repeat(64),
        });
        await chat.host("running");
        await chat.hostCopy();

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(chat.ownerKey()).toEqual(["env_team"]);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBeTruthy();
      });

      /** The cloud's list comes to say that the chat has a copy. */
      async function listPublishes(): Promise<void> {
        cloudChatListTestState.rowOverrides.set(CHAT_ARTIFACT.id, {
          headSha256: "a".repeat(64),
        });
        cloudChatListTestState.revision += 1;
        act(() => {
          for (const listener of cloudChatListTestState.listeners) listener();
        });
        await settleLegendList();
      }

      it.each([
        {
          rows: "another person's row ahead of its creator's",
          namesake: "env_other",
          listedOwner: "env_team",
          tag: "env_team",
        },
        {
          rows: "another person's row alone",
          namesake: null,
          listedOwner: "env_other",
          tag: null,
        },
      ])(
        "tags a tile with the owner its chat's record names, when the cloud's list has $rows",
        async ({ namesake, listedOwner, tag }) => {
          const chat = await mountUntaggedTile("suspended");
          await chat.host("away");
          cloudChatListTestState.namesakeOwnerUserId = namesake;
          cloudChatListTestState.ownerUserId = listedOwner;

          await listPublishes();

          expect(chat.ownerKey()).toEqual([tag]);
        },
      );

      it("tags a tile and shows the cloud's copy while its awake sandbox is not connected yet", async () => {
        cloudChatListTestState.honorsEnabled = true;
        const chat = await mountUntaggedTile("awake");
        await chat.host("connecting");

        await listPublishes();
        await chat.cloudCopy();

        expect(chat.ownerKey()).toEqual(["env_team"]);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
      });

      /** The awake chat with a waiting message open for editing, changed. */
      async function mountEditingAWaitingMessage() {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
        const chat = await mountAwakeChat();
        const listing = (items: ReadonlyArray<ChatQueuedItem>) => {
          const frame = chat.hostFrame();
          return chat.emit(HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              queue: { status: "idle", items: [...items] },
            },
          });
        };
        await listing([queuedBehindTheTurn]);
        fireEvent.click(
          screen.getByRole("button", { name: "Edit queued message" }),
        );
        pasteIntoBox(" changed");
        signInWithStartsHeldOpen();
        const edits = () =>
          chat.opened
            .flatMap((o) => o.session.sentFrames)
            .filter((frame) => frame.kind === "queueEdit");
        const sleepAndWake = async (items: ReadonlyArray<ChatQueuedItem>) => {
          await chat.rows(teamRow("awake"));
          await chat.host("running");
          await listing(items);
        };
        return { ...chat, edits, sleepAndWake, text: boxText() };
      }

      it("keeps an open edit through the sandbox's sleep and wake, starts it on Send, and saves once it is back", async () => {
        const chat = await mountEditingAWaitingMessage();
        const editor = box();
        const toasts = toastTexts().length;

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(box()).toBe(editor);
        expect(boxText()).toBe(chat.text);
        expect(toastTexts().slice(toasts)).toEqual([]);
        expect(sendIsOff()).toBe(false);
        fireEvent.click(sendButton());
        await advanceLegendListTime(0);
        expect(
          poolComposerActionsTestState.auth.runSandboxVerb.mock.calls,
        ).toEqual([
          [teamRow("suspended").id, "resume", "send", expect.any(Number)],
        ]);
        expect(await refusalShown()).toContain(
          `You can send once ${SANDBOX_NAME} is awake.`,
        );
        expect(chat.edits()).toEqual([]);
        expect(boxText()).toBe(chat.text);

        await chat.sleepAndWake([queuedBehindTheTurn]);
        expect(box()).toBe(editor);
        fireEvent.click(sendButton());
        await advanceLegendListTime(0);

        expect(chat.edits()).toHaveLength(1);
      });

      it("keeps the changed text as a draft, with a notice, when the message has left the queue by the wake", async () => {
        const chat = await mountEditingAWaitingMessage();
        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();
        const toasts = toastTexts().length;

        await chat.sleepAndWake([]);
        // Another window cancelled it while the sandbox slept.
        act(() =>
          chat.sessionOf(HOST_ID).emit(
            {
              kind: "eventAppended",
              hasBinaryPayload: false,
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
              event: {
                eventId: "event-queue-cancelled",
                type: "queue.cancelled",
                timestamp: 20,
                clientActionId: null,
                actor: null,
                message: null,
                turnId: null,
                messageId: queuedBehindTheTurn.messageId,
                queueItemId: queuedBehindTheTurn.queueItemId,
                approvalId: null,
                blockId: null,
                severity: "info",
                metadata: {},
              },
            },
            null,
          ),
        );
        await settleLegendList();

        // The box of a finished edit is a new one, with the text.
        expect(boxText()).toContain(chat.text);
        expect(toastTexts().slice(toasts)).toEqual([
          expect.stringContaining("removed"),
        ]);
        expect(chat.edits()).toEqual([]);
      });

      it("keeps the cloud's copy until the host has an Auto picked over the sleeping sandbox", async () => {
        recordNegotiatedHostManifest(HOST_ID, {
          "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
        });
        const written = Promise.withResolvers<{ updated: boolean }>();
        workspaceRpcTestState.answerSettingsWrite = () => written.promise;
        onTestFinished(() => {
          workspaceRpcTestState.answerSettingsWrite = null;
          useKeptPicksStore.setState({ byChat: {} });
        });
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        harnessCatalogTestState.harnesses = [
          {
            ...harnessCatalogRow({
              id: "codex",
              supportedPermissionModes: ["supervised", "full_access", "auto"],
            }),
            models: [modelCatalogRow("codex", "queued-model")],
          },
        ];
        await chat.cloudCopy();
        const editor = box();
        act(() => {
          const composer = getFocusedComposerControls();
          if (composer === null) throw new Error("expected composer controls");
          composer.controls.setPermission("auto");
        });
        await chat.rows(teamRow("awake"));
        await chat.host("running");
        const frame = chat.hostFrame();
        const hostRuns = (permissionMode: ChatRunSettings["permissionMode"]) =>
          chat.emit(HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                settings: { ...SESSION_SETTINGS, permissionMode },
              },
            },
          });

        await hostRuns("full_access");

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);

        written.resolve({ updated: true });
        await hostRuns("auto");

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      const LATE = `${SANDBOX_NAME} is running, but Traycer can’t connect`;

      it("says after two minutes that it can't connect, keeps the box, and turns Send on once the host's copy is there", async () => {
        const chat = await mountWakingChat("connecting");
        const editor = box();

        await advanceLegendListTime(119_000);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.getByText(LATE)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
        expect(box()).toBe(editor);
        expect(sendIsOff()).toBe(true);

        await chat.host("running");
        await advanceLegendListTime(0);
        // There is a session, and the host's copy is not here yet.
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);
        await chat.hostCopy();

        expect(screen.queryByText(LATE)).toBeNull();
        expect(box()).toBe(editor);
        expect(sendIsOff()).toBe(false);
      });

      it("picks another host in the box over the cloud's copy, from the chat's own sandbox", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        onTestFinished(() =>
          useChangeHostDialogStore.setState(
            useChangeHostDialogStore.getInitialState(),
            true,
          ),
        );

        fireEvent.click(screen.getByTestId("chat-host-picker"));

        expect(
          Object.values(useChangeHostDialogStore.getState().byTabId),
        ).toMatchObject([
          {
            chat: { chatId: CHAT_ARTIFACT.id, sourceHostId: HOST_ID },
            pickedHostId: "host-next",
          },
        ]);
      });

      it("offers the pick over the cloud's copy again once the wait for the sandbox is late", async () => {
        await mountWakingChat("connecting");
        expect(screen.queryByTestId("chat-host-picker")).toBeNull();

        await advanceLegendListTime(121_000);

        expect(screen.getByText(LATE)).toBeTruthy();
        expect(
          screen.getByTestId("chat-host-picker").getAttribute("data-host"),
        ).toBe(HOST_ID);
      });

      it("offers Change host, where a box would be, only once the chat's team is known to be the viewer's", async () => {
        const chat = await mountTeamSandboxChat({
          ...teamRow("suspended"),
          environmentId: "payer-not-known",
          createdBy: { userId: "somebody-else", displayName: null },
        });
        readTeams(null);
        await chat.cloudCopy();

        expect(screen.getByText(/Checking whose credits it uses/)).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Change host" }),
        ).toBeNull();

        readTeams(["env_team"]);

        expect(
          screen.getByRole("button", { name: "Change host" }),
        ).toBeTruthy();
      });

      it("stops waiting 10 seconds after a late session that brings no copy", async () => {
        const chat = await mountWakingChat("connecting");
        await advanceLegendListTime(121_000);
        await chat.host("running");

        await advanceLegendListTime(9_000);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      it("shows today's screen after two minutes for a chat the awake sandbox has dropped, though there is a session with it", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        await chat.host("running");
        await chat.rows(teamRow("awake"));
        expect(screen.getByText(CONNECTING)).toBeTruthy();

        await advanceLegendListTime(121_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      it("shows today's screen in a window loaded after the wake", async () => {
        const chat = await mountTeamSandboxChat(teamRow("awake"));
        await chat.cloudCopy();
        expect(screen.queryByText(CONNECTING)).toBeNull();

        await advanceLegendListTime(121_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(screen.queryByText(LATE)).toBeNull();
      });

      it("lists from the sandbox as soon as there is a session with it, while the cloud's copy is still shown", async () => {
        const chat = await mountWakingChat("connecting");
        const partial = `The rest is listed once ${SANDBOX_NAME} is running.`;
        pasteIntoBox(" @");
        await advanceLegendListTime(0);
        expect(screen.getByText(partial)).toBeTruthy();

        await chat.host("running");
        await advanceLegendListTime(0);

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByText(partial)).toBeNull();
      });

      it("says it is connecting, where a box would be, while the viewer's teams are not read", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        readTeams(null);
        await chat.cloudCopy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();

        await chat.rows(teamRow("awake"));

        const line = screen.getByText(CONNECTING);
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        // The read-only notice that takes the box's place, not the footer.
        expect(line.closest("[data-mobile-shell-touch-scope]")).not.toBeNull();
      });

      it("keeps the box when a simple question comes to stand above it", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        const frame = poolWindowedSnapshot({
          ownerUserId: "env_team",
          hostId: HOST_ID,
          messageText: "Host copy",
          canAct: true,
          additionalMessages: [streamingInterviewAssistantMessage()],
        });
        const activeTurn = runningActiveTurn();

        await chat.emit(HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            worktreeBinding: testWorktreeBinding(),
            activeTurn,
            runStatus: runStatusForActiveTurn(activeTurn),
            pendingInterviews: [{ blockId: "question-1", requestedAt: 3 }],
          },
        });

        await screen.findByRole("region", { name: "Question from the agent" });
        expect(box()).toBe(editor);
      });

      it("keeps the box when the connection drops before the list says the sandbox sleeps", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        pasteIntoBox("half a thought");
        const written = boxText();
        const read = chat.list.hold();

        act(() => chat.sessionOf(HOST_ID).emitStatus("reconnecting"));
        await chat.host("connecting");

        expect(box()).toBe(editor);
        expect(screen.getByText(CONNECTING)).toBeTruthy();
        expect(sendIsOff()).toBe(true);

        read.answer(teamRow("suspended"));
        await advanceLegendListTime(0);
        await chat.host("away");
        await chat.cloudCopy();

        expect(box()).toBe(editor);
        expect(boxText()).toBe(written);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByText(CONNECTING)).toBeNull();
        expect(sendIsOff()).toBe(false);
      });

      it("says it is connecting only until a list read that fails has failed", async () => {
        const chat = await mountAwakeChat();
        const read = chat.list.hold();
        act(() => chat.sessionOf(HOST_ID).emitStatus("reconnecting"));
        await advanceLegendListTime(0);
        expect(screen.getByText(CONNECTING)).toBeTruthy();

        read.fail();
        await advanceLegendListTime(60_000);

        expect(screen.queryByText(CONNECTING)).toBeNull();
      });

      /** A chat whose sandbox is awake, with the cloud's copy still on screen. */
      async function mountWakingChat(host: "connecting" | "running") {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        attachesFilesOver(null);
        await chat.cloudCopy();
        await chat.rows(teamRow("awake"));
        await chat.host(host);
        return chat;
      }

      async function sandboxGoesToSleep(chat: TeamSandboxChat): Promise<void> {
        await chat.rows(teamRow("suspended"));
        await chat.host("away");
      }

      function composeWord(word: string): () => Promise<void> {
        const editor = box();
        const paragraph = editor.querySelector("p");
        if (paragraph === null) throw new Error("expected a paragraph");
        fireEvent.compositionStart(editor);
        paragraph.appendChild(document.createTextNode(word));
        return async () => {
          fireEvent.compositionEnd(editor);
          await settleLegendList();
        };
      }

      it("waits for a word being composed before it shows the host's copy, and has that word once", async () => {
        const chat = await mountWakingChat("running");
        const editor = box();
        const endWord = composeWord("composedword");

        await chat.hostCopy();

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        await endWord();
        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
        expect(boxText().split("composedword")).toHaveLength(2);
      });

      it("stops waiting for a word that has been composed for 30 seconds", async () => {
        const chat = await mountWakingChat("running");
        composeWord("composedword");
        await chat.hostCopy();

        await advanceLegendListTime(29_000);
        expect(screen.getByText("Cloud copy")).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.getByText("Host copy")).toBeTruthy();
      });

      it.each([
        {
          menu: "the model picker",
          open: () => {
            fireEvent.click(
              screen.getByRole("button", {
                name: /^(gpt-5-codex|queued-model)/,
              }),
            );
          },
          shown: () => screen.getByLabelText("Select model"),
        },
        {
          menu: "the @ menu",
          open: () => pasteIntoBox(" @"),
          shown: () => screen.getByRole("listbox"),
        },
      ])(
        "keeps $menu open from the cloud's copy to the host's",
        async ({ open, shown }) => {
          const chat = await mountWakingChat("running");
          open();
          await advanceLegendListTime(0);
          const menu = shown();

          await chat.hostCopy();

          expect(screen.getByText("Host copy")).toBeTruthy();
          expect(shown()).toBe(menu);
        },
      );

      it("keeps a file that waits for the sandbox from the cloud's copy to the host's", async () => {
        const chat = await mountWakingChat("running");
        attachToBox([
          new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
        ]);
        const file = await screen.findByLabelText("Attached file report.pdf");

        await chat.hostCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(screen.getByLabelText("Attached file report.pdf")).toBe(file);
      });

      it("keeps a file that is uploading from the host's copy to the cloud's", async () => {
        attachesFilesOver(null);
        const chat = await mountAwakeChat();
        attachToBox([
          new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
        ]);
        const file = await screen.findByLabelText("Attached file report.pdf");

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.getByLabelText("Attached file report.pdf")).toBe(file);
      });

      /** What the viewer's list of environments says, and its read. */
      function readTeams(teamIds: ReadonlyArray<string> | null): void {
        act(() => {
          teamListTestState.teamIds = teamIds;
          teamListTestState.revision += 1;
          for (const listener of teamListTestState.listeners) listener();
        });
      }

      function teamsBeingRead(fetchStatus: "idle" | "fetching"): void {
        act(() => {
          teamListTestState.fetchStatus = fetchStatus;
          teamListTestState.revision += 1;
          for (const listener of teamListTestState.listeners) listener();
        });
      }

      it.each([
        { member: "who started the chat", creator: "owner-1" },
        { member: "who did not start the chat", creator: "someone-else" },
      ])(
        "holds the message of a team member $member over the sleeping sandbox, once",
        async ({ creator }) => {
          signInWithStartsHeldOpen();
          const chat = await mountTeamSandboxChat(teamRow("suspended"));
          cloudChatListTestState.creatorUserId = creator;
          // Written before the sandbox slept: typing here would start it, and
          // hold Send off until it is up.
          act(() => {
            useComposerDraftStore
              .getState()
              .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
          });
          await chat.cloudCopy();
          const held = () =>
            Object.values(usePendingSandboxSendStore.getState().sends);

          fireEvent.click(sendButton());
          await advanceLegendListTime(0);

          expect(held()).toMatchObject([
            {
              text: "pending message",
              request: {
                kind: "message",
                chatId: CHAT_ARTIFACT.id,
                hostId: HOST_ID,
              },
            },
          ]);
          expect(chatDraftPlainText()).toBe("");

          await chat.rows(teamRow("awake"));
          await chat.host("running");
          await chat.hostCopy();

          // The window's driver sends what is held; the tile adds no second.
          expect(held()).toHaveLength(1);
        },
      );

      it.each([
        {
          who: "a person outside the team",
          ownerUserId: "env_team",
          teamIds: ["env_other"],
        },
        {
          who: "a viewer of another person's own chat",
          ownerUserId: "another-person",
          teamIds: ["env_team"],
        },
      ])(
        "has no box over the sleeping sandbox for $who",
        async ({ ownerUserId, teamIds }) => {
          const chat = await mountTeamSandboxTile(
            teamRow("suspended"),
            { ...CHAT_ARTIFACT, ownerUserId },
            null,
            "somebody-else",
          );
          cloudChatListTestState.ownerUserId = ownerUserId;
          readTeams(teamIds);
          const frame = chat.cloudFrame();
          await chat.emit(POOL_HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, userId: ownerUserId },
              access: { role: "viewer", ownerUserId, canAct: false },
            },
          });

          expect(screen.getByText("Cloud copy")).toBeTruthy();
          expect(screen.queryByTestId("composer-editor")).toBeNull();
          expect(screen.getByRole("button", { name: "Clone" })).toBeTruthy();
        },
      );

      it("has no box over the sleeping sandbox for a team member on an agent's chat", async () => {
        const chat = await mountTeamSandboxTile(
          teamRow("suspended"),
          { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
          null,
          "somebody-else",
        );
        act(() => {
          useComposerDraftStore
            .getState()
            .replaceDraft(CHAT_ADDRESS, PENDING_DRAFT_CONTENT, null);
        });
        // A resume an earlier case's held message staged outlives the store's
        // own reset, so only what this chat adds counts.
        const staged = useStagedSandboxStore.getState().bySurface;
        const frame = chat.cloudFrame();
        await chat.emit(POOL_HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chatRole: { kind: "agent" },
            accessVerdict: { kind: "refused", code: "not-owner" },
          },
        });

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(useStagedSandboxStore.getState().bySurface).toEqual(staged);
        expect(chatDraftPlainText()).toBe("pending message");
      });

      it("gives the box over the sleeping sandbox when the list of teams answers, without a new open", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        readTeams(null);
        await chat.cloudCopy();
        expect(screen.queryByTestId("composer-editor")).toBeNull();
        const opens = chat.opened.length;

        readTeams(["env_team"]);
        await advanceLegendListTime(0);

        expect(box()).toBeTruthy();
        expect(chat.opened).toHaveLength(opens);
      });

      it("keeps the box through the sandbox's arrival while the list of teams is read again", async () => {
        const chat = await mountTeamSandboxChat(teamRow("suspended"));
        await chat.cloudCopy();
        const editor = box();

        teamsBeingRead("fetching");
        await chat.rows(teamRow("awake"));
        await chat.host("running");
        await chat.hostCopy();

        expect(box()).toBe(editor);
      });

      it("keeps the host's copy and the member's box while who may write is still being read", async () => {
        const chat = await mountAwakeChat();
        const editor = box();
        teamsBeingRead("fetching");

        await sandboxGoesToSleep(chat);
        await chat.cloudCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);

        teamsBeingRead("idle");
        await advanceLegendListTime(0);

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      it("keeps the cloud's copy until the host has said the chat may be written", async () => {
        const chat = await mountWakingChat("running");
        const editor = box();
        const frame = chat.hostFrame();

        await chat.emit(HOST_ID, {
          ...frame,
          snapshot: {
            ...frame.snapshot,
            access: { role: "owner", ownerUserId: "env_team", canAct: false },
            accessVerdict: {
              kind: "unavailable",
              reason: "task-role-unconfirmed",
            },
          },
        });

        expect(screen.getByText("Cloud copy")).toBeTruthy();
        expect(box()).toBe(editor);

        await chat.hostCopy();

        expect(screen.getByText("Host copy")).toBeTruthy();
        expect(box()).toBe(editor);
      });

      it.each([
        {
          end: "the pool refuses its session",
          happen: async (chat: TeamSandboxChat) => {
            act(() =>
              chat
                .sessionOf(POOL_HOST_ID)
                .emitFatalWithCode("CHAT_NOT_VISIBLE", "not visible"),
            );
            await settleLegendList();
          },
        },
        {
          end: "the held host session loses the task",
          happen: async (chat: TeamSandboxChat) => {
            const frame = chat.hostFrame();
            await chat.emit(HOST_ID, {
              ...frame,
              snapshot: {
                ...frame.snapshot,
                accessVerdict: { kind: "refused", code: "task-denied" },
              },
            });
          },
        },
        {
          end: "the host comes back under another key",
          happen: async () => {
            const entry = poolComposerActionsTestState.directoryEntry;
            if (entry === null || !isRemoteHostDirectoryEntry(entry))
              throw new Error("expected the sandbox's host entry");
            const rekeyed: RemoteHostDirectoryEntry = {
              ...entry,
              publicKey: "another-key",
            };
            poolComposerActionsTestState.directoryEntry = rekeyed;
            act(() => {
              for (const listener of poolDirectoryListeners) listener();
            });
            await advanceLegendListTime(0);
          },
        },
      ])("drops the old transcript at once when $end", async ({ happen }) => {
        const chat = await mountAwakeChat();
        await sandboxGoesToSleep(chat);
        // The host's session is held while the pool's loads.
        expect(screen.getByText("Host copy")).toBeTruthy();

        await happen(chat);

        expect(screen.queryByText("Host copy")).toBeNull();
      });

      it("shows today's screen 10 seconds after the sandbox sleeps with no cloud copy", async () => {
        const chat = await mountAwakeChat();
        await sandboxGoesToSleep(chat);

        await advanceLegendListTime(9_000);
        expect(screen.getByText("Host copy")).toBeTruthy();
        await advanceLegendListTime(2_000);

        expect(screen.queryByText("Host copy")).toBeNull();
      });

      it.each(["suspending", "resuming"] as const)(
        "promises a viewer no send on a next step while the sandbox is %s",
        async (state) => {
          setCourierDetailedView(CHAT_ARTIFACT.id, true);
          const chat = await mountTeamSandboxTile(
            teamRow(state),
            { ...CHAT_ARTIFACT, ownerUserId: "env_team" },
            null,
            "somebody-else",
          );
          readTeams(["env_other"]);
          const frame = poolWindowedSnapshot({
            ownerUserId: "env_team",
            messageText: "Cloud copy",
            additionalMessages: [
              openMessageSchema.parse(nextStepsAssistantMessage()),
            ],
          });
          await chat.emit(POOL_HOST_ID, {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              access: {
                role: "viewer",
                ownerUserId: "env_team",
                canAct: false,
              },
            },
          });
          const button = getButtonContainingText(
            "/implementation-validation all",
          );

          expect(button.disabled).toBe(true);
          expect(button.getAttribute("aria-disabled")).toBeNull();
          expect(document.body.textContent).not.toContain("You can send");
        },
      );

      describe("a person's own sandbox's chat", () => {
        /**
         * The viewer's own chat on their own sandbox: served by Traycer cloud
         * until the app has a session with the sandbox.
         */
        async function mountOwnSandboxChat(first: SandboxSummary) {
          installResolvedToolbarCatalog();
          setLegendListScrollContainerScrollHeightOverride(700);
          sandboxList(first);
          taskSandboxTestState.personalEnvironmentId =
            PERSONAL_SANDBOX_ENVIRONMENT;
          usePendingSandboxSendStore.setState({ sends: {} });
          useStagedSandboxStore.getState().clearAll();
          const { runSandboxVerb } = signInWithStartsHeldOpen();
          onTestFinished(() => {
            poolComposerActionsTestState.auth.listSandboxes.mockReset();
            usePendingSandboxSendStore.setState({ sends: {} });
            useStagedSandboxStore.getState().clearAll();
            useWokenSandboxStore.setState({ byHostId: {} });
            forgetListedSandboxStates();
          });
          sandboxCatalogueTestState.catalogue = { providers: [] };
          poolComposerActionsTestState.account.user = userWith(
            userSubscription({
              totalPlanCredits: 100,
              consumedFromPlan: 0,
              bonusCredits: 0,
              consumedFromBonus: 0,
              bundleRemaining: 100,
            }),
            [],
          );
          cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
          cloudChatListTestState.creatorUserId = "owner-1";
          cloudChatListTestState.ownerUserId = "owner-1";
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          const mounted = mountedPoolWire(
            { ...CHAT_ARTIFACT, ownerUserId: "owner-1" },
            false,
            null,
            null,
          );
          const { authority } = mounted;
          if (authority === null) throw new Error("expected an authority");
          const emit = async (
            hostId: string,
            messageText: string,
            additionalMessages: ReadonlyArray<OpenMessage>,
          ) => {
            const open = mounted.opened.findLast((o) => o.hostId === hostId);
            if (open === undefined)
              throw new Error(`no session with ${hostId}`);
            const frame = poolWindowedSnapshot({
              ownerUserId: "owner-1",
              hostId,
              messageText,
              canAct: hostId === HOST_ID,
              additionalMessages,
            });
            act(() =>
              open.session.emit(
                {
                  ...frame,
                  snapshot: {
                    ...frame.snapshot,
                    worktreeBinding: testWorktreeBinding(),
                  },
                },
                null,
              ),
            );
            await settleLegendList();
          };
          await advanceLegendListTime(0);
          return {
            ...mounted,
            runSandboxVerb,
            cloudCopy: () => emit(POOL_HOST_ID, "Cloud copy", []),
            /** The copy, with the bot's messages after the person's. */
            cloudCopyWith: (messages: ReadonlyArray<OpenMessage>) =>
              emit(POOL_HOST_ID, "Cloud copy", messages),
            hostCopy: () => emit(HOST_ID, "Host copy", []),
            rows: (row: SandboxSummary) =>
              listAnswers(mounted.queryClient, row),
            /** The sandbox is up: the list says so and the app reaches it. */
            wake: async () => {
              await listAnswers(
                mounted.queryClient,
                boxRow({ state: "awake" }),
              );
              act(() => {
                authority.connectComputer(HOST_ID);
              });
              await advanceLegendListTime(0);
            },
          };
        }

        it("keeps one box from the cloud's copy to the sandbox's, with the pressed message held once", async () => {
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );
          await chat.cloudCopy();
          const editor = box();
          const pressed = chatDraftPlainText();
          fireEvent.click(sendButton());
          await settleLegendList();
          pasteIntoBox("next words");
          const written = chatDraftPlainText();
          const caret = boxSelection();
          const held = () =>
            Object.values(usePendingSandboxSendStore.getState().sends);
          expect(held()).toHaveLength(1);
          // Once: a second holder would draw its own row for it.
          const drawn = () =>
            document.body.textContent.split(pressed).length - 1;
          expect(drawn()).toBe(1);

          await chat.rows(boxRow({ state: "resuming" }));
          await chat.wake();
          await chat.hostCopy();

          expect(screen.getByText("Host copy")).toBeTruthy();
          expect(box()).toBe(editor);
          expect(chatDraftPlainText()).toBe(written);
          expect(boxSelection()).toEqual(caret);
          expect(drawn()).toBe(1);
        });

        it.each([
          {
            way: "a next step",
            message: nextStepsAssistantMessage,
            button: () =>
              getButtonContainingText("/implementation-validation all"),
          },
          {
            way: "Implement on a plan",
            message: planAssistantMessage,
            button: () =>
              screen.getByRole<HTMLButtonElement>("button", {
                name: "Implement",
              }),
          },
        ])(
          "gives the sandbox's reason for $way over the cloud's copy while the sandbox resumes",
          async ({ message, button }) => {
            setCourierDetailedView(CHAT_ARTIFACT.id, true);
            const chat = await mountOwnSandboxChat(
              boxRow({ state: "suspended" }),
            );
            await chat.cloudCopyWith([openMessageSchema.parse(message())]);
            await chat.rows(boxRow({ state: "resuming" }));

            act(() => button().focus());
            expect(document.activeElement).toBe(button());
            expectPressSays(button(), AWAKE_SOON);
            expect(
              chat.opened.flatMap((open) =>
                open.session.sentFrames.filter(
                  (frame) => frame.kind === "send",
                ),
              ),
            ).toEqual([]);
          },
        );

        it("keeps the message box, with Send off and a host to pick, over a sandbox that runs and cannot be connected to", async () => {
          const chat = await mountOwnSandboxChat(boxRow({ state: "awake" }));

          await chat.cloudCopy();

          expect(screen.getByText(LATE)).toBeTruthy();
          expect(box()).toBeTruthy();
          expect(sendIsOff()).toBe(true);
          expect(
            screen.getByTestId("chat-host-picker").getAttribute("data-host"),
          ).toBe(HOST_ID);
          expect(document.body.textContent).not.toContain("offline");
        });

        it("keeps the transcript of an awake sandbox it cannot reach for minutes", async () => {
          const chat = await mountOwnSandboxChat(boxRow({ state: "awake" }));
          await chat.cloudCopy();

          await advanceLegendListTime(130_000);

          expect(screen.getByText("Cloud copy")).toBeTruthy();
        });

        const fileUploads = () =>
          workspaceRpcTestState.calls
            .filter((call) => call.method === "drafts.putBlob")
            .map((call) => call.hostId);

        function attachPdf(): void {
          attachToBox([
            new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
          ]);
        }

        it("starts the sleeping sandbox for a file added over it, which goes nowhere before Send", async () => {
          attachesFilesOver(null);
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );
          await chat.cloudCopy();
          workspaceRpcTestState.calls.length = 0;

          attachPdf();
          await screen.findByLabelText("Attached file report.pdf");
          await advanceLegendListTime(5_000);

          expect(chat.runSandboxVerb).toHaveBeenCalledOnce();
          expect(chat.runSandboxVerb.mock.calls[0]).toContain("resume");
          expect(fileUploads()).toEqual([]);
          expect(
            screen.getByLabelText("Attached file report.pdf"),
          ).toBeTruthy();
        });

        it.each([
          { when: "a computer serves the task", change: () => undefined },
          {
            when: "Traycer cloud serves the task, with no computer",
            change: () => {
              const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
              if (handle === null) throw new Error("expected live epic handle");
              handleHostIds.set(handle, POOL_HOST_ID);
            },
          },
          {
            when: "the sandbox is a team's",
            change: () => {
              poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
                HOST_ID,
                { id: "team-1", name: "Team" },
              );
            },
          },
        ])(
          "holds a message and its file for the sleeping sandbox with one press, and uploads nothing before it is awake, when $when",
          async ({ change }) => {
            attachesFilesOver(null);
            const chat = await mountOwnSandboxChat(
              boxRow({ state: "suspended" }),
            );
            await chat.cloudCopy();
            act(() => {
              change();
              publishPoolDirectoryChange();
            });
            // The start that typing asks for fails, so Send stays to be pressed.
            chat.runSandboxVerb.mockResolvedValueOnce({
              kind: "network-error",
              detail: "offline",
            });
            // Nothing announces a task's new serving peer by itself here: typing
            // redraws the box with it, as the app's own change would.
            pasteIntoBox("see this");
            await advanceLegendListTime(0);
            workspaceRpcTestState.calls.length = 0;

            attachPdf();
            await screen.findByLabelText("Attached file report.pdf");
            await waitFor(() => expect(sendIsOff()).toBe(false));
            fireEvent.click(sendButton());
            const held = () =>
              Object.values(usePendingSandboxSendStore.getState().sends);
            await waitFor(() => expect(held()).toHaveLength(1));
            await advanceLegendListTime(5_000);

            expect(JSON.stringify(held()[0])).toContain(
              // SHA-256 of the file's bytes, "%PDF".
              "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027",
            );
            expect(
              screen.queryByLabelText("Attached file report.pdf"),
            ).toBeNull();
            expect(fileUploads()).toEqual([]);
          },
        );

        /** A saved tile of the chat that names no owner. */
        function placeOwnerlessTile(): () => string | undefined {
          const tabId = "ownerless-tab";
          const canvas = useEpicCanvasStore.getState();
          canvas.openEpicTabWithId(tabId, EPIC_ID, "Task");
          canvas.openTileInTab(tabId, CHAT_ARTIFACT);
          onTestFinished(() => {
            useEpicCanvasStore.getState().discardTabState(tabId);
          });
          return () => {
            const tile =
              useEpicCanvasStore.getState().canvasByTabId[tabId]
                ?.tilesByInstanceId[CHAT_ARTIFACT.instanceId];
            return tile?.type === "chat" ? tile.ownerUserId : "no chat tile";
          };
        }

        /** The task's record of the chat arrives, published or not yet. */
        async function recordArrives(published: boolean): Promise<void> {
          const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
          if (handle === null) throw new Error("expected live epic handle");
          act(() => {
            handle.store.getState().applyChatRecords(
              [
                {
                  ...chatStarterRecord(null),
                  revision: published ? 3 : 2,
                  head: published
                    ? {
                        headSha256: "a".repeat(64),
                        throughRecordSeq: 1,
                        publishedAt: 1,
                      }
                    : null,
                },
              ],
              null,
            );
          });
          await advanceLegendListTime(0);
        }

        it("gives a tile opened without an owner its owner once the chat is published", async () => {
          const taggedOwner = placeOwnerlessTile();
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          mountedPoolWire(CHAT_ARTIFACT, false, null, null);
          await advanceLegendListTime(0);

          await recordArrives(false);
          expect(taggedOwner()).toBeUndefined();
          await recordArrives(true);

          expect(taggedOwner()).toBe("owner-1");
        });

        it("leaves a tile opened without an owner as it is in a build with no pool", async () => {
          const taggedOwner = placeOwnerlessTile();
          poolComposerActionsTestState.directoryEntry = sandboxHostEntry(
            HOST_ID,
            null,
          );
          await mountOverSandbox(boxRow({ state: "suspended" }));

          await recordArrives(true);

          expect(taggedOwner()).toBeUndefined();
        });

        it("has the box for its owner while the sandbox sleeps, and asks the sandbox nothing", async () => {
          workspaceRpcTestState.calls.length = 0;
          const chat = await mountOwnSandboxChat(
            boxRow({ state: "suspended" }),
          );

          await chat.cloudCopy();

          expect(box()).toBeTruthy();
          expect(chat.opened.map((open) => open.hostId)).toEqual([
            POOL_HOST_ID,
          ]);
          expect(
            workspaceRpcTestState.calls.filter(
              (call) => call.hostId === HOST_ID,
            ),
          ).toEqual([]);
        });
      });
    });

    it("keeps one box, with its text and caret, from the press until the sandbox is awake", async () => {
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      const editor = screen.getByTestId("composer-editor");
      fireEvent.focus(editor);

      fireEvent.click(sendButton());
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      pasteIntoBox("next words");
      const caret = boxSelection();

      const expectWaitingBox = (): void => {
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(chatDraftPlainText()).toBe("next words");
        expect(boxSelection()).toEqual(caret);
        expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      };
      expectWaitingBox();

      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      expectWaitingBox();
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();

      await listAnswers(
        queryClient,
        boxRow({
          state: "resuming",
          wakeOperationId: "wake-1",
          capacityWaitSupported: true,
          capacityWait: { operationId: "wake-1", since: Date.now() },
        }),
      );
      expectWaitingBox();
      expect(
        screen.getByText(`${SANDBOX_NAME} · ${WAITING_FOR_CAPACITY}`),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: /Cancel/ })).toBeTruthy();

      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      expect(chatDraftPlainText()).toBe("next words");
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        AWAKE_SOON,
      );

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(sendButton().getAttribute("aria-disabled")).not.toBe("true");
    });

    it("keeps the same box from the press over a team sandbox, whose chat is read from the server's copy", async () => {
      const teamRow = (state: SandboxSummary["state"]) =>
        boxRow({ state, environmentId: "team-env" });
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      onTestFinished(() => {
        listSandboxes.mockReset();
        usePendingSandboxSendStore.setState({ sends: {} });
        useStagedSandboxStore.getState().clearAll();
      });
      // An earlier team case leaves its message waiting.
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
      const { queryClient } = await mountOwnTeamChatOverSandbox(
        teamRow("stopped"),
      );
      const editor = screen.getByTestId("composer-editor");

      fireEvent.click(sendButton());
      pasteIntoBox("next words");
      await listAnswers(queryClient, teamRow("starting"));

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.textContent).toContain("next words");
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.getByText(`Starting ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("holds a message and its file for a sleeping team sandbox, which gets neither before it is awake", async () => {
      // An earlier team case leaves its message waiting.
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.getState().clearAll();
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const { listSandboxes } = poolComposerActionsTestState.auth;
      listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: { sandboxes: taskSandboxTestState.sandboxes ?? [] },
        }),
      );
      runSandboxVerb.mockResolvedValueOnce({
        kind: "network-error",
        detail: "offline",
      });
      onTestFinished(() => {
        listSandboxes.mockReset();
      });
      attachesFilesOver({ id: "team-1", name: "Team" });
      await mountOwnTeamChatOverSandbox(
        boxRow({ state: "stopped", environmentId: "team-env" }),
      );
      pasteIntoBox("see the report");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");

      await waitFor(() =>
        expect(sendButton().getAttribute("aria-disabled")).not.toBe("true"),
      );
      fireEvent.click(sendButton());

      // The message leaves the box once this device has said it holds the file.
      const waiting = () =>
        Object.values(usePendingSandboxSendStore.getState().sends);
      await waitFor(() => expect(waiting()).toHaveLength(1));
      expect(JSON.stringify(waiting()[0].content)).toContain("report.pdf");
      expect(screen.getByTestId("composer-editor").textContent).not.toContain(
        "see the report",
      );
      await advanceLegendListTime(1_000);
      expect(workspaceRpcTestState.methods).not.toContain("drafts.putBlob");
      expect(chatHarness.sent).toHaveLength(0);
    });

    it("puts a file picked over an awake sandbox up once, and keeps Send on", async () => {
      poolChatRoutingTestState.sandboxSessionReady = true;
      onTestFinished(() => {
        poolChatRoutingTestState.sandboxSessionReady = false;
      });
      attachesFilesOver(null);
      await mountOverSandbox(boxRow({ state: "awake" }));
      const uploads = () =>
        workspaceRpcTestState.methods.filter(
          (method) => method === "drafts.putBlob",
        );
      const before = uploads().length;

      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");

      await waitFor(() => expect(uploads()).toHaveLength(before + 1));
      await advanceLegendListTime(1_000);
      expect(uploads()).toHaveLength(before + 1);
      expect(sendButton().getAttribute("aria-disabled")).not.toBe("true");
    });

    it("takes typing, a pasted image and an open model picker while the sandbox resumes", async () => {
      // A pasted image is kept in IndexedDB, which jsdom lacks.
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      installResolvedToolbarCatalog();
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      fireEvent.click(sendButton());
      await listAnswers(queryClient, boxRow({ state: "resuming" }));

      pasteIntoBox("typed while it wakes");
      pasteImage();
      await waitFor(() =>
        expect(boxContent()).toContain('"type":"imageAttachment"'),
      );
      expect(boxContent()).toContain("typed while it wakes");
      fireEvent.click(screen.getByRole("button", { name: "gpt-5-codex" }));
      expect(await screen.findByLabelText("Select model")).toBeTruthy();
    });

    it("stops saying typing resumes the sandbox once an edit's start has failed", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      // The start is refused, so the sandbox rests on in the same sleep.
      runSandboxVerb.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      installResolvedToolbarCatalog();
      const asleep = boxRow({ state: "suspended", restingSince: 1_000 });
      const { queryClient } = await mountOverSandbox(asleep);
      expect(document.body.textContent).toContain("resumes when you type");

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      await listAnswers(queryClient, asleep);

      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(document.body.textContent).not.toContain("when you type");
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    });

    it("says the sandbox is resuming once typing has asked, and rests again when the start fails", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      runSandboxVerb.mockImplementation(() => answer.promise);
      installResolvedToolbarCatalog();
      const asleep = boxRow({
        id: "sbx-typed-wake",
        state: "suspended",
        restingSince: 2_000,
      });
      const { queryClient } = await mountOverSandbox(asleep);
      expect(document.body.textContent).toContain("an hour while awake");
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());
      await listAnswers(queryClient, asleep);

      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("is suspended");
      expect(document.body.textContent).not.toContain("an hour while awake");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();

      await act(async () => {
        answer.resolve({ kind: "network-error", detail: "offline" });
        await answer.promise;
      });

      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy(),
      );
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(
        screen.queryByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeNull();
    });

    it("says the sandbox is resuming once Resume is pressed, and gives the button and the failure back when refused", async () => {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
      runSandboxVerb.mockImplementation(() => answer.promise);
      const asleep = boxRow({
        id: "sbx-pressed-wake",
        state: "suspended",
        restingSince: 3_000,
      });
      await mountOverSandbox(asleep);

      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalledOnce());

      expect(
        await screen.findByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(document.body.textContent).not.toContain("is suspended");
      expect(document.body.textContent).not.toContain("an hour while awake");
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();

      await act(async () => {
        answer.resolve(refusal(409, "sandbox_busy"));
        await answer.promise;
      });

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(`Couldn't resume ${SANDBOX_NAME}`);
      expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(
        screen.queryByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeNull();
    });

    /** A sleeping sandbox with a long wake budget, whose start request is lost. */
    function sandboxWithLostStart(id: string) {
      const { runSandboxVerb } = signInWithStartsHeldOpen();
      runSandboxVerb.mockResolvedValue({
        kind: "network-error",
        detail: "offline",
      });
      installResolvedToolbarCatalog();
      const asleep = boxRow({
        id,
        state: "suspended",
        restingSince: 4_000,
        capacityWaitSupported: true,
        wakeBudgetMs: 2_390_000,
      });
      return { runSandboxVerb, asleep };
    }

    function expectResumingLine(): void {
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    }

    function expectRestingLineBesideAWaitingBox(): void {
      expect(document.body.textContent).toContain(
        `${SANDBOX_NAME} is suspended`,
      );
      expect(document.body.textContent).toContain("an hour while awake");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Resume" })
          .disabled,
      ).toBe(false);
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    }

    it("brings Resume back 15 seconds after a start by typing is lost, and Resume asks again", async () => {
      const { runSandboxVerb, asleep } = sandboxWithLostStart("sbx-lost-typed");
      const { queryClient } = await mountOverSandbox(asleep);

      pasteIntoBox("wake up");
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalled());
      await listAnswers(queryClient, asleep);
      expectResumingLine();

      await advanceLegendListTime(15_000);
      expectRestingLineBesideAWaitingBox();
      await advanceLegendListTime(5 * 60_000);
      expectRestingLineBesideAWaitingBox();

      const sent = runSandboxVerb.mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      await waitFor(() =>
        expect(runSandboxVerb.mock.calls.length).toBeGreaterThan(sent),
      );
      // Ends the wake, which would otherwise be joined by a later case.
      await listAnswers(queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(5_000);
    });

    it("brings Resume back 15 seconds after a held message's start is lost", async () => {
      const { runSandboxVerb, asleep } = sandboxWithLostStart("sbx-lost-held");
      const { queryClient } = await mountOverSandbox(asleep);
      // The app's one driver of held messages, which starts their sandboxes.
      render(
        chatTileProviders(
          queryClient,
          <PendingSandboxSendsDriver />,
          CHAT_ARTIFACT.hostId,
        ),
      );

      fireEvent.click(sendButton());
      await waitFor(() => expect(runSandboxVerb).toHaveBeenCalled());
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
      await listAnswers(queryClient, asleep);
      expectResumingLine();

      await advanceLegendListTime(15_000);
      expectRestingLineBesideAWaitingBox();

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      await advanceLegendListTime(5_000);
    });

    it("shows a chat opened in mid-wake, with nothing held for it, the same box and line", async () => {
      await mountOverSandbox(boxRow({ state: "resuming" }));

      expect(screen.getByTestId("composer-editor")).toBeTruthy();
      expect(
        screen.getByText(`Resuming ${SANDBOX_NAME} · pending`),
      ).toBeTruthy();
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });

    it.each([
      {
        way: "a next step",
        message: nextStepsAssistantMessage,
        button: () => getButtonContainingText("/implementation-validation all"),
      },
      {
        way: "Implement on a plan",
        message: planAssistantMessage,
        button: () =>
          screen.getByRole<HTMLButtonElement>("button", { name: "Implement" }),
      },
    ])(
      "refuses $way while the sandbox suspends, and takes it once the suspend fails",
      async ({ message, button }) => {
        const { queryClient } = await suspendUnder({
          messages: [hostUserMessage(), message()],
          queueItems: [],
          settings: SESSION_SETTINGS,
        });

        expectPressSays(button(), ANY_MOMENT);

        await listAnswers(queryClient, boxRow({ state: "awake" }));
        expect(button().getAttribute("aria-disabled")).toBeNull();
        fireEvent.click(button());
        expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
      },
    );

    it("moves the chat to no other host until the list says awake, though the sandbox's session is back", async () => {
      const messages = [hostUserMessage()];
      const { queryClient } = await suspendUnder({
        messages,
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      expect(workspaceSelectorTestState.moveToHost).not.toBeNull();

      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      expect(workspaceSelectorTestState.moveToHost).toBeNull();

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(workspaceSelectorTestState.moveToHost).not.toBeNull();
    });

    it.each(["is still down", "is back before the list says awake"] as const)(
      "gives the sandbox's reason, not the agent install's, for a next step while the sandbox resumes and the connection %s",
      async (connection) => {
        const messages = [hostUserMessage(), nextStepsAssistantMessage()];
        const { queryClient } = await suspendUnder({
          messages,
          queueItems: [],
          settings: SESSION_SETTINGS,
        });
        act(() =>
          chatHarness
            .callbacks()
            .onConnectionStatus("reconnecting", null, null, null),
        );
        await listAnswers(queryClient, boxRow({ state: "suspended" }));
        await listAnswers(queryClient, boxRow({ state: "resuming" }));
        publishClaudeInstall({ status: "downloading", percent: 40 });
        if (connection === "is back before the list says awake") {
          act(() => {
            chatHarness
              .callbacks()
              .onConnectionStatus("open", null, null, null);
            emitChatSnapshotWithMessages({
              callbacks: chatHarness.callbacks(),
              access: "owner",
              queueItems: [],
              settings: SESSION_SETTINGS,
              messages,
              activeTurn: null,
            });
          });
          await settleLegendList();
        }
        const button = (): HTMLButtonElement =>
          getButtonContainingText("/implementation-validation all");

        act(() => button().focus());
        expect(document.activeElement).toBe(button());
        expectPressSays(button(), AWAKE_SOON);

        if (connection === "is back before the list says awake") {
          await listAnswers(queryClient, boxRow({ state: "awake" }));
          expectPressSays(button(), "Preparing Claude Code… 40%");
        }
      },
    );

    it("leaves a next step plainly off while the sandbox resumes with an approval open", async () => {
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage(), nextStepsAssistantMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      act(() => {
        chatHarness.callbacks().onApprovalRequested({
          kind: "approvalRequested",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          approval: approvalState("approval-1", "tool"),
        });
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null);
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));
      await listAnswers(queryClient, boxRow({ state: "resuming" }));
      const button = getButtonContainingText("/implementation-validation all");

      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });

    it("keeps a send the folder dialog asked about while the sandbox suspends, and sends it once it is awake", async () => {
      stageChatWorktreeDraft("/wt/a");
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "awake" }),
      );
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
          managedCommands: [runningShellOnProject()],
        });
      });
      await settleLegendList();
      fireEvent.click(sendButton());
      expect(await screen.findByTestId("teardown-commit-dialog")).toBeTruthy();

      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent).toHaveLength(0);
      expect(screen.getByTestId("teardown-commit-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

      expect(chatHarness.sent.map((frame) => frame.kind)).toEqual(["send"]);
    });

    it("keeps an edited message's Save off while the sandbox suspends", async () => {
      const { queryClient } = await suspendUnder({
        messages: [hostUserMessage()],
        queueItems: [],
        settings: SESSION_SETTINGS,
      });
      await chooseOwnMessageAction(hostUserMessage().messageId, "Edit");

      expectPressSays(getButtonByAriaLabel("Send edit"), ANY_MOMENT);

      await listAnswers(queryClient, boxRow({ state: "awake" }));
      expect(
        getButtonByAriaLabel("Send edit").getAttribute("aria-disabled"),
      ).toBeNull();
    });

    /** The live chat with a turn running and one message waiting behind it. */
    async function mountRunningTurnWithAWaitingMessage() {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
      const mounted = await mountOverSandbox(boxRow({ state: "awake" }));
      act(() => {
        emitChatSnapshotWithMessages({
          callbacks: chatHarness.callbacks(),
          access: "owner",
          queueItems: [
            {
              ...queuedBehindTheTurn,
              settings: SESSION_SETTINGS,
            },
          ],
          settings: SESSION_SETTINGS,
          messages: [hostUserMessage()],
          activeTurn: null,
        });
        chatHarness.callbacks().onTurnStateChanged({
          kind: "turnStateChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          runStatus: "running",
          activeTurn: {
            ...runningActiveTurn(),
            harnessId: SESSION_SETTINGS.harnessId,
            model: SESSION_SETTINGS.model,
          },
        });
      });
      await settleLegendList();
      return mounted;
    }

    const queuedBehindTheTurn: Extract<ChatQueuedItem, { kind: "prompt" }> = {
      kind: "prompt",
      queueItemId: "queue-behind",
      messageId: "message-queue-behind",
      message: {
        kind: "user",
        content: QUEUED_CONTENT,
        browserAnnotations: [],
      },
      sender: { type: "user", userId: "owner-1" },
      settings: QUEUED_SETTINGS,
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

    function sendWaitingNow(): void {
      fireEvent.click(
        screen.getByRole("button", { name: "Steer queued message now" }),
      );
    }

    it("says why instead of sending a waiting message now while the sandbox suspends", async () => {
      const { queryClient } = await mountRunningTurnWithAWaitingMessage();
      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;

      sendWaitingNow();

      expect(chatHarness.sent).toHaveLength(0);
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);
    });

    it("sends nothing from a restart question left open when the sandbox goes to sleep", async () => {
      const { queryClient } = await mountRunningTurnWithAWaitingMessage();
      sendWaitingNow();
      await screen.findByTestId("steer-settings-conflict-dialog");
      await listAnswers(queryClient, boxRow({ state: "suspending" }));
      const toastsBefore = toastTexts().length;

      fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));

      expect(chatHarness.sent).toHaveLength(0);
      expect(screen.getByTestId("steer-settings-conflict-dialog")).toBeTruthy();
      expect(toastTexts().slice(toastsBefore)).toContain(ANY_MOMENT);
    });

    it("keeps the box, with all that is in it, through a wake that fails, and turns Send on when the waiting message is cancelled", async () => {
      const { queryClient } = await mountOverSandbox(
        boxRow({ state: "suspended" }),
      );
      // A pasted image is kept in IndexedDB, which jsdom lacks.
      vi.stubGlobal("indexedDB", new IDBFactory());
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const editor = screen.getByTestId("composer-editor");
      fireEvent.click(sendButton());
      pasteIntoBox("next words");
      pasteImage();
      attachToBox([
        new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
      ]);
      await screen.findByLabelText("Attached file report.pdf");
      await waitFor(() =>
        expect(boxContent()).toContain('"type":"imageAttachment"'),
      );
      await listAnswers(queryClient, boxRow({ state: "resuming" }));

      const send = Object.values(
        usePendingSandboxSendStore.getState().sends,
      )[0];
      act(() => {
        useStagedSandboxStore
          .getState()
          .report(pendingSendSurfaceKey(send.id), {
            failure: { kind: "unavailable" },
          });
      });
      await listAnswers(queryClient, boxRow({ state: "suspended" }));

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(chatDraftPlainText()).toContain("next words");
      expect(boxContent()).toContain('"type":"imageAttachment"');
      expect(screen.getByLabelText("Attached file report.pdf")).toBeTruthy();
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
      fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        "Your last message is still waiting. See its line in the chat.",
      );
      const content = boxContent();

      fireEvent.click(await screen.findByRole("button", { name: /^Cancel/ }));

      await waitFor(() =>
        expect(sendButton().getAttribute("aria-disabled")).not.toBe("true"),
      );
      expect(boxContent()).toBe(content);
      expect(JSON.stringify(useLandingDraftStore.getState().drafts)).toContain(
        "pending message",
      );
    });
  });
});
