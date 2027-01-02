/**
 * Shared mocks, harness state and helpers for the `chat-tile*.test.tsx` suites
 * split from `chat-tile.test.tsx`. Import this module first so its mocks
 * register before anything loads `ChatTile`.
 */
// First, so that it takes the mocked `useHostBinding` below: loaded from inside
// the runtime's own mock, through the runtime provider, it would get the real one.
import "@/hooks/use-write-press";
import { resetPendingHydrationRestoreForTesting } from "@/stores/chats/chat-tab-pending-hydration-restore";
import { resetReadingPositionServiceForTests } from "@/lib/reading-position";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { toast } from "sonner";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { EnvironmentHostRead } from "@/hooks/environment/use-environment-host-read-query";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { chatPlacementAuthority } from "@/lib/chats/chat-open-expectations";
import {
  NegotiatingChatClient,
  type WireOpen,
} from "@/lib/registries/__tests__/negotiating-chat-wire";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatStreamPrewarm } from "@/components/epic-canvas/chat-stream-prewarm";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import type { ComponentProps, ReactNode } from "react";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { AuthService } from "@/lib/auth/auth-service";
import type { SignInEras } from "@/lib/auth/sign-in-moves";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxCreateRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { stubImmediateImage } from "@/__tests__/immediate-avatar-image";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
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
import {
  ChatTile,
  ChatTileSessionView,
} from "@/components/epic-canvas/renderers/chat-tile";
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
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { noteChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createReconnectOwner } from "@/hooks/chats/reconnect-send-owner";
import { TestEpicSessionWrapper } from "./test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "./test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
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
  ChatRoleFact,
  ChatRunSettings,
  ChatRunStatus,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type {
  WorktreeBinding,
  WorktreeFolderIntent,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { ChatMessageDeliveryV142 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/senders";
import type { ChatRecordSummaryV18 } from "@traycer/protocol/host/epic/chat-records";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { resetFocusedComposerControlsForTests } from "@/lib/commands/composer-controls-registry";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatSubscribeV18 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  buildIncompatibleReason,
  deriveUpgradeGuidance,
  missingMethodDetail,
} from "@traycer/protocol/framework/compat-helpers";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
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
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { readMountedChatTileBinding } from "@/lib/chats/chat-tile-surface-owner";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import type { TaskSandboxScope } from "@/lib/sandboxes/task-sandbox-scope";

interface SenderTestPerson {
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export const teamDirectoryPeople = new Map<string, SenderTestPerson>();

function resolveTeamDirectoryPerson(userId: string): SenderTestPerson | null {
  return teamDirectoryPeople.get(userId) ?? null;
}

interface ForkCreateRequest {
  readonly parentId: string | null;
  readonly forkSource: {
    readonly sourceChatId: string;
    readonly interviewBlockId: string | null;
    readonly carriedInterviews: "pending" | "settled" | null;
  };
}

const hoisted_loadingSurfaceTestState = vi.hoisted(() => ({
  unresolvedWorkspaceRenderCount: 0,
}));
export const loadingSurfaceTestState = hoisted_loadingSurfaceTestState;
const hoisted_workspaceSelectorTestState = vi.hoisted<{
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
export const workspaceSelectorTestState = hoisted_workspaceSelectorTestState;
const hoisted_workspaceRpcTestState = vi.hoisted(() => ({
  methods: [] as string[],
  calls: [] as Array<{
    readonly hostId: string;
    readonly method: string;
    readonly params: object | undefined;
  }>,
  answerProfileWrite: null as (() => Promise<{ updated: boolean }>) | null,
  /** How the host answers a settings write; `null` takes it at once. */
  answerSettingsWrite: null as (() => Promise<{ updated: boolean }>) | null,
  answerPutBlob: null as (() => Promise<{ ok: true }>) | null,
  /** How the host answers `drafts.findFiles`; `null` answers none missing. */
  answerFindFiles: null as
    | (() => Promise<{
        readonly missing: string[];
        readonly unread: string[];
      }>)
    | null,
  answerEnvironmentStatus: null as
    | (() => Promise<EnvironmentStatusResponseV11>)
    | null,
  settingsWrites: [] as Array<{
    readonly hostId: string;
    readonly chatId: string;
  }>,
  writtenRunSettings: [] as ChatRunSettings[],
  prestartSettings: [] as ChatRunSettings[],
}));
export const workspaceRpcTestState = hoisted_workspaceRpcTestState;
const hoisted_forkCreateTestState = vi.hoisted(() => ({
  mutate: vi.fn<(input: ForkCreateRequest, options: object) => void>(),
  reset: vi.fn<() => void>(),
}));
export const forkCreateTestState = hoisted_forkCreateTestState;
const hoisted_cloudChatListTestState = vi.hoisted(() => ({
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
export const cloudChatListTestState = hoisted_cloudChatListTestState;
/** Hosts the app has a session with, apart from the authority's computers. */
const hoisted_remoteSessionTestState = vi.hoisted(() => ({
  hostIds: new Set<string>(),
  listeners: new Set<() => void>(),
}));
export const remoteSessionTestState = hoisted_remoteSessionTestState;
const hoisted_poolChatRoutingTestState = vi.hoisted(() => ({
  wrapTile: null as ((content: ReactNode) => ReactNode) | null,
  authority: null as Pick<
    SelectionAuthorityFixture,
    "snapshot" | "fleetComputers" | "hasLiveTransport"
  > | null,
  sandboxSessionReady: false,
  enabled: false,
  namedHostClientsEnabled: false,
  directoryEnabled: false,
  directoryConcluded: false,
  directoryEntryHostId: null as string | null,
  /** The hosts a ready session is open to, beside the authority's own. */
  readySessions: new Set<string>(),
}));
export const poolChatRoutingTestState = hoisted_poolChatRoutingTestState;
const hoisted_poolDirectoryListeners = vi.hoisted(() => new Set<() => void>());
export const poolDirectoryListeners = hoisted_poolDirectoryListeners;
const hoisted_poolComposerActionsTestState = vi.hoisted(() => {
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
      getRequestContextProvider: (() => ({
        onChange: () => () => undefined,
        onBearerRotated: () => () => undefined,
        onSessionVerified: () => () => undefined,
      })) satisfies SignInEras["getRequestContextProvider"],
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
export const poolComposerActionsTestState =
  hoisted_poolComposerActionsTestState;
const hoisted_nextConversationCreateTestState = vi.hoisted(() => ({
  useRealMutation: false,
  reply: null as Promise<{
    chatId: string;
    initialTurnStarted: boolean;
  }> | null,
  calls: [] as Array<{
    readonly hostId: string;
    readonly input: unknown;
  }>,
}));
export const nextConversationCreateTestState =
  hoisted_nextConversationCreateTestState;
const hoisted_chatLocateTestState = vi.hoisted(() => ({
  requests: [] as Array<{
    readonly hostId: string;
    readonly target: RequestOfMethod<
      HostRpcRegistry,
      "chat.locateRow"
    >["target"];
    readonly respond: (ordinal: number) => Promise<void>;
  }>,
}));
export const chatLocateTestState = hoisted_chatLocateTestState;

/**
 * The queue dock's own cases run in a chat that is not drawn as a bot's or a
 * thread's conversation (a chat of another kind, or a bot's in the Detailed
 * view), where a person's queued message stays a row in the dock. The
 * conversation view draws it as a sent message in the transcript instead (the
 * cases that say so use the real answer).
 */
const hoisted_dockChat = vi.hoisted(() => ({ forced: false }));
export const dockChat = hoisted_dockChat;

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));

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
const hoisted_harnessCatalogTestState = vi.hoisted<{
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
export const harnessCatalogTestState = hoisted_harnessCatalogTestState;
// The one host this suite runs on. The mocked binding/directory, the tile
// fixtures, and the per-host run-settings buckets all key off it, so they
// cannot drift apart into a fixture that tests a host the tile never sees.
export const HOST_ID = "host-test";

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

const hoisted_assistant = vi.hoisted(() => ({ task: false }));
export const assistant = hoisted_assistant;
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
    if (nextConversationCreateTestState.reply !== null)
      return nextConversationCreateTestState.reply;
    return Promise.resolve({
      chatId: params?.chatId,
      initialTurnStarted: true,
    });
  }
  if (method === "environment.status")
    return (
      workspaceRpcTestState.answerEnvironmentStatus?.() ??
      new Promise<never>(() => {})
    );
  return answerChatWrite(hostId, method, params);
}

function answerChatWrite(
  hostId: string,
  method: string,
  params: HostRequestParams | undefined,
) {
  if (
    method === "epic.updateChatProfile" &&
    workspaceRpcTestState.answerProfileWrite !== null
  )
    return workspaceRpcTestState.answerProfileWrite();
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
  if (method === "epic.readChatAttachment")
    return requestFromHost(hostId, method, params);
  if (method === "epic.createChat")
    return requestFromHost(hostId, method, params);
  if (method === "drafts.findFiles")
    return (
      workspaceRpcTestState.answerFindFiles?.() ??
      Promise.resolve({ missing: [], unread: [] })
    );
  if (method !== "drafts.putBlob")
    return Promise.reject(new Error(`${method} is not answered here`));
  void requestFromHost(hostId, method, params);
  return (
    workspaceRpcTestState.answerPutBlob?.() ?? Promise.resolve({ ok: true })
  );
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
    if (
      method === "environment.status" &&
      workspaceRpcTestState.answerEnvironmentStatus
    )
      return workspaceRpcTestState.answerEnvironmentStatus();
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
  ) => Promise<ChatLocateRowResponse | EnvironmentStatusResponseV11>;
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
export const MOCK_HOST_ENTRY = {
  hostId: HOST_ID,
  label: "Test host",
  kind: "local" as const,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  streamUrl: "ws://127.0.0.1:1/stream",
  version: null,
  transportDialability: "dialable" as const,
};
export function readAuthorityDirectoryEntry(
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

export const MOCK_HOST_DIRECTORY = {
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

export function publishPoolDirectoryChange(): void {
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
const hoisted_taskSandboxTestState = vi.hoisted(
  (): {
    task: TaskSandboxHost | null;
    sandboxes: SandboxSummary[] | null;
    personalEnvironmentId: string | null;
    useRealSandboxList: boolean;
  } => ({
    task: null,
    sandboxes: null,
    personalEnvironmentId: null,
    useRealSandboxList: false,
  }),
);
export const taskSandboxTestState = hoisted_taskSandboxTestState;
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
      return sandboxes === null || taskSandboxTestState.useRealSandboxList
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
const hoisted_setupAsk = vi.hoisted(() => ({
  answer: undefined as boolean | Promise<boolean> | undefined,
}));
export const setupAsk = hoisted_setupAsk;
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

export const PERSONAL_SANDBOX_ENVIRONMENT = "env-personal";

const hoisted_directoryListTestState = vi.hoisted(() => ({
  entries: null as readonly HostDirectoryEntry[] | null,
}));
export const directoryListTestState = hoisted_directoryListTestState;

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
const hoisted_environmentHostReadTestState = vi.hoisted<{
  override: EnvironmentHostRead | null;
}>(() => ({ override: null }));
export const environmentHostReadTestState =
  hoisted_environmentHostReadTestState;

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

// Whose sandboxes and computers the task takes; `null` leaves the real read of
// its access list, which this host does not answer.
const hoisted_taskScopeTestState = vi.hoisted(() => ({
  scope: null as TaskSandboxScope | null,
}));
export const taskScopeTestState = hoisted_taskScopeTestState;
vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-scope")
    >();
  return {
    ...actual,
    useTaskSandboxScope: (epicId: string | null) => {
      const real = actual.useTaskSandboxScope(epicId);
      return taskScopeTestState.scope ?? real;
    },
  };
});

// The teams in the viewer's list of environments, and whether a read of the
// list is under way; `null` teams leaves the list unread unless the viewer's
// own environment is named.
const hoisted_teamListTestState = vi.hoisted(() => ({
  teamIds: null as ReadonlyArray<string> | null,
  fetchStatus: "idle" as "idle" | "fetching",
  revision: 0,
  listeners: new Set<() => void>(),
}));
export const teamListTestState = hoisted_teamListTestState;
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
const hoisted_hostBindingsTestState = vi.hoisted(() => ({
  byHostId: null as ReadonlyMap<string, EnvironmentHostBinding> | null,
}));
export const hostBindingsTestState = hoisted_hostBindingsTestState;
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
const hoisted_sandboxCatalogueTestState = vi.hoisted(() => ({
  catalogue: null as SandboxCatalogue | null,
}));
export const sandboxCatalogueTestState = hoisted_sandboxCatalogueTestState;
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
const hoisted_trustedMarkupSpy = vi.hoisted(() => ({ calls: 0 }));
export const trustedMarkupSpy = hoisted_trustedMarkupSpy;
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
const hoisted_pendingTodoIconSpy = vi.hoisted(() => ({ renders: 0 }));
export const pendingTodoIconSpy = hoisted_pendingTodoIconSpy;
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
const hoisted_writePressTestState = vi.hoisted(() => ({ takesSignIn: false }));
export const writePressTestState = hoisted_writePressTestState;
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
const hoisted_viewport = vi.hoisted(() => ({ mobile: false }));
export const viewport = hoisted_viewport;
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
  // One answer for good, as a loaded list is.
  const answer = {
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
  };
  const served = () => answer;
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
const hoisted_composerProvidersTestState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    providers: null as ReadonlyArray<ProviderCliState> | null,
    traycerProfileScope: undefined as "personal-and-seats" | undefined,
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
export const composerProvidersTestState = hoisted_composerProvidersTestState;
const hoisted_draftImageResolverTestState = vi.hoisted(() => ({
  hash: null as string | null,
  pending: null as Promise<ImageBytes | null> | null,
  bytes: null as ImageBytes | null,
  calls: [] as string[],
}));
export const draftImageResolverTestState = hoisted_draftImageResolverTestState;
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-providers-list-query")
      >();
    const { useMemo, useSyncExternalStore } = await import("react");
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
          data: {
            providers,
            traycerProfileScope: composerProvidersTestState.traycerProfileScope,
          },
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
        // The same answer until a new list comes, as the query's own.
        const answer = useMemo(
          () => (providers === null ? null : { providers, removedProfiles }),
          [providers],
        );
        return answer ?? accounts;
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

export const EPIC_ID = "epic-chat-tile";
export const CHAT_TILE_TAB_ID = "tab-test";
export const THREAD_FORK_SURFACE = `chat-fork:${EPIC_ID}:${CHAT_TILE_TAB_ID}`;
export const NEXT_CONVERSATION_TAB_ID = "chat-tile-next-conversation-tab";
export const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: HOST_ID,
};
export interface ChatTileTestNode {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
  readonly ownerUserId: string;
}

/** These routing cases keep the task on a computer while its named chat owner is cold. */
export function mountColdNamedChatOwner(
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
export function advanceElapsedTimeWithListClock(): void {
  const origin = Date.now();
  const elapsed = vi
    .spyOn(performance, "now")
    .mockImplementation(() => Date.now() - origin);
  onTestFinished(() => {
    elapsed.mockRestore();
  });
}

export function startChatTileLossAuthority(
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

export function mountReadyNamedChatOwnerWithPool(): SelectionAuthorityFixture {
  const authority = mountTestSelectionAuthority({
    hosts: [fleetHost(HOST_ID, "remote")],
    readyComputers: [HOST_ID],
    pool: "ready",
  });
  poolChatRoutingTestState.authority = authority;
  return authority;
}

export function mountConnectingChatOwner(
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

export function loseComputerAndMoveTaskToPool(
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
export function chatDraftPlainText(): string {
  const content =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content;
  return content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

export const CHAT_ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };
export const RESTING_COPY_SANDBOX = {
  kind: "resting" as const,
  sandbox: sandboxSummaryFixture({
    id: "sbx-resting-copy",
    hostId: "owner-sandbox-host",
    state: "stopped",
    displayName: "resting-copy",
  }),
  configuration: { kind: "personal" as const },
};
export const QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Queued prompt" }],
    },
  ],
};
export const SECOND_QUEUED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Second queued prompt" }],
    },
  ],
};
export const PENDING_DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "pending message" }],
    },
  ],
};
export const MOBILE_SEND_IMAGE_HASH = "f".repeat(64);
export const MOBILE_SEND_IMAGE_DRAFT: JsonContent = {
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
export const QUEUED_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "queued-model",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
export const UPDATED_QUEUE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-live",
  permissionMode: "full_access",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
export const INITIAL_HANDOFF_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Initial landing prompt" }],
    },
  ],
};
export const INITIAL_HANDOFF_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-handoff",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
export const LATE_LINE =
  "Auto isn’t on yet. This chat may still run with Full access.";
export const SESSION_SETTINGS: ChatRunSettings = {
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
export const AUTO_SESSION_SETTINGS: ChatRunSettings = {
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
  client(): ChatStreamClientHandle;
  usePersonWriteFrames(): void;
  streamCreations(): number;
  resnapshotRequests(): number;
  callbacks(): ChatStreamCallbacks;
  callbacksAt(index: number): ChatStreamCallbacks;
  teardown(): void;
}

export const harness = createEpicSessionTestHarness(EPIC_ID);
export const chatHarness = createChatHarness();

export const SEED: EpicHarnessSeed = {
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
  let activeClient: ChatStreamClientHandle | null = null;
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
        activeClient = client;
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
    client: () => {
      if (!activeClient) throw new Error("missing chat client");
      return activeClient;
    },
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
      activeClient = null;
      callbacksByStream.length = 0;
      streamCreations = 0;
    },
  };
}

export function emitChatSnapshot(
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

export function runStatusForActiveTurn(
  activeTurn: ChatActiveTurn | null,
): ChatRunStatus {
  if (activeTurn === null) return "idle";
  if (activeTurn.status === "stopping") return "stopping";
  return "running";
}

export function emitChatSnapshotWithMessages(input: {
  readonly callbacks: ChatStreamCallbacks;
  readonly chatId?: string;
  readonly chatParentId?: string | null;
  readonly chatRecordOwnerUserId?: string;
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
        userId: input.chatRecordOwnerUserId ?? "owner-1",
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
export async function expandDockSandboxes(): Promise<void> {
  fireEvent.click(
    within(await screen.findByTestId("sandboxes-panel")).getByRole("button", {
      expanded: false,
    }),
  );
}

/** Opens the transcript's line for the sandboxes its agent made to their tiles. */
export async function expandSandboxLine(): Promise<void> {
  onTestFinished(() =>
    useToolOpenStore.getState().reset(CHAT_ARTIFACT.instanceId),
  );
  fireEvent.click(
    within(await screen.findByTestId("sandbox-group-card")).getByRole("button"),
  );
}

export function testWorktreeBinding(): WorktreeBinding {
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

export function userSenderMessage(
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

export function collaboratorResponse(
  displayName: string,
  avatarUrl: string,
): ListEpicCollaboratorsResponse {
  return collaboratorResponseFor("sender-collaborator", displayName, avatarUrl);
}

export function collaboratorResponseFor(
  userId: string,
  displayName: string,
  avatarUrl: string,
): ListEpicCollaboratorsResponse {
  return {
    collaborators: [collaboratorEntry(userId, { displayName, avatarUrl })],
    collaboratorsAvailable: true,
  };
}

export function publishCollaboratorQueryError(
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

export async function renderChatTileWithAccountACollaborator(): Promise<QueryClient> {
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

export function chatStarterRecord(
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

export function installHostDirectory(
  rows: ReadonlyArray<HostDirectoryEntry>,
): void {
  const byId = new Map(rows.map((row) => [row.hostId, row]));
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => byId.get(hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

export function publishChatStarter(starterUserId: string | null): void {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  act(() => {
    handle.store
      .getState()
      .applyChatRecords([chatStarterRecord(starterUserId)], null);
  });
}

export function hostUserMessage(): Message {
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

export function poolWindowedSnapshot(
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

export function sentOpenMessage(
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

export function expectMountedChatTileHandle(
  instanceId: string,
  handle: ChatSessionStoreHandle | undefined,
): void {
  expect(readMountedChatTileBinding(instanceId)?.handle).toBe(handle);
}

export function poolSkeletonChunk(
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

export function poolLocatedAssistantMessage(): OpenMessage {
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

export function poolLocatedSentMessageAssistant(): OpenMessage {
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

export function poolIndexClose(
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

export function incompatibleChatSubscribeClose(): StreamCloseReason {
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

export const EDIT_IMAGE_HASH = "e".repeat(64);
export const EDIT_IMAGE_BYTES = 3 * 1024 * 1024;

/**
 * The fixture message, carrying one hash-only image the edit will inherit.
 *
 * Spelled out rather than spread over {@link hostUserMessage}: `Message` is a
 * union discriminated on `role`, and a spread-then-override object literal is
 * checked against the whole union at once, which resolves to the assistant
 * member and rejects `message`. The discriminant has to be written here.
 */
export function hostUserMessageWithImage(): Message {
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
export function measureFreeImageBytes(): number {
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
export const IMPORTED_SOURCE_PROVIDER = "opencode";

/**
 * The provenance session import writes as an imported chat's first event. It is
 * the only record of which provider the transcript came from - such a chat's own
 * `ChatRunSettings` stays null whenever the source listed no model at import
 * time, which is exactly when the composer has to fall back to something.
 */
export function chatImportedEvent(): ChatEvent {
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

export const DELIVERED_A2A_MESSAGE_ID = "message-delivered-a2a";

/**
 * The shape a communication-graph `gui_message` origin ref points at: an A2A
 * message delivered into the RECEIVING chat, which lands as a user row.
 */
export function deliveredA2aUserMessage(): Message {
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
export function harnessCatalogRow(overrides: {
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

export function modelCatalogRow(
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

export function codexModelWithRunOptions(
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

export function replaceCodexModels(
  models: GuiHarnessCatalogEntry["models"],
): void {
  harnessCatalogTestState.harnesses = harnessCatalogTestState.harnesses.map(
    (row) => (row.id === "codex" ? { ...row, models } : row),
  );
}

export function installResolvedToolbarCatalog(): void {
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
export function prepareShortChat(): void {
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

export function nextStepsAssistantMessage(): Message {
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
export function sendToPersonAssistantMessage(): Message {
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

export const SETUP_BUILD_LOG_BYTES = new TextEncoder().encode("npm ci\n");
export const SETUP_BUILD_LOG = {
  id: "setup-build-log",
  hash: "5e".repeat(32),
  fileName: "build-log.txt",
  mediaType: "text/plain",
  size: SETUP_BUILD_LOG_BYTES.length,
  uploadState: null,
};

/** A finished turn that proposed a sandbox setup. */
export function setupProposalAssistantMessage(): Message {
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

export const AGENT_PROSE = "Let me look at the repo before I answer.";

/** A finished turn whose only output is the agent's own prose. */
export function proseAssistantMessage(): Message {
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
export function foldedTurnRecord(
  messageId: string,
  timestamp: number,
): Message {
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

export const SUBAGENT_BLOCK_ID = "subagent-block-1";

/** An assistant turn holding one subagent card with a conversation of its own. */
export function subagentAssistantMessage(): Message {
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

export function runningBashAssistantMessage(): Message {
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

export function sandboxCreateAssistantMessage(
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

export function planAssistantMessage(): Message {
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
export function skillNextStepsAssistantMessage(): Message {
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

export function streamingInterviewAssistantMessage(): Message {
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

export function runningActiveTurn(): ChatActiveTurn {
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

export function stoppingActiveTurn(): ChatActiveTurn {
  return {
    ...runningActiveTurn(),
    status: "stopping",
  };
}

export function approvalState(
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

export function signedOutTerminalProvider(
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

export function installSignedOutCodexAccounts(): void {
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

export function signedInTerminalCodex(): ProviderCliState {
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

export async function pickSignedOutLocalCodexAccount(): Promise<void> {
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

export const BLANK_CHAT: HydratedChat = {
  settings: null,
  messages: [],
  queueItems: [],
};

/** Mounts the tile on a new session whose first snapshot is `chat`. */
export async function openHydratedChat(chat: HydratedChat) {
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
export function seedTypedDraft(): void {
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
export async function sendDraft(): Promise<ChatRunSettings> {
  const send = await screen.findByRole("button", { name: "Send" });
  await waitFor(() => expect(send).toHaveProperty("disabled", false));
  fireEvent.click(send);
  const frame = chatHarness.sent.find((sent) => sent.kind === "send");
  if (frame === undefined) throw new Error("expected send frame");
  return frame.settings;
}

export function renderChatTile() {
  return renderChatTileWithNode(CHAT_ARTIFACT);
}

export async function renderCloudOnlyThreadTile(input: {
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

export function installCompletePoolTaskWorker(): CapturedPoolTaskCallbacks[] {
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

export function mountColdPoolTask(): {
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

export function offerPersonalSandbox(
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

export async function completePoolTask(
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

export function poolTaskStatusSnapshot(authorityEpoch: string) {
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

export function poolTaskStateSnapshot(authorityEpoch: string) {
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

export function renderChatTileWithNode(node: {
  readonly id: string;
  readonly instanceId: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
  readonly ownerUserId?: string;
}) {
  return renderChatTileWithOptions(node, CHAT_ARTIFACT.hostId, false);
}

export function renderChatTileWithOptions(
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

export function renderSwitchableChatTile() {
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

export function chatTileTestTree(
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
        {options.probeTabHost ? <supportComponents.TabHostIdProbe /> : null}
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

export function chatTileLocatePairTree(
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

/** Where a session view reads its chat, and where the chat lives. */
interface SessionViewHosts {
  readonly tabHostId: string;
  /** Named apart from the tab's host by a published copy. */
  readonly ownerHostId: string | undefined;
}

export const READ_ON_ITS_HOST: SessionViewHosts = {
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

export function renderRestingCopy(
  handle: ChatSessionStoreHandle,
  hosts: SessionViewHosts,
) {
  return render(restingCopyTestTree(handle, hosts));
}

/** Settles `handle` as a resting copy and returns that copy's tile. */
export function restingCopyTestTree(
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
export function renderServedAtRest(handle: ChatSessionStoreHandle) {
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

export function chatTileProviders(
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
      <supportComponents.AuthorityChatTileDirectory>
        {content}
      </supportComponents.AuthorityChatTileDirectory>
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
                    {poolChatRoutingTestState.wrapTile?.(
                      contentWithTestDirectory,
                    ) ?? contentWithTestDirectory}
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

export async function waitForChatTileLoaded(): Promise<void> {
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
export function expectPressSays(
  button: HTMLButtonElement,
  reason: string,
): void {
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
export async function chooseOwnMessageAction(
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

export function getButtonByAriaLabel(label: string): HTMLButtonElement {
  const button = queryButtonByAriaLabel(label);
  if (button === null) {
    throw new Error(`Expected a button labelled ${label}`);
  }
  return button;
}

export function queryButtonByAriaLabel(
  label: string,
): HTMLButtonElement | null {
  const button = document.querySelector(`button[aria-label="${label}"]`);
  if (button === null) return null;
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${label} to resolve to a button`);
  }
  return button;
}

export function pasteInlineEditText(text: string): void {
  fireEvent.paste(screen.getByRole("textbox", { name: "Edit message" }), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

export function getButtonContainingText(text: string): HTMLButtonElement {
  const button = screen.getByText(text).closest("button");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${text} to be inside a button`);
  }
  return button;
}

export function toastTexts(): string[] {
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
export function getComposerToolbarLeftGroup(): HTMLElement {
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

export function registerWaitingChatHandoff(): void {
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

export function streamingAssistantMessage(): Message {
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

export function deliverBlockEvent(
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

export function expectPoolActionsAbsent(): void {
  expect(screen.queryByRole("button", { name: "Start a sandbox" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Connect a computer" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Host: none selected" }),
  ).toBeNull();
}

export function installChatTileSuiteHooks(): void {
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
    poolChatRoutingTestState.wrapTile = null;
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
    nextConversationCreateTestState.reply = null;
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
    composerProvidersTestState.traycerProfileScope = undefined;
    draftImageResolverTestState.hash = null;
    draftImageResolverTestState.pending = null;
    draftImageResolverTestState.bytes = null;
    draftImageResolverTestState.calls.length = 0;
    resetNegotiatedManifests();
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
    useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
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
    taskScopeTestState.scope = null;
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
}

/**
 * The viewer's own chat on a team sandbox, its server copy read while a
 * pool session serves it.
 */
export async function mountTeamChatOverSandbox(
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

export async function mountOwnTeamChatOverSandbox(row: SandboxSummary) {
  teamListTestState.teamIds = ["env_team"];
  const mounted = await mountTeamChatOverSandbox(row, "owner-1");
  await waitFor(() => {
    const button = screen.getByRole("button", { name: "Send" });
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
  });
  return mounted;
}

export function installPoolChatWire(minor: number): WireOpen[] {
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

export type TeamHostState = "away" | "connecting" | "running";

/**
 * The team sandbox at `HOST_ID`: asleep, awake with no session yet, or
 * running with one. The pool is reachable in every state.
 */
export function setTeamHost(state: TeamHostState): void {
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

export function mountedPoolWire(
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

export function mountPoolWire(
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
          <supportComponents.MountedPoolCanvasTile tabId={prewarmTabId} />
        )}
        {siblingTabId === null ? null : (
          <supportComponents.MountedPoolCanvasTile tabId={siblingTabId} />
        )}
      </>,
      HOST_ID,
    ),
  );
  return { opened, view, authority, queryClient };
}

export function placeFreshPoolTile(tabId: string, ownerUserId: string) {
  return placePoolTile(tabId, ownerUserId, null);
}

export function placePoolTile(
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
  if (paneId === null || paneId === undefined) throw new Error("missing pane");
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

export const queuedBeforeFirstTurn: ChatQueuedItem = {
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

export const otherTabWaiting =
  "Your messages in another tab are still waiting to send.";

export async function claimWaitingMessageInAnotherTab(): Promise<() => void> {
  const sibling = createReconnectOwner();
  onTestFinished(() => sibling.release());
  expect(sibling.claim({ userId: "owner-1", ...CHAT_ADDRESS })).toBe(true);
  await expect(sibling.ready()).resolves.toBe(true);
  return sibling.release;
}

export function expectNoticeUntilRelease(release: () => void): void {
  const notice = screen.getByText(otherTabWaiting);
  expect(notice.closest("[data-chat-composer]")).not.toBeNull();
  act(release);
  expect(screen.queryByText(otherTabWaiting)).toBeNull();
}

/** What the tab's computer says about installing the chat's Claude Code. */
export function publishClaudeInstall(pack: ProviderManagedInstallState): void {
  act(() =>
    composerProvidersTestState.publish([providerRow("claude-code", pack)]),
  );
}

export function pasteComputerDraft(words: string) {
  fireEvent.paste(screen.getByTestId("composer-editor"), {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? words : ""),
    },
  });
}

export function openChatBeforeComputerLoss(pool: boolean) {
  return openChatOnComputer(pool, "remote", pool, "owner-1");
}

export async function openChatOnComputer(
  pool: boolean,
  owner: "remote" | "local",
  directoryEnabled: boolean,
  chatOwner: string,
) {
  const opened = mountChatOnComputer(pool, owner, directoryEnabled, chatOwner);
  await advanceLegendListTime(0);
  await opened.content("Computer copy", true);
  pasteComputerDraft("kept words");
  return opened;
}

export function mountChatOnComputer(
  pool: boolean,
  owner: "remote" | "local",
  directoryEnabled: boolean,
  chatOwner: string,
) {
  poolChatRoutingTestState.enabled = pool;
  poolChatRoutingTestState.directoryEnabled = directoryEnabled;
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
    accountId: "owner-1",
    localHostId: owner === "local" ? HOST_ID : null,
    readyComputers: [HOST_ID],
    authenticatedSessions: true,
    pool: "ready",
  });
  poolChatRoutingTestState.authority = authority;
  const view = renderChatTileWithNode({
    ...CHAT_ARTIFACT,
    ownerUserId: chatOwner,
  });
  const snapshot = (messageText: string, canAct: boolean) => {
    act(() => {
      const callbacks = chatHarness.callbacks();

      const frame = poolWindowedSnapshot({
        ownerUserId: chatOwner,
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
  };
  const content = async (messageText: string, canAct: boolean) => {
    act(() =>
      chatHarness.callbacks().onConnectionStatus("open", null, null, null),
    );
    snapshot(messageText, canAct);
    await settleLegendList();
  };
  return { authority, content, view, snapshot };
}

export function closeComputerStream(
  owner: ChatStreamCallbacks,
  code:
    | "CHAT_NOT_VISIBLE"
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

export function openOwnedComputer(pool: boolean) {
  const auth = poolComposerActionsTestState.auth;
  const provider = auth.getRequestContextProvider();
  const current = vi
    .spyOn(auth, "getRequestContextProvider")
    .mockImplementation(() => ({
      ...provider,
      current: () => ({ identity: { userId: "owner-1" } }),
    }));
  onTestFinished(() => current.mockRestore());
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  return openChatOnComputer(pool, "remote", true, "owner-1");
}

export async function parkOnComputer(continuity: "held" | null, pool: boolean) {
  const chat = await openOwnedComputer(pool);
  act(() =>
    chatHarness
      .callbacks()
      .onConnectionStatus("reconnecting", null, null, continuity),
  );
  await advanceLegendListTime(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await advanceLegendListTime(0);
  expect(screen.getByText("Sends when reconnected")).toBeTruthy();
  return chat;
}

export function stageChatWorktreeDraft(worktreePath: string): void {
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

export function runningShellOnProject(): ManagedCommand {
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

const supportComponents = {
  TabHostIdProbe: () => {
    return <output data-testid="bound-tab-host-id">{useTabHostId()}</output>;
  },
  AuthorityChatTileDirectory: (props: { readonly children: ReactNode }) => {
    const leases = useSelectionAuthorityStore((state) => state.leases);
    const entries = leases
      .map((lease) => readAuthorityDirectoryEntry(lease.hostId))
      .filter((entry) => entry !== null);
    return (
      <HostDirectoryReadingContext value={{ entries, loading: false }}>
        {props.children}
      </HostDirectoryReadingContext>
    );
  },
  MountedPoolCanvasTile: (props: { readonly tabId: string }) => {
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
  },
};

export function renderMountedPoolCanvasTile(tabId: string): ReactNode {
  return <supportComponents.MountedPoolCanvasTile tabId={tabId} />;
}
