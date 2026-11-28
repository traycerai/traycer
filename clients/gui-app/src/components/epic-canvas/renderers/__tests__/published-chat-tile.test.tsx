import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutQueryClient,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ComponentProps, ReactNode } from "react";
import type { CloudChatRead } from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import * as cloudChatReader from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import { InMemoryChatPartCache } from "@traycer-clients/shared/cloud-chat/part-cache";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import type { JsonObject } from "@traycer/protocol/persistence/chat-sync/json";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  DEFAULT_PUBLISH,
  FIRST_COHORT,
  IDENTITY,
  SECOND_COHORT,
  publishCloudChat,
  recordingPort,
  servingBehaviour,
  type PublishedCloudChat,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import type { ChatReplicaReadResponse } from "@traycer/protocol/host/epic/chat-replica-read";
import type {
  CloudChatIdentity,
  CloudChatSummary,
  ReadCloudChatPartRequest,
  ResolveCloudChatHeadResponse,
} from "@traycer/protocol/host/epic/cloud-chat";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EnvironmentHostRecordV12,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  chatSubscribeV17,
  chatSubscribeV18,
} from "@traycer/protocol/host/agent/gui/contracts";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  HostDirectoryEntry,
  PoolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  isPoolHostDirectoryEntry,
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type SelectionAuthoritySnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { CONFIRMED_DEATH_REFUSAL_STREAK } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordingRefusedHost } from "@/lib/host/refused-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  HostUnavailability,
  RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  mountTeamPage,
  mountTeamPageOnPoolBuild,
  personalPoolSource,
  requireTeamHostBinding,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  UNNAMED_HOST_LABEL,
  type HostReachabilityHostKind,
} from "@/hooks/agent/use-host-reachability";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  chatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { unsupportedHostMethodError } from "@traycer/protocol/host-transport/remote/unavailable-method-degrade";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { readReadyDurablePoolHandshake } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import * as durablePoolTransport from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import * as poolReadiness from "@traycer-clients/shared/host-transport/remote";
import {
  mountPoolSessionFixture,
  mountReadyRemoteSession,
  type ReadyPoolSessionFixture,
} from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import {
  composeCloudChatTranscriptState,
  type CloudChatTranscriptState,
} from "@/lib/chats/cloud-chat-transcript-state";
import { clearChatPartCache } from "@/lib/chats/cloud-chat-part-cache";
import type { ChatDeadTileBannerReason } from "@/components/epic-canvas/renderers/dead-tile-banner";
import type {
  ChatSessionStoreHandle,
  ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import { PublishedChatTile } from "@/components/epic-canvas/renderers/published-chat-tile";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  __setChatStreamClientFactoryForTests,
  __getChatSessionRegistryForTests,
} from "@/lib/registries/chat-session-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import {
  EpicSidebarCloudChatRow,
  type CloudChatRowExpansion,
} from "@/components/epic-canvas/sidebar/epic-sidebar-cloud-chat-row";
import { TaskHostsViewContext } from "@/hooks/sandboxes/use-chat-sandbox-row-line";
import type { UnifiedCloudChatEntry } from "@/lib/chats/unified-chat-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// A narrow stand-in for `UseQueryResult`, not the real thing: the tile only
// ever reads `.data` and `.isPending` off this query, and hand-building a
// whole `UseQueryResult` (twenty-odd required fields, most meaningless for a
// synchronous mock) would buy nothing but cast noise. Same convention as
// `use-epic-collaborators-query.test.tsx`'s `MockQueryResult` - mock at the
// hook boundary with only the fields the component under test actually uses.
interface MockReplicaQueryResult {
  readonly data: ChatReplicaReadResponse | undefined;
  readonly isPending: boolean;
  /** Absent on the happy paths, like the real result's `false`. */
  readonly isError?: boolean;
  readonly error?: HostRpcError;
}

interface MockHostReachability {
  readonly status: "reachable" | "unreachable";
  readonly hostLabel: string;
  /** Only the offline-owner recovery cases read these two. */
  readonly unavailability?: HostUnavailability | null;
  readonly hostKind?: HostReachabilityHostKind;
}

/**
 * The props the tile handed `ChatDeadTileBannerContainer`, per mount. The
 * container's own hook wiring (clone offer, owner lookup) is `chat-tile`'s
 * unit; what THIS suite owns is which props the copy's tile threads into it -
 * in particular that the ref's `ownerUserId` rides along instead of being
 * re-resolved from the cloud list.
 */
interface DeadTileBannerContainerProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly hostLabel: string | null;
  readonly reason: ChatDeadTileBannerReason;
  readonly showsPublishedCopy: boolean;
  readonly testId: string;
  readonly sourceOwnerUserId?: string;
}

const deadTileBannerContainerProps: DeadTileBannerContainerProps[] = [];

/**
 * Every `ChatTileSessionView` render, recording the `handle` prop it
 * received - the head-keyed refresh suite's whole assertion is that a LATER
 * ready state hands the same `handle` object back rather than a fresh one.
 */
interface ChatTileSessionViewProps {
  readonly cloudChat: CloudChatSummary | undefined;
  readonly readOnlyNotice: string | null;
  readonly restingSandbox?: ChatSandboxState;
  readonly handle: ChatSessionStoreHandle;
}
const chatTileSessionViewCalls: ChatTileSessionViewProps[] = [];

// Chat subscriptions use the recording factory below; this host-stream hook is
// ancillary and would acquire a second pool session with a different identity.
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      createPoolHostTransport: () => null,
    };
  },
);

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...actual,
  };
});

const mockUseCloudChatTranscript = vi.fn<() => CloudChatTranscriptState>();
const transcriptQueryTestState = vi.hoisted<{
  identities: CloudChatIdentity[];
  useRealCloudTranscript: boolean;
  useRealChatSessionView: boolean;
  defaultTabHostId: string;
}>(() => ({
  identities: [],
  useRealCloudTranscript: false,
  useRealChatSessionView: false,
  defaultTabHostId: "host-1",
}));
let cloudResolverFixture: PublishedCloudChat | null = null;
let cloudResolverOwnerUserId: string | null = null;
interface DeferredCloudChatHead {
  readonly promise: Promise<ResolveCloudChatHeadResponse>;
  readonly resolve: (response: ResolveCloudChatHeadResponse) => void;
}
let cloudResolverDeferred: DeferredCloudChatHead | null = null;
const cloudResolverRequests: CloudChatIdentity[] = [];
const cloudPartRequests: ReadCloudChatPartRequest[] = [];
let cloudReadUnsupportedMethod:
  | "epic.resolveCloudChatHead"
  | "epic.readCloudChatPart"
  | null = null;
const mockUseChatReplicaRead =
  vi.fn<(args: { readonly enabled: boolean }) => MockReplicaQueryResult>();
const mockUseHostReachability =
  vi.fn<(hostId: string) => MockHostReachability>();

function createDeferredCloudChatHead(): DeferredCloudChatHead {
  let resolvePromise: (response: ResolveCloudChatHeadResponse) => void = () => {
    throw new Error("cloud chat head promise has not been initialized");
  };
  const promise = new Promise<ResolveCloudChatHeadResponse>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: resolvePromise,
  };
}

// The two facts a chat's owner is told apart by: whether the build has a server
// pool (the team environment list exists at all) and what that list answers.
// The list query is stubbed at its own seam so the REAL ownership hook, the
// REAL directory-row read and the REAL lock sentences are what the footer
// cases exercise.
const environments = vi.hoisted(
  (): { pool: boolean; list: EnvironmentListResponse | undefined } => ({
    pool: false,
    list: undefined,
  }),
);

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
        environments.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: environments.list,
    error: null,
    isError: false,
    refetch: () => Promise.resolve({ data: environments.list, error: null }),
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => {
    const host = runnerHostState.current;
    if (host === null) throw new Error("test runner host not configured");
    return host;
  },
  useRunnerHostOrNull: () => runnerHostState.current,
}));
vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/browser-sessions-provider")
      >();
    return {
      ...actual,
      BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
        props.children,
      BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
        props.children,
      BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
        props.children,
    };
  },
);
// The REAL host client over a recording messenger, so the owner recovery read
// travels through the real `useHostQuery`, readiness gate and named requester.
const runtime = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    messenger: MockHostMessenger<HostRpcRegistry> | null;
  } => ({ client: null, messenger: null }),
);
const runnerHostState = vi.hoisted((): { current: IRunnerHost | null } => ({
  current: null,
}));

function runtimeClient(): HostClient<HostRpcRegistry> {
  if (runtime.client === null) {
    throw new Error("test host client not configured");
  }
  return runtime.client;
}

const collaboratorList = vi.hoisted((): { entries: CollaboratorEntry[] } => ({
  entries: [],
}));
const appHost = vi.hoisted(
  (): { hostsByEnvironmentId: Map<string, EnvironmentHostRecordV12[]> } => ({
    hostsByEnvironmentId: new Map(),
  }),
);
// Narrow seam: the named requester over the real `HostClient`, so the REAL
// `useHostQuery`, readiness gate and transport path run for the owner read.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  const { useMemo } = await import("react");
  // Memoized on [binding, hostId] like production, so one runtime client
  // yields one requester across renders.
  function useHostClientForHostId(hostId: string): HostClient<HostRpcRegistry> {
    const binding = runtimeClient();
    return useMemo(
      () => binding.createRequesterForHostId(hostId),
      [binding, hostId],
    );
  }
  return { ...actual, useHostClientForHostId };
});

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () =>
    runtimeClient().createRequesterForHostId(useTabHostId()),
}));
vi.mock(
  "@/components/epic-canvas/hooks/use-tab-host-id",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
      >();
    const { useContext } = await import("react");
    return {
      ...actual,
      useTabHostId: () =>
        useContext(actual.TabHostContext) ??
        transcriptQueryTestState.defaultTabHostId,
    };
  },
);
// A case that hands in a directory runs the REAL reachability hook over it;
// every other case answers from `mockUseHostReachability`.
const realDirectory = vi.hoisted(
  (): { entries: HostDirectoryEntry[] | null } => ({ entries: null }),
);
vi.mock(
  "@/hooks/host/use-host-directory-list-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-host-directory-list-query")
      >();
    const useHostDirectoryList = () => {
      const real = actual.useHostDirectoryList();
      return realDirectory.entries === null
        ? real
        : {
            ...real,
            data: realDirectory.entries,
            fetchStatus: "idle" as const,
          };
    };
    // The reachability hook reads the directory through
    // `useHostDirectoryReading`, which calls `useHostDirectoryListQuery`, so
    // the handed-in directory must answer both exports.
    return {
      ...actual,
      useHostDirectoryList,
      useHostDirectoryListQuery: useHostDirectoryList,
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
    useHostReachability: (hostId: string) => {
      const real = actual.useHostReachability(hostId);
      return realDirectory.entries === null
        ? mockUseHostReachability(hostId)
        : real;
    },
  };
});
// The chat's sandbox state and the viewer's epic role, stubbed at their own
// seams: both hooks have their own suites, and this one is about the tile's
// wiring of what they answer. With `sources` set, the REAL state hook runs
// instead, over these stand-ins for the task's hosts, the viewer's sandbox
// list and the directory row: the cases where what the tile shows depends on
// how the hook reads a sandbox it cannot place yet.
const sandboxSurface = vi.hoisted(
  (): {
    state: ChatSandboxState;
    sources: {
      taskHosts: TaskHostsView;
      /** `null`: the list read failed, or is disabled, with nothing cached. */
      sandboxes: SandboxSummary[] | null;
      entry: HostDirectoryEntry | null;
    } | null;
  } => ({ state: { kind: "none" }, sources: null }),
);
vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-chat-sandbox-state")
    >();
  return {
    useChatSandboxState: (
      epicId: string,
      hostId: string | null,
      reachable: boolean,
    ) =>
      sandboxSurface.sources === null
        ? sandboxSurface.state
        : actual.useChatSandboxState(epicId, hostId, reachable),
  };
});
vi.mock("@/hooks/epic/use-task-hosts-view", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-hosts-view")>();
  return {
    ...actual,
    useTaskHostsView: (epicId: string) =>
      sandboxSurface.sources === null
        ? actual.useTaskHostsView(epicId)
        : sandboxSurface.sources.taskHosts,
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: () => {
      const sources = sandboxSurface.sources;
      if (sources === null) return actual.useSandboxList();
      return {
        data:
          sources.sandboxes === null
            ? undefined
            : { sandboxes: sources.sandboxes },
        isLoading: false,
      };
    },
  };
});
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return {
      ...actual,
      useSandboxConfigurations: () =>
        sandboxSurface.sources === null
          ? actual.useSandboxConfigurations()
          : {
              configurations: [{ kind: "personal" }],
              teamEnvironmentIds: new Set<string>(),
              complete: true,
            },
    };
  },
);
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-entry")
    >();
  return {
    ...actual,
    useHostDirectoryEntry: (hostId: string | null) => {
      const sources = sandboxSurface.sources;
      if (sources === null) return actual.useHostDirectoryEntry(hostId);
      return sources.entry?.hostId === hostId ? sources.entry : null;
    },
  };
});
// The footer's Stop is a mutation behind a runner host this suite does not
// mount; its boundary is stubbed and the footer's own text stays real.
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-transcript", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-transcript")
    >();
  return {
    ...actual,
    useCloudChatTranscript: (
      args: Parameters<typeof actual.useCloudChatTranscript>[0],
    ) => {
      if (args.identity !== null)
        transcriptQueryTestState.identities.push(args.identity);
      return transcriptQueryTestState.useRealCloudTranscript
        ? actual.useCloudChatTranscript(args)
        : mockUseCloudChatTranscript();
    },
  };
});
vi.mock("@/hooks/chats/use-chat-replica-read", () => ({
  useChatReplicaRead: (args: { readonly enabled: boolean }) =>
    mockUseChatReplicaRead(args),
}));
// The real banner's Report action reaches for app context this suite does
// not mount; the banner around it (message, Clone button) stays real.
vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: () => null,
}));
vi.mock("@/components/chat/chat-fork-dialog", () => ({
  ChatForkDialog: () => null,
}));
vi.mock(
  "@/components/epic-canvas/surface-host/stable-tile-surface-host-switch",
  () => ({ STABLE_TILE_SURFACE_HOST_ENABLED: false }),
);
vi.mock("@/components/epic-canvas/renderers/chat-tile", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/chat-tile")
  >("@/components/epic-canvas/renderers/chat-tile");
  const { ChatDeadTileBanner } = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/dead-tile-banner")
  >("@/components/epic-canvas/renderers/dead-tile-banner");
  const { useContext } = await import("react");
  const { useChatOwnerCopyFacts } = await vi.importActual<
    typeof import("@/hooks/environment/use-team-environment-ownership")
  >("@/hooks/environment/use-team-environment-ownership");
  const { useCollaboratorDisplayName } = await vi.importActual<
    typeof import("@/hooks/epics/use-collaborator-display-name")
  >("@/hooks/epics/use-collaborator-display-name");
  const { useChatCloneTargetLabel } = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/use-chat-clone-on-host-switch")
  >("@/components/epic-canvas/renderers/use-chat-clone-on-host-switch");
  const { ChatStateLineContext } = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/chat-state-line")
  >("@/components/epic-canvas/renderers/chat-state-line");
  return {
    // The composer slot as the real one fills it: a sandbox state line with
    // its actions when the tile hands one, else the read-only notice.
    ChatTileSessionView: (
      props: ComponentProps<typeof actual.ChatTileSessionView>,
    ) => {
      const stateLine = useContext(ChatStateLineContext);
      chatTileSessionViewCalls.push({
        cloudChat: props.cloudChat,
        readOnlyNotice: props.readOnlyNotice,
        restingSandbox: props.restingSandbox,
        handle: props.handle,
      });
      if (transcriptQueryTestState.useRealChatSessionView) {
        return <actual.ChatTileSessionView {...props} />;
      }
      return (
        <div data-testid="chat-tile-session-view">
          {stateLine === null ? (
            props.readOnlyNotice
          ) : (
            <>
              {stateLine.line}
              {stateLine.actions}
            </>
          )}
        </div>
      );
    },
    // The real actions run the clone offer, like the container below; their
    // own buttons are pinned by `dead-tile-banner-container.test.tsx`.
    SandboxEndActions: (props: { readonly sourceHostId: string }) => (
      <span
        data-testid="sandbox-end-actions"
        data-source-host={props.sourceHostId}
      />
    ),
    // Stubbed at the container boundary - the real container runs the clone
    // offer's host-runtime subscription and the owner lookup's cloud query,
    // neither of which this suite mounts providers for. It records the props
    // and renders the REAL `ChatDeadTileBanner`, so the Clone affordance the
    // tests assert on is the genuine article. Ownership, the collaborator's
    // name and the clone target come from the container's own hooks.
    ChatDeadTileBannerContainer: (props: DeadTileBannerContainerProps) => {
      deadTileBannerContainerProps.push(props);
      const ownerUserId = props.sourceOwnerUserId ?? null;
      // The container's own owner facts, collaborator name and clone target,
      // through the same hooks it reads; the role gate and the clone offer
      // stay stubbed below.
      const ownership = useChatOwnerCopyFacts(
        ownerUserId,
        props.sourceHostId,
        props.chatId,
      );
      const ownerName = useCollaboratorDisplayName(props.epicId, ownerUserId);
      const cloneTargetLabel = useChatCloneTargetLabel();
      return (
        <ChatDeadTileBanner
          hostLabel={props.hostLabel}
          reason={props.reason}
          ownedByViewer={ownership.ownedByViewer}
          ownerName={ownerName}
          cloneTargetLabel={cloneTargetLabel}
          environmentOwned={ownership.environmentOwned}
          showsPublishedCopy={props.showsPublishedCopy}
          onClone={() => undefined}
          continueTargetLabel={null}
          cloning={false}
          className={undefined}
          testId={props.testId}
        />
      );
    },
    ChatTile: actual.ChatTile,
  };
});
vi.mock(
  "@/components/epic-canvas/renderers/published-chat-notice",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/renderers/published-chat-notice")
      >();
    return {
      ...actual,
      PublishedChatNotice: (
        props: Parameters<typeof actual.PublishedChatNotice>[0],
      ) => (
        <div
          data-testid="published-chat-notice-state"
          data-state-kind={props.state.kind}
        >
          <actual.PublishedChatNotice {...props} />
        </div>
      ),
    };
  },
);
vi.mock("@/lib/chats/published-chat-source-provider", () => ({
  PublishedChatSourceProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));

const NODE: PublishedChatTileRef = {
  id: "published:task-1:user-1:chat-1",
  instanceId: "instance-1",
  type: TILE_KIND_PUBLISHED_CHAT,
  name: "Some agent",
  hostId: "host-1",
  taskId: "task-1",
  chatId: "chat-1",
  ownerUserId: "user-1",
  ownerHostId: "owner-host-1",
};

/**
 * The SAME ref shape the canvas builds when this device's own connected host
 * answers `CHAT_NOT_VISIBLE` for one of its chats: the
 * serving host and the owning host are one machine, which is exactly what
 * `hostId === ownerHostId` says. Nothing about it is probed - the copy's
 * footer has to read that off the ref.
 */
const SAME_HOST_NODE: PublishedChatTileRef = {
  ...NODE,
  ownerHostId: NODE.hostId,
};

type PoolWindowSnapshot = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

function poolWindowSnapshot(
  ownerUserId: string,
  messageText: string,
  ownerHostId: string,
): PoolWindowSnapshot {
  const message: OpenMessage = {
    role: "user",
    messageId: "pool-window-row",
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
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "task-1",
    chatId: "chat-1",
    snapshot: {
      chat: {
        id: "chat-1",
        parentId: null,
        userId: ownerUserId,
        hostId: ownerHostId,
        title: "Pool served chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        lastDeliveredRolesDigest: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId, canAct: false },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 1,
      rowCount: 1,
      indexRevision: 1,
      tail: { fromOrdinal: 0, messages: [message], events: [] },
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

function poolWindowSkeleton(
  snapshot: PoolWindowSnapshot,
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: "task-1",
    chatId: "chat-1",
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      entries: [
        ...buildRowSkeleton(
          {
            messages: snapshot.snapshot.tail.messages,
            events: snapshot.snapshot.tail.events,
            activeTurnId: null,
            chatId: "chat-1",
          },
          transcriptPreviewProjection,
          null,
        ),
      ],
      isFinal: true,
    },
  };
}

function refusedUnpublished(): CloudChatTranscriptState {
  const read: CloudChatRead = { chat: null, outcome: { kind: "unpublished" } };
  return { kind: "refused", read };
}

async function readyStateWithCreator(
  creatorUserId: string | null,
): Promise<CloudChatTranscriptState> {
  const state = await readyState([FIRST_COHORT]);
  if (state.kind !== "ready" || state.read.chat === null) {
    throw new Error("expected the published chat fixture to include its row");
  }
  const chat: CloudChatSummary = {
    ...state.read.chat,
    creatorUserId,
    isOwnedByViewer: false,
  };
  return { ...state, read: { ...state.read, chat } };
}

function refusedCorrupt(): CloudChatTranscriptState {
  const read: CloudChatRead = {
    chat: null,
    outcome: {
      kind: "corrupt",
      reason: "head-digest-mismatch",
      message: "This chat could not be verified.",
      diagnostic: "digest mismatch",
    },
  };
  return { kind: "refused", read };
}

function replicaOk(): MockReplicaQueryResult {
  return {
    isPending: false,
    data: {
      outcome: {
        status: "ok",
        chat: {
          chatId: "chat-1",
          title: "Replica title",
          userId: "user-1",
          hostId: "owner-host-1",
          createdAt: 1,
          updatedAt: 2,
        },
        messages: [],
        events: [],
      },
    },
  };
}

/**
 * A replica read whose one message carries a block this build cannot parse -
 * exercises `convertReplicaChat`'s real placeholder-swap path (not mocked
 * here), so `unreadableCount` on the resulting conversion is genuinely `1`,
 * the same way it would be in production.
 */
function replicaOkWithUnreadableBlock(): MockReplicaQueryResult {
  return {
    isPending: false,
    data: {
      outcome: {
        status: "ok",
        chat: {
          chatId: "chat-1",
          title: "Replica title",
          userId: "user-1",
          hostId: "owner-host-1",
          createdAt: 1,
          updatedAt: 2,
        },
        messages: [
          {
            role: "assistant",
            messageId: "m1",
            timestamp: 1,
            turnId: null,
            usage: null,
            sender: {
              type: "agent",
              harnessId: "claude",
              agentId: "a1",
              displayName: null,
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            blocks: [
              {
                blockId: "b1",
                status: "completed",
                timestamp: 1,
                parentBlockId: null,
                // A type outside this build's vocabulary.
                type: "holodeck",
                payload: { deck: 7 },
              },
            ],
          },
        ],
        events: [],
      },
    },
  };
}

function replicaAbsent(): MockReplicaQueryResult {
  return { isPending: false, data: { outcome: { status: "absent" } } };
}

function replicaFailed(code: RpcErrorCode): MockReplicaQueryResult {
  return {
    isPending: false,
    data: undefined,
    isError: true,
    error: new HostRpcError({
      code,
      message: "boom",
      requestId: "r",
      method: "epic.chatReplicaRead",
      fatalDetails: null,
    }),
  };
}

function replicaNotFetched(): MockReplicaQueryResult {
  return { isPending: true, data: undefined };
}

let queryClient = new QueryClient();
let accountBinding: HostRuntimeBinding<HostRpcRegistry> | null = null;

function render(ui: ReactNode): RenderResult {
  return renderWithoutQueryClient(ui, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {accountBinding === null ? (
          props.children
        ) : (
          <HostRuntimeContext.Provider value={accountBinding}>
            {props.children}
          </HostRuntimeContext.Provider>
        )}
      </QueryClientProvider>
    ),
  });
}

/** Rows the recovery cases dial: the serving host and the copy's owner. */
const OWNER_BASE_ROW = remoteEntry("owner-host-1", null);
const OWNER_HOST_ID = "host-origin";
const LEGACY_TEAM_SANDBOX_HOST_ID = "team-sandbox-legacy";
const LEGACY_TEAM_SANDBOX_ROW = remoteEntry(
  LEGACY_TEAM_SANDBOX_HOST_ID,
  sandboxFacts("team-1"),
);
const OFFLINE_OWNER_ROW: RemoteHostDirectoryEntry = {
  ...OWNER_BASE_ROW,
  transportDialability: "not-dialable",
  remoteStatus: { ...OWNER_BASE_ROW.remoteStatus, connectivity: "offline" },
};
const HOST_ROWS: readonly HostDirectoryEntry[] = [
  remoteEntry("host-1", null),
  OFFLINE_OWNER_ROW,
  remoteEntry(OWNER_HOST_ID, null),
  LEGACY_TEAM_SANDBOX_ROW,
  mockRemoteHostEntry,
];

beforeEach(() => {
  queryClient = new QueryClient();
  runnerHostState.current = new MockRunnerHost({
    signInUrl: "https://example.test",
    authnBaseUrl: "https://example.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: [],
    hasLocalHost: false,
    traycerCli: null,
    hostManagement: null,
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "1.2.3",
        protocolVersion: { major: 1, minor: 0 },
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
      }),
      "epic.listCollaborators": () => ({
        collaborators: collaboratorList.entries,
        collaboratorsAvailable: true,
      }),
      "epic.listCloudChats": () => ({ chats: [] }),
      "epic.listCloudChatPayloads": () => ({
        outcome: { status: "ok", refs: [] },
      }),
      "epic.resolveCloudChatHead": (identity) => {
        const fixture = cloudResolverFixture;
        if (fixture === null) {
          throw new Error("expected the pool copy resolver fixture");
        }
        cloudResolverRequests.push(identity);
        if (cloudReadUnsupportedMethod === "epic.resolveCloudChatHead") {
          throw unsupportedHostMethodError(
            "epic.resolveCloudChatHead",
            "host-request",
          );
        }
        const response = servingBehaviour(fixture).resolve();
        if (cloudResolverDeferred !== null) {
          return cloudResolverDeferred.promise;
        }
        if (cloudResolverOwnerUserId === null || response.chat === null) {
          return response;
        }
        return {
          ...response,
          outcome: {
            status: "ambiguous-identity",
            resolvedOwnerUserId: cloudResolverOwnerUserId,
          },
          chat: {
            ...response.chat,
            ownerHostId: "owner-host-1",
            identity: {
              ...response.chat.identity,
              ownerUserId: cloudResolverOwnerUserId,
            },
          },
        };
      },
      "epic.readCloudChatPart": (request) => {
        const fixture = cloudResolverFixture;
        if (fixture === null) {
          throw new Error("expected the pool copy resolver fixture");
        }
        cloudPartRequests.push(request);
        if (cloudReadUnsupportedMethod === "epic.readCloudChatPart") {
          throw unsupportedHostMethodError(
            "epic.readCloudChatPart",
            "host-request",
          );
        }
        return servingBehaviour(fixture).part(request.sha256);
      },
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === POOL_ID
        ? poolEntry
        : (HOST_ROWS.find((row) => row.hostId === hostId) ?? null),
    messenger: recordingRefusedHost(messenger),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  runtime.client = client;
  runtime.messenger = messenger;
  mockUseHostReachability.mockReturnValue({
    status: "unreachable",
    hostLabel: "Ada's Mac",
  });
});

afterEach(() => {
  cleanup();
  __getChatSessionRegistryForTests().disposeAll();
  queryClient.clear();
  runtime.client?.dispose();
  runtime.client = null;
  runtime.messenger = null;
  resetTeamPageHarness();
  accountBinding = null;
  appHost.hostsByEnvironmentId.clear();
  collaboratorList.entries = [];
  useSelectionAuthorityStore.setState(
    useSelectionAuthorityStore.getInitialState(),
    true,
  );
  realDirectory.entries = null;
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  vi.clearAllMocks();
  transcriptQueryTestState.identities.length = 0;
  transcriptQueryTestState.useRealCloudTranscript = false;
  transcriptQueryTestState.useRealChatSessionView = false;
  transcriptQueryTestState.defaultTabHostId = "host-1";
  cloudResolverFixture = null;
  cloudResolverOwnerUserId = null;
  cloudResolverDeferred = null;
  cloudResolverRequests.length = 0;
  cloudPartRequests.length = 0;
  cloudReadUnsupportedMethod = null;
  deadTileBannerContainerProps.length = 0;
  chatTileSessionViewCalls.length = 0;
  environments.pool = false;
  environments.list = undefined;
  sandboxSurface.state = { kind: "none" };
  sandboxSurface.sources = null;
  resetHostConnectionRegistryForTest();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

describe("PublishedChatTile - doc-replica fallback", () => {
  it("renders the transcript with the replica lock reason when the cloud read is unpublished and the replica has content", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain("This agent lives on Ada's Mac");
    expect(view.textContent).toContain("showing this device's synced copy");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("keeps today's notice when the cloud read is unpublished and the replica has no content", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it('says the replica read FAILED rather than repeating "not published yet"', () => {
    // Retries exhausted, `data` undefined - identical to an absent replica from
    // the notice's point of view, and the difference matters: one means no copy
    // exists, the other means the lookup never completed and is worth retrying.
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaFailed("RPC_ERROR"));

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.getByTestId("published-chat-notice-state").dataset.stateKind,
    ).toBe("failed");
  });

  it("keeps the cloud refusal when the serving host has no replica RPC", () => {
    // An older host did not fail - it has no second source at all, so the
    // cloud's own answer is still the honest one.
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaFailed("E_HOST_UNSUPPORTED"));

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.getByTestId("published-chat-notice-state").dataset.stateKind,
    ).toBe("refused");
  });

  it("does not fall back to the replica for a non-unpublished refusal", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedCorrupt());
    // Even if the replica happened to have content, a corrupt-publication
    // refusal must not be masked by it.
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it("never enables the replica query for a non-unpublished refusal", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedCorrupt());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(mockUseChatReplicaRead).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("enables the replica query once the cloud read settles unpublished", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(mockUseChatReplicaRead).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
    );
  });

  it("shows the loading state instead of the notice while the replica read is enabled and still pending", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    // Neither the notice NOR the transcript yet - a stale "not published"
    // flash is exactly the bug this branch exists to prevent. The bounded
    // load state (not a bare spinner testid) is what covers the window now -
    // see `published-chat-tile.tsx`'s `boundedLoad` arm. This suite never
    // seeds `useSelectionAuthorityStore`, so the lease read is null and the
    // load answers "connecting" (pending, host itself not yet up) rather than
    // "loading" (host up, content still pending) - either is a non-ready,
    // non-terminal pending arm, which is all this test asserts.
    const loadState = screen.queryByTestId(
      `published-chat-tile-load-${NODE.id}`,
    );
    expect(loadState).not.toBeNull();
    expect(loadState?.getAttribute("data-load-kind")).toBe("connecting");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it("uses the reachable-owner sentence once the owner comes back while the replica view is open", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    // The cloud read can stay `unpublished` forever (a legacy chat, or a
    // server declining this viewer the row) even after the owner is back
    // online, so the lock reason must say so honestly instead of repeating
    // the "which is offline" sentence past the point it stopped being true.
    expect(view.textContent).toContain("which lives on Ada's Mac");
    expect(view.textContent).not.toContain("which is offline");
  });

  it("drops the other-machine phrasing when the copy's owner IS the serving host", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });

    render(
      <PublishedChatTile
        node={SAME_HOST_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    // Same state as the test above (reachable owner, synced copy) - only the
    // ref differs, and that alone must move the footer off copy that reads
    // the reader's own machine as somewhere else.
    expect(view.textContent).toContain("no longer on this host");
    expect(view.textContent).not.toContain("lives on");
    expect(view.textContent).not.toContain("from this device");
  });

  it("appends the unreadable-item count to the replica lock reason", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOkWithUnreadableBlock());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain(
      "1 item needs a newer version of Traycer to render",
    );
  });
});

describe("PublishedChatTile - clicked owner identity", () => {
  it("asks for the ref's owner and renders the existing refusal for a different row", () => {
    const node: PublishedChatTileRef = {
      ...NODE,
      id: "published:task-1:clicked-owner:chat-1",
      ownerUserId: "clicked-owner",
      hostId: POOL_HOST_ID,
    };
    mockUseCloudChatTranscript.mockReturnValue({
      kind: "refused",
      read: {
        chat: null,
        outcome: {
          kind: "ambiguous-identity",
          resolvedOwnerUserId: "other-owner",
        },
      },
    });
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={node}
        viewTabId="tab-pool"
        tileId="pane-pool"
        isActive
        epicId="task-1"
      />,
    );

    expect(transcriptQueryTestState.identities.length).toBeGreaterThan(0);
    expect(
      transcriptQueryTestState.identities.every(
        (identity) =>
          identity.taskId === "task-1" &&
          identity.chatId === "chat-1" &&
          identity.ownerUserId === "clicked-owner",
      ),
    ).toBe(true);
    const notice = screen.getByTestId("published-chat-notice");
    expect(notice.textContent).toContain("This chat could not be identified");
    expect(notice.textContent).toContain(
      "Another chat in this task shares this one's id, so it could not be opened safely. Try opening it from the list again.",
    );
    expect(notice.textContent).not.toContain("other-owner");
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });
});

describe("PublishedChatTile - dead-tile clone banner", () => {
  it("mounts the clone banner above the transcript when the owner is unreachable and not this host", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const banner = screen.getByTestId("published-chat-dead-tile-chat-1");
    expect(banner).not.toBeNull();
    // The genuine Clone affordance, not just the banner chrome.
    expect(screen.getByRole("button", { name: "Clone agent" })).toBeTruthy();
    // The banner sits ABOVE the transcript, not under it.
    const view = screen.getByTestId("chat-tile-session-view");
    expect(
      banner.compareDocumentPosition(view) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("threads the ref's owner into the container instead of leaving it to the cloud-list lookup", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      chatId: "chat-1",
      sourceHostId: "owner-host-1",
      hostLabel: "Ada's Mac",
      reason: "host-offline",
      // This tile really does render a copy under the banner, so the
      // foreign-owner sentence may claim one.
      showsPublishedCopy: true,
      testId: "published-chat-dead-tile-chat-1",
      // Off the ref - a post-restart host with swept registry facts cannot
      // answer the lookup, and the ref knew the owner the whole time.
      sourceOwnerUserId: "user-1",
    });
  });

  it("hands the banner no host name when nothing names the owner", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: UNNAMED_HOST_LABEL,
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.hostLabel).toBeNull();
    const banner = screen.getByTestId("published-chat-dead-tile-chat-1");
    expect(banner.textContent).not.toContain("owner-host-1");
  });

  it("mounts no banner once the owner is reachable", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone agent" })).toBeNull();
    expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
  });

  it("mounts the banner when the copy's owner IS the serving host, too", () => {
    // The canvas-substitution case. This tile owns the unreachable-owner
    // banner in every mount; `tab-group-view` draws one above it only for a
    // REACHABLE host's "not here" answer, so nothing doubles.
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={SAME_HOST_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1"),
    ).not.toBeNull();
    expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
  });

  // The canvas no longer draws a banner over this tile for an unreachable
  // owner, so the tile's own has to be there on every branch - a reader
  // stuck on the load state or a refused read still needs the host sentence
  // and the Clone way out (PR #1818). Neither branch has a copy on
  // screen, so neither may claim one.
  it("keeps the banner above the load state before the first copy", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.queryByTestId(`published-chat-tile-load-${NODE.id}`),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clone agent" })).toBeTruthy();
    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.showsPublishedCopy).toBe(false);
  });

  it("keeps the banner above the notice when no copy could be read", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clone agent" })).toBeTruthy();
    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.showsPublishedCopy).toBe(false);
  });
});

/** A `ready` transcript built through the real publish → read → compose pipeline. */
async function readyState(
  cohorts: readonly (readonly JsonObject[])[],
): Promise<CloudChatTranscriptState> {
  const published = await publishCloudChat({
    ...DEFAULT_PUBLISH,
    cohorts,
  });
  const read = await cloudChatReader.readCloudChat({
    identity: IDENTITY,
    port: recordingPort(servingBehaviour(published)),
    cache: new InMemoryChatPartCache(),
    sha256Hex: webCryptoSha256Hex,
  });
  return composeCloudChatTranscriptState({
    read,
    readError: null,
    payloadsOutcome: undefined,
    payloadsSettled: true,
  });
}

describe("PublishedChatTile - Team cloud creator projection", () => {
  const TEAM_NODE: PublishedChatTileRef = {
    ...NODE,
    id: "published:task-1:u-1:chat-1",
    ownerUserId: IDENTITY.ownerUserId,
    ownerHostId: "host-origin",
  };
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: IDENTITY.ownerUserId,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };

  it("passes the matching Team creator summary into the read-only copy surface", async () => {
    environments.pool = true;
    environments.list = TEAM_ENVIRONMENTS;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-user",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-user", username: "Viewer" },
    });

    const state = await readyStateWithCreator("viewer-user");
    if (state.kind !== "ready" || state.read.chat === null) {
      throw new Error("expected a published Team row");
    }
    const expectedCloudChat = state.read.chat;
    mockUseCloudChatTranscript.mockReturnValue(state);
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={TEAM_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId={TEAM_NODE.taskId}
      />,
    );

    await waitFor(() => {
      const surface = chatTileSessionViewCalls.at(-1);
      expect(surface?.cloudChat).toEqual(expectedCloudChat);
      expect(surface?.readOnlyNotice).toContain(
        "This chat's host isn't available — showing the last published copy.",
      );
    });
    expect(screen.getByRole("button", { name: "Clone agent" })).toBeTruthy();
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain("This chat's host isn't available.");
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).not.toContain("another collaborator");
  });
});

/**
 * The head-keyed refresh: once a copy has been shown, a LATER read for a
 * newer record head is applied INTO the same store (`applyConversion`)
 * rather than by remounting the surface - see `published-chat-tile.tsx`'s
 * own doc comment ("The copy FOLLOWS the owner's publications, in place").
 * These build the `ready` state through the REAL pipeline
 * (`publishCloudChat` -> `readCloudChat` -> `composeCloudChatTranscriptState`)
 * rather than hand-rolling a `PresentedChat`, so the conversion each `ready`
 * state carries is exactly what production would produce.
 *
 * Ablation each test guards against: gate the store creation on anything
 * other than "no store yet" (e.g. re-create per read) and the SAME-handle
 * assertions below fail - `ChatTileSessionView` would receive a fresh
 * `handle` on every publication, dropping every subscription the rendered
 * surface (scroll, memoized rows) held on the old one.
 */
describe("PublishedChatTile - head-keyed refresh", () => {
  function renderTile(): RenderResult {
    return render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  function rerenderTile(rerender: (ui: ReactNode) => void): void {
    rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  it("renders the bounded load state, never the notice, for a loading or not-yet-applied ready transcript before the first copy", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });

    const { unmount } = renderTile();
    expect(
      screen.queryByTestId(`published-chat-tile-load-${NODE.id}`),
    ).not.toBeNull();
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
    unmount();

    // A `ready` state the effect has not yet applied is the SAME gate, not
    // the notice branch - the notice would flash "not published yet" for a
    // chat that is, in fact, about to render.
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);
    renderTile();
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("keeps rendering the session view through a loading refresh, and hands the SAME handle back once the next read is applied", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });
    expect(chatTileSessionViewCalls).toHaveLength(1);
    const firstHandle = chatTileSessionViewCalls[0].handle;
    const firstMessageCount = firstHandle.store.getState().messages.length;
    expect(firstMessageCount).toBeGreaterThan(0);

    // A re-read for a newer head is in flight: the previous transcript stays
    // on screen, and the footer says so instead of a load gate or a notice.
    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });
    rerenderTile(rerender);

    const loadingView = screen.getByTestId("chat-tile-session-view");
    expect(loadingView).not.toBeNull();
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(loadingView.textContent).toContain("A newer copy is being fetched.");

    // The re-read lands: applied into the SAME handle, never a fresh one.
    const v2 = await readyState([FIRST_COHORT, SECOND_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v2);
    rerenderTile(rerender);

    await waitFor(() => {
      const last =
        chatTileSessionViewCalls[chatTileSessionViewCalls.length - 1];
      expect(last.handle.store.getState().messages.length).toBeGreaterThan(
        firstMessageCount,
      );
    });
    const laterHandle =
      chatTileSessionViewCalls[chatTileSessionViewCalls.length - 1].handle;
    expect(laterHandle).toBe(firstHandle);
  });

  it("keeps the session view after a copy has been shown, and states the retry story when the re-read FAILED", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });

    mockUseCloudChatTranscript.mockReturnValue({
      kind: "failed",
      error: new HostRpcError({
        code: "RPC_ERROR",
        message: "boom",
        requestId: "r",
        method: "epic.resolveCloudChatHead",
        fatalDetails: null,
      }),
    });
    rerenderTile(rerender);

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view).not.toBeNull();
    expect(view.textContent).toContain("could not be fetched");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("keeps the session view after a copy has been shown, states the refusal, and does not fall back to the replica read", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });

    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    rerenderTile(rerender);

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view).not.toBeNull();
    expect(view.textContent).toContain("A newer copy could not be read");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    // A copy is already on screen, so the replica fallback - which exists
    // only for the BEFORE-first-copy case - must stay disabled.
    expect(mockUseChatReplicaRead).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });
});

/**
 * The name the footer and the banner give an owner host the directory does
 * not list: its own report in the account's environment host lists, read
 * through the REAL `useHostQueries` over the app-wide client, or "the host" -
 * never its id.
 */
describe("PublishedChatTile - an unlisted owner's name", () => {
  const PERSONAL: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "env-personal",
        ownerKind: "user",
        ownerId: "user-1",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };
  const OWNER_RECORD: EnvironmentHostRecordV12 = {
    hostId: "owner-host-1",
    hostLabel: "windows-test-machine",
    hostPlatform: "win32",
    enrolledByUserId: "user-1",
    kind: "personal",
    boundAt: 1,
    reachable: false,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
  };
  // What `useHostReachability` answers for a host its directory does not list.
  const UNLISTED_OWNER: MockHostReachability = {
    status: "unreachable",
    hostLabel: UNNAMED_HOST_LABEL,
    unavailability: "offline",
    hostKind: "unknown",
  };

  let hostListCalls: () => readonly unknown[] = () => [];

  function signInOnAppHost(): void {
    const harness = mountTeamPage(personalPoolSource(), {
      "environment.host.list": ({ environmentId }) => ({
        hosts: appHost.hostsByEnvironmentId.get(environmentId) ?? [],
      }),
    });
    accountBinding = requireTeamHostBinding();
    hostListCalls = () => harness.paramsOf("environment.host.list");
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "Ada", email: "ada@example.com" },
      contextMetadata: { userId: "user-1", username: "Ada" },
    });
    environments.list = PERSONAL;
  }

  /** The tile over a published copy, the copy the runner saw. */
  function renderTile(): Promise<RenderResult> {
    return renderTileFor(NODE);
  }

  async function renderTileFor(
    node: PublishedChatTileRef,
  ): Promise<RenderResult> {
    mockUseCloudChatTranscript.mockReturnValue(
      await readyState([FIRST_COHORT]),
    );
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    return render(
      <PublishedChatTile
        node={node}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
  }

  it("names the host by what it reported to the account, in the footer and the banner", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

    const view = await renderTile();

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-tile-session-view").textContent,
      ).toContain(
        "This agent lives on windows-test-machine, which is offline — showing the last published copy. Sending resumes when that host is back.",
      );
    });
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain(
      'Clone this agent to continue while "windows-test-machine" is offline; the original stays there.',
    );
    expect(view.container.textContent).not.toContain("owner-host-1");
  });

  it("never names the host from the previous account's list", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);
    const first = await renderTile();
    await waitFor(() => {
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain('"windows-test-machine"');
    });
    first.unmount();

    // Another account on the same app: its list does not carry the machine.
    appHost.hostsByEnvironmentId.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-2", userName: "Bo", email: "bo@example.com" },
      contextMetadata: { userId: "user-2", username: "Bo" },
    });
    // Its own agent on that same unlisted host: a chat the new account does
    // not own reads as a collaborator's and names no host at all.
    const second = await renderTileFor({ ...NODE, ownerUserId: "user-2" });

    // The first frame, before any refetch: the cached answer is user-1's.
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain("Clone this agent to continue while the host is offline");
    await settled();
    expect(second.container.textContent).not.toContain("windows-test-machine");
  });

  // A label the host reported that is its own id names nothing either: the
  // search goes on to the next environment, and stops at "the host".
  describe("an account record labelled with the host's own id", () => {
    const ID_LABELLED_RECORD: EnvironmentHostRecordV12 = {
      ...OWNER_RECORD,
      hostLabel: "owner-host-1",
    };

    it("takes the next environment's name for the host", async () => {
      signInOnAppHost();
      environments.list = {
        environments: [
          ...PERSONAL.environments,
          {
            environmentId: "env-team",
            ownerKind: "organization",
            ownerId: "org-1",
            roomId: "room-team",
            label: "acme",
          },
        ],
      };
      appHost.hostsByEnvironmentId.set("env-personal", [ID_LABELLED_RECORD]);
      appHost.hostsByEnvironmentId.set("env-team", [OWNER_RECORD]);
      mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

      const view = await renderTile();

      await waitFor(() => {
        expect(
          screen.getByTestId("chat-tile-session-view").textContent,
        ).toContain(
          "This agent lives on windows-test-machine, which is offline",
        );
      });
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain(
        'Clone this agent to continue while "windows-test-machine" is offline',
      );
      expect(view.container.textContent).not.toContain("owner-host-1");
    });

    it('says "the host" when that is the only record', async () => {
      signInOnAppHost();
      appHost.hostsByEnvironmentId.set("env-personal", [ID_LABELLED_RECORD]);
      mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

      const view = await renderTile();
      await settled();

      expect(
        screen.getByTestId("chat-tile-session-view").textContent,
      ).toContain("This agent lives on the host, which is offline");
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain("Clone this agent to continue while the host is offline");
      expect(view.container.textContent).not.toContain("owner-host-1");
    });
  });

  it('says "the host", never its id, when no environment lists the host', async () => {
    signInOnAppHost();
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

    const view = await renderTile();
    await settled();

    expect(screen.getByTestId("chat-tile-session-view").textContent).toContain(
      "This agent lives on the host, which is offline — showing the last published copy. Sending resumes when that host is back.",
    );
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain("Clone this agent to continue while the host is offline");
    expect(view.container.textContent).not.toContain("owner-host-1");
    expect(hostListCalls()).toHaveLength(1);
  });

  it("asks the account nothing for a host the directory names", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue({
      ...UNLISTED_OWNER,
      hostLabel: "Ada's Mac",
    });

    const view = await renderTile();
    await settled();

    expect(hostListCalls()).toHaveLength(0);
    expect(screen.getByTestId("chat-tile-session-view").textContent).toContain(
      "This agent lives on Ada's Mac, which is offline",
    );

    // The same mounted tile asks once the directory loses the name, so the
    // silence above is the gate and not a harness that cannot send.
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);
    view.rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    await waitFor(() => {
      expect(hostListCalls()).toEqual([{ environmentId: "env-personal" }]);
    });
  });

  // The registry hands a host it has no display name for to the directory
  // labelled with its own id (`hostListItemToDirectoryEntry`). Through the
  // REAL reachability hook, that label is no name: the tile asks the account,
  // and says "the host" when the account has none either.
  describe("a listed owner whose directory label is its own id", () => {
    beforeEach(() => {
      realDirectory.entries = [
        remoteEntry("host-1", null),
        { ...OFFLINE_OWNER_ROW, label: "owner-host-1" },
      ];
    });

    it("takes the account's label for the host", async () => {
      signInOnAppHost();
      appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);

      const view = await renderTile();

      await waitFor(() => {
        expect(
          screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
        ).toContain(
          'Clone this agent to continue while "windows-test-machine" is offline; the original stays there.',
        );
      });
      expect(view.container.textContent).not.toContain("owner-host-1");
    });

    it('says "the host" when the account has no label for it either', async () => {
      signInOnAppHost();

      const view = await renderTile();
      await settled();

      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain("Clone this agent to continue while the host is offline");
      expect(view.container.textContent).not.toContain("owner-host-1");
    });
  });
});

/**
 * Who the footer says the chat belongs to, with the REAL ownership hook under
 * the tile. A signed-in viewer who is not the ref's owner, in a build with a
 * pool: whether the owner is a collaborator or a team's sandbox is what the
 * environment list and the owner host's row say, and while neither has
 * answered the footer must not name a collaborator.
 */
describe("PublishedChatTile - footer ownership", () => {
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: NODE.ownerUserId,
        ownerKind: "organization",
        ownerId: "org-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };
  const PERSONAL_ONLY_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "viewer-user",
        ownerKind: "user",
        ownerId: "viewer-user",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };

  function signInAsAnotherUser(): void {
    environments.pool = true;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-user",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-user", username: "Viewer" },
    });
  }

  function seedOwnerHostRow(row: HostDirectoryEntry): void {
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === row.hostId ? { ...row } : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
  }

  function renderFooter(): string | null {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    return screen.getByTestId("chat-tile-session-view").textContent;
  }

  it("keeps the own-chat sentence, never a collaborator's, while the environment list has not answered", () => {
    signInAsAnotherUser();
    environments.list = undefined;

    const footer = renderFooter();

    expect(footer).toContain("This agent lives on Ada's Mac, which is offline");
    expect(footer).not.toContain("belongs to another collaborator");
  });

  it("names another collaborator once the list has answered without the owner", () => {
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;

    expect(renderFooter()).toContain("belongs to another collaborator");
  });

  function collaboratorRow(
    userId: string,
    profile: { displayName: string; email: string } | null,
  ): CollaboratorEntry {
    return {
      role: "editor",
      accessType: "direct",
      environmentId: null,
      grantedAt: 1,
      grantedBy: "viewer-user",
      user: {
        userId,
        profile:
          profile === null ? null : { ...profile, avatarUrl: "", handle: "" },
      },
      team: null,
    };
  }

  /**
   * The tile for a collaborator's chat, over the REAL `useHostQueries` asking
   * the Epic session's client for `epic.listCollaborators`.
   */
  async function renderCollaboratorTile(
    entries: CollaboratorEntry[],
    state: "published" | "replica",
  ): Promise<void> {
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;
    collaboratorList.entries = entries;
    recordNegotiatedHostMethods("host-1", ["epic.listCollaborators"]);
    mockUseCloudChatTranscript.mockReturnValue(
      state === "published"
        ? await readyState([FIRST_COHORT])
        : refusedUnpublished(),
    );
    mockUseChatReplicaRead.mockReturnValue(
      state === "published" ? replicaNotFetched() : replicaOk(),
    );
    render(
      <EpicSessionHostClientContext
        value={runtimeClient().createRequesterForHostId("host-1")}
      >
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />
      </EpicSessionHostClientContext>,
    );
  }

  function footerText(): string | null {
    return screen.getByTestId("chat-tile-session-view").textContent;
  }

  function bannerText(): string | null {
    return screen.getByTestId("published-chat-dead-tile-chat-1").textContent;
  }

  it("names the collaborator in the published footer and the banner once the list names them", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" })],
      "published",
    );

    await waitFor(() => {
      expect(footerText()).toContain("belongs to Ada Lovelace");
    });
    expect(footerText()).toMatch(
      /^This agent belongs to Ada Lovelace — showing the last published copy\. Published [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\./u,
    );
    expect(footerText()).not.toContain("It isn't available live from here.");
    expect(bannerText()).toContain(
      "This agent belongs to Ada Lovelace and runs on their computer, which isn't connected here. Showing the last published copy. Cloning creates your own agent on the active host.",
    );
  });

  it("names the collaborator in the synced-copy footer", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" })],
      "replica",
    );

    await waitFor(() => {
      expect(footerText()).toBe(
        "This agent belongs to Ada Lovelace — showing this device's synced copy.",
      );
    });
  });

  it("falls back to the email when the profile has no display name", async () => {
    await renderCollaboratorTile(
      [
        collaboratorRow("user-1", {
          displayName: "",
          email: "ada@example.com",
        }),
      ],
      "replica",
    );

    await waitFor(() => {
      expect(footerText()).toBe(
        "This agent belongs to ada@example.com — showing this device's synced copy.",
      );
    });
  });

  it("reads a list row that names nobody but the user id as no name", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", null)],
      "published",
    );

    // The list has answered: the cache holds the row the name would come from.
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(
      runtime.messenger?.calls.some(
        (call) => call.method === "epic.listCollaborators",
      ),
    ).toBe(true);
    expect(footerText()).toMatch(
      /^This agent belongs to another collaborator — showing the last published copy\./u,
    );
    expect(footerText()).not.toContain("user-1");
    expect(bannerText()).toContain(
      "This agent belongs to another collaborator and",
    );
    expect(bannerText()).not.toContain("user-1");
  });

  it("names the host a clone lands on when the active host has a name", async () => {
    useSelectionAuthorityStore.setState({ effectiveHostId: "host-1" });
    await renderCollaboratorTile(
      [collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" })],
      "published",
    );

    await waitFor(() => {
      expect(bannerText()).toContain(
        "belongs to Ada Lovelace and runs on their computer, which isn't connected here. Showing the last published copy. Cloning creates your own agent on Ada's Mac.",
      );
    });
  });

  it("says the sandbox is out when the owner host's row is a team sandbox, before the list answers", () => {
    signInAsAnotherUser();
    environments.list = undefined;
    seedOwnerHostRow(remoteEntry("owner-host-1", sandboxFacts("team-1")));

    const footer = renderFooter();

    expect(footer).toContain("This chat's host isn't available");
    expect(footer).not.toContain("belongs to another collaborator");
  });

  it("says the sandbox is out when the answered list holds the owner as a team environment", () => {
    signInAsAnotherUser();
    environments.list = TEAM_ENVIRONMENTS;

    expect(renderFooter()).toContain("This chat's host isn't available");
  });
});

describe("PublishedChatTile - offline owner recovery", () => {
  const OFFLINE_REMOTE_OWNER: MockHostReachability = {
    status: "unreachable",
    hostLabel: "Ada's Mac",
    unavailability: "offline",
    hostKind: "remote",
  };

  function statusCalls(): readonly { readonly hostId: string }[] {
    if (runtime.messenger === null) {
      throw new Error("test messenger not configured");
    }
    return runtime.messenger.calls
      .filter((call) => call.method === "host.status")
      .map((call) => ({ hostId: call.authority.endpoint.hostId }));
  }

  function tile(paneVisible: boolean, tabSelected: boolean): ReactNode {
    return (
      <PaneVisibilityContext.Provider value={paneVisible}>
        <TabBodySelectedContext.Provider value={tabSelected}>
          <PublishedChatTile
            node={NODE}
            viewTabId="tab-1"
            tileId="pane-1"
            isActive={false}
            epicId="epic-1"
          />
        </TabBodySelectedContext.Provider>
      </PaneVisibilityContext.Provider>
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
    });
  }

  beforeEach(() => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue(OFFLINE_REMOTE_OWNER);
  });

  it("asks the owner host for its status while the copy stays on the serving host", async () => {
    render(tile(true, true));

    await waitFor(() => {
      expect(statusCalls()).toEqual([{ hostId: "owner-host-1" }]);
    });
    await settled();
    expect(statusCalls()).toHaveLength(1);
    expect(screen.queryByTestId("chat-tile-session-view")).not.toBeNull();
  });

  it.each([
    { name: "its pane is hidden", paneVisible: false, tabSelected: true },
    { name: "its tab is not selected", paneVisible: true, tabSelected: false },
  ])(
    "sends nothing while $name and asks once more each time it is shown again",
    async ({ paneVisible, tabSelected }) => {
      const view = render(tile(paneVisible, tabSelected));
      expect(statusCalls()).toHaveLength(0);

      view.rerender(tile(true, true));
      await waitFor(() => {
        expect(statusCalls()).toHaveLength(1);
      });
      await settled();

      view.rerender(tile(paneVisible, tabSelected));
      await settled();
      expect(statusCalls()).toHaveLength(1);

      view.rerender(tile(true, true));
      await waitFor(() => {
        expect(statusCalls()).toHaveLength(2);
      });
      await settled();
      expect(statusCalls()).toHaveLength(2);
    },
  );

  it.each([
    {
      name: "a reachable owner",
      owner: { ...OFFLINE_REMOTE_OWNER, status: "reachable" as const },
    },
    {
      name: "a local owner",
      owner: { ...OFFLINE_REMOTE_OWNER, hostKind: "local" as const },
    },
    {
      name: "an owner of unknown kind",
      owner: { ...OFFLINE_REMOTE_OWNER, hostKind: "unknown" as const },
    },
  ])("never dials $name", async ({ owner }) => {
    mockUseHostReachability.mockReturnValue(owner);
    const view = render(tile(true, true));
    await settled();
    expect(statusCalls()).toHaveLength(0);

    // The same mounted tile dials as soon as the owner qualifies, so the
    // silence above is the gate and not a harness that cannot send.
    mockUseHostReachability.mockReturnValue(OFFLINE_REMOTE_OWNER);
    view.rerender(tile(true, true));
    await waitFor(() => {
      expect(statusCalls()).toHaveLength(1);
    });
  });
});

/**
 * The copy converting ITSELF into the live tile, against the REAL canvas
 * store and a REAL open-epic session: the tile kind is chosen once at the
 * tap, so a copy opened while the owner was away used to stay a copy for the
 * tab's life with no way out but close-and-reopen. The decision is the
 * sidebar row's own, re-run from inside the tile, plus the proof the row does
 * not have: the epic's record for this chat under this owner host.
 */
describe("PublishedChatTile - conversion to the live tile", () => {
  const TAB_ID = "tab-1";
  const EPIC_ID = "epic-1";
  const REACHABLE_OWNER: MockHostReachability = {
    status: "reachable",
    hostLabel: "Ada's Mac",
  };
  /** A witness that has heard nothing: its presence is all the hook reads. */
  const WITNESS: RetainingChatServingWitness = {
    verdictFor: () => "unknown",
    subscribe: () => () => undefined,
    retain: () => () => undefined,
    reopen: () => undefined,
    servingFor: () => null,
  };
  const noopStreamClientFactory: EpicStreamClientFactory = () => ({
    applyUpdate: () => undefined,
    awareness: () => undefined,
    applyArtifactRoomUpdate: () => undefined,
    artifactRoomAwareness: () => undefined,
    retryMigration: () => undefined,
    close: () => undefined,
  });
  let session: OpenedStoreForTest;

  /** The epic's record for the copy's chat, persisted under `hostId`. */
  function seedChatRecord(hostId: string): void {
    const chat: ChatProjection = {
      id: NODE.chatId,
      title: NODE.name,
      parentId: null,
      createdAt: 1,
      updatedAt: 2,
      userId: NODE.ownerUserId,
      ownedByViewer: true,
      hostId,
      isTitleEditedByUser: false,
      docResident: null,
      settings: null,
      archivedAt: null,
    };
    session.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
    });
  }

  /** Opens the copy as a tab the way a row does; returns its pane. */
  function openPublishedTab(node: PublishedChatTileRef): string {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, EPIC_ID, "Epic");
    store.openTileInTab(TAB_ID, node);
    const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
    if (root === undefined || root === null) {
      throw new Error("expected a canvas root");
    }
    return collectPanes(root)[0].id;
  }

  /** Every tab of the tab's canvas, in strip order. */
  function openTabs(): readonly EpicCanvasTileRef[] {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (canvas === undefined || canvas.root === null) return [];
    return collectPanes(canvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const ref = canvas.tilesByInstanceId[instanceId];
        return ref === undefined ? [] : [ref];
      }),
    );
  }

  function renderCopy(
    node: PublishedChatTileRef,
    paneId: string,
    witness: RetainingChatServingWitness | null,
  ): void {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <EpicSessionContext value={session}>
        <ChatServingWitnessContext value={witness}>
          <PublishedChatTile
            node={node}
            viewTabId={TAB_ID}
            tileId={paneId}
            isActive
            epicId={EPIC_ID}
          />
        </ChatServingWitnessContext>
      </EpicSessionContext>,
    );
  }

  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    session = openStoreForTest({
      epicId: EPIC_ID,
      userId: NODE.ownerUserId,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    mockUseHostReachability.mockReturnValue(REACHABLE_OWNER);
  });

  afterEach(() => {
    session.dispose();
    resetHostOlderThanDataRefusalsForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("replaces the copy with the owner-bound live chat in the same slot when no pool is configured", async () => {
    environments.pool = false;
    seedChatRecord(NODE.ownerHostId);
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId, null);

    await waitFor(() => {
      expect(openTabs()).toEqual([
        expect.objectContaining({
          type: "chat",
          id: NODE.chatId,
          hostId: NODE.ownerHostId,
        }),
      ]);
    });
    // The copy is gone for good: not a closed tile a reopen gesture or
    // Back/Forward could put back over the live chat.
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("keeps the copy while the reachable owner refuses the epic's store", () => {
    seedChatRecord(NODE.ownerHostId);
    // The tile keys the refusal on the ref's task (the epic, in production).
    recordHostOlderThanDataRefusal({
      hostId: NODE.ownerHostId,
      epicId: NODE.taskId,
      hostVersion: null,
      now: 1,
    });
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId, null);

    expect(openTabs()).toEqual([NODE]);
  });

  it("keeps the copy when the epic holds no record for the chat under that owner", () => {
    // A record the id matches but another host persisted: a fork clone, or
    // a cloud-only row - not proof the owner holds this chat live.
    seedChatRecord("another-host");
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId, null);

    expect(openTabs()).toEqual([NODE]);
  });

  it("keeps the copy when the owner is the host serving it", () => {
    seedChatRecord(SAME_HOST_NODE.ownerHostId);
    const paneId = openPublishedTab(SAME_HOST_NODE);

    renderCopy(SAME_HOST_NODE, paneId, null);

    expect(openTabs()).toEqual([SAME_HOST_NODE]);
  });

  it("converts for an unreachable owner that is a team sandbox at rest, as the row opens it live", async () => {
    environments.pool = true;
    seedChatRecord(NODE.ownerHostId);
    const sandboxRow = remoteEntry(NODE.ownerHostId, {
      ...sandboxFacts("team-1"),
      state: "suspended",
    });
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) =>
          hostId === sandboxRow.hostId ? { ...sandboxRow } : null,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Team sandbox",
    });
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId, WITNESS);

    await waitFor(() => {
      expect(openTabs()).toEqual([
        expect.objectContaining({
          type: "chat",
          id: NODE.chatId,
          hostId: NODE.ownerHostId,
        }),
      ]);
    });
  });
});

describe("TabGroupView with the live and published chat renderers", () => {
  const TAB_ID = "pool-switch-tab";
  const TASK_ID = "task-1";
  const OWNER_NODE: EpicCanvasTileRef = {
    id: "chat-1",
    instanceId: "pool-switch-owner-instance",
    type: "chat",
    name: "Pool served chat",
    hostId: OWNER_HOST_ID,
    ownerUserId: "u-1",
  };
  const FATAL_INDEX_UNAVAILABLE: Parameters<
    ChatStreamCallbacks["onConnectionStatus"]
  >[1] = {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "CHAT_INDEX_UNAVAILABLE",
      reason: "The chat index is not available.",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
  const FATAL_OWNER_STORE_REFUSAL: Parameters<
    ChatStreamCallbacks["onConnectionStatus"]
  >[1] = {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "HOST_OLDER_THAN_DATA",
      reason: "The owner cannot open this epic's store.",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
  const PRODUCER_CHAT_INVALID_FATAL: Parameters<
    ChatStreamCallbacks["onConnectionStatus"]
  >[1] = {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "CHAT_INVALID",
      reason: `CHAT_INVALID: Chat '${OWNER_NODE.id}' could not be read from persisted state.`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
  const REMOTE_POOL_INCOMPATIBLE_DETAILS: FatalErrorDetails = {
    code: "INCOMPATIBLE",
    reason: "Incompatible methods: chat.subscribe",
    incompatibleMethods: [
      {
        method: "chat.subscribe",
        clientCanonical: chatSubscribeV18.schemaVersion,
        hostCanonical: chatSubscribeV17.schemaVersion,
        blocking: "host-missing-method",
      },
    ],
    upgradeGuidance: {
      clientShouldUpgrade: false,
      hostShouldUpgrade: true,
    },
  };
  const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
    applyUpdate: () => undefined,
    awareness: () => undefined,
    applyArtifactRoomUpdate: () => undefined,
    artifactRoomAwareness: () => undefined,
    retryMigration: () => undefined,
    close: () => undefined,
  });
  interface CanvasAuthorityFixture {
    readonly authority: TestAuthority;
    readonly reporterId: string;
    readonly incarnationId: string;
    ownerSessionId: string;
  }
  interface PendingPoolCopyRead {
    readonly pool: ReadyPoolSessionFixture;
    readonly poolHandle: ChatSessionStoreHandle;
    readonly authority: CanvasAuthorityFixture;
    readonly notificationIdsBefore: readonly string[];
    readonly notificationIdsAtFatalClose: readonly string[] | null;
    readonly deferred: DeferredCloudChatHead;
  }
  let session: OpenedStoreForTest;
  let canvasStreamCallbacks: ChatStreamCallbacks[] = [];
  let poolSessionFixtures: ReadyPoolSessionFixture[] = [];
  let setPoolDirectoryEntryForTest:
    | ((entry: PoolHostDirectoryEntry | null) => void)
    | null = null;
  let canvasServingWitness: RetainingChatServingWitness | null = null;
  const poolAtRestWitness: RetainingChatServingWitness = {
    verdictFor: () => "at-rest",
    subscribe: () => () => undefined,
    retain: () => () => undefined,
    reopen: () => undefined,
    servingFor: () => null,
  };
  const noCloudChatChildren: readonly UnifiedCloudChatEntry[] = [];
  const noCloudChatExpansion: CloudChatRowExpansion = {
    subscribe: () => () => undefined,
    isExpanded: () => false,
    toggleExpanded: () => undefined,
  };

  type PoolDirectoryListener = Parameters<
    HostRuntimeBinding<HostRpcRegistry>["directory"]["onChange"]
  >[0];

  function installMutablePoolDirectoryAdapter(): void {
    if (accountBinding === null) {
      throw new Error("expected the host directory binding");
    }
    const source = accountBinding.directory;
    const initial = source.findById(POOL_ID);
    if (initial === null || !isPoolHostDirectoryEntry(initial)) {
      throw new Error("expected the build's pool directory entry");
    }
    let poolEntry: PoolHostDirectoryEntry | null = initial;
    const listeners = new Set<PoolDirectoryListener>();
    const directory = new Proxy(source, {
      get(target, property) {
        if (property === "findById") {
          return (hostId: string): HostDirectoryEntry | null =>
            hostId === POOL_ID ? poolEntry : target.findById(hostId);
        }
        if (property === "onChange") {
          return (listener: PoolDirectoryListener) => {
            const sourceSubscription = target.onChange(listener);
            listeners.add(listener);
            return {
              dispose: () => {
                listeners.delete(listener);
                sourceSubscription.dispose();
              },
            };
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        const boundValue: unknown = value.bind(target);
        return boundValue;
      },
    });
    accountBinding = { ...accountBinding, directory };
    setPoolDirectoryEntryForTest = (entry) => {
      poolEntry = entry;
      const entries = source.snapshot();
      const localEntry = entries.find((row) => row.kind === "local") ?? null;
      for (const listener of [...listeners]) listener(entries, localEntry);
    };
  }

  function currentPoolDirectoryEntry(): PoolHostDirectoryEntry {
    const entry = accountBinding?.directory.findById(POOL_ID);
    if (
      entry === null ||
      entry === undefined ||
      !isPoolHostDirectoryEntry(entry)
    ) {
      throw new Error("expected the current pool directory entry");
    }
    return entry;
  }

  function currentPoolCredentials(): {
    readonly userId: string;
    readonly bearer: RequestContext["credentials"];
  } {
    const client = accountBinding?.hostClient;
    const context = client?.getRequestContext();
    const userId = client?.getRequestContextUserId() ?? null;
    if (
      client === undefined ||
      context === null ||
      context === undefined ||
      userId === null
    ) {
      throw new Error("expected the signed-in pool transport context");
    }
    return { userId, bearer: context.credentials };
  }

  async function mountReadyPoolSession(
    chatSubscribeVersion: SchemaVersion | null,
  ): Promise<ReadyPoolSessionFixture> {
    const { userId, bearer } = currentPoolCredentials();
    const fixture = await mountReadyRemoteSession({
      entry: currentPoolDirectoryEntry(),
      userId,
      bearer,
      chatSubscribeVersion,
    });
    poolSessionFixtures.push(fixture);
    return fixture;
  }

  function mountPoolSession(
    entry: PoolHostDirectoryEntry,
    chatSubscribeVersion: SchemaVersion | null,
    authPolicy: "durable" | "one-shot",
    autoAcknowledge: boolean,
  ): ReadyPoolSessionFixture {
    const { userId, bearer } = currentPoolCredentials();
    const fixture = mountPoolSessionFixture({
      entry,
      userId,
      bearer,
      chatSubscribeVersion,
      authPolicy,
      autoAcknowledge,
    });
    poolSessionFixtures.push(fixture);
    return fixture;
  }

  async function waitForPoolReady(
    fixture: ReadyPoolSessionFixture,
  ): Promise<void> {
    await waitFor(() => expect(fixture.transport.session.isReady()).toBe(true));
  }

  function retirePoolSessionFixtures(): void {
    for (const fixture of poolSessionFixtures) fixture.close();
    poolSessionFixtures = [];
    retireAllRemoteSessions();
  }

  async function renegotiateCurrentPoolSession(
    version: SchemaVersion | null,
  ): Promise<ReadyPoolSessionFixture> {
    const entry = currentPoolDirectoryEntry();
    const fixture = poolSessionFixtures.find(
      (candidate) =>
        candidate.entry.websocketUrl === entry.websocketUrl &&
        candidate.authPolicy === "durable",
    );
    if (fixture === undefined) {
      throw new Error("expected the current durable pool session");
    }
    const prior = fixture.currentHandshake();
    fixture.setChatSubscribeVersion(version);
    fixture.dropLive();
    await waitFor(() => {
      expect(fixture.transport.session.isReady()).toBe(true);
      expect(fixture.currentHandshake()).not.toBe(prior);
    });
    return fixture;
  }

  function PoolCanvasBody(): ReactNode {
    const canvas = useEpicCanvasStore((state) => state.canvasByTabId[TAB_ID]);
    const root = canvas?.root ?? null;
    if (root === null) return null;
    const [pane] = collectPanes(root);
    return <TabGroupView epicId={TASK_ID} tabId={TAB_ID} pane={pane} />;
  }

  function renderCanvas(): RenderResult {
    return renderCanvasWithCloudChatRow(false);
  }

  function renderCanvasWithCloudChatRow(
    includeCloudChatRow: boolean,
  ): RenderResult {
    return render(canvasTree(includeCloudChatRow));
  }

  function canvasTree(includeCloudChatRow: boolean): ReactNode {
    if (accountBinding === null) {
      throw new Error("expected the canvas host binding");
    }
    return (
      <TestRouterProvider>
        <HostRuntimeContext.Provider value={accountBinding}>
          <EpicSessionContext value={session}>
            <EpicSessionHostClientContext value={runtimeClient()}>
              <ChatServingWitnessContext value={canvasServingWitness}>
                <PaneVisibilityContext value>
                  <TabBodySelectedContext value>
                    <TooltipProvider>
                      {includeCloudChatRow && cloudResolverFixture !== null ? (
                        <TaskHostsViewContext value={{ kind: "none" }}>
                          <EpicSidebarCloudChatRow
                            chat={cloudResolverFixture.summary}
                            childEntries={noCloudChatChildren}
                            expansion={noCloudChatExpansion}
                            tabId={TAB_ID}
                            depth={0}
                            selectionMode={false}
                          />
                        </TaskHostsViewContext>
                      ) : null}
                      <PoolCanvasBody />
                    </TooltipProvider>
                  </TabBodySelectedContext>
                </PaneVisibilityContext>
              </ChatServingWitnessContext>
            </EpicSessionHostClientContext>
          </EpicSessionContext>
        </HostRuntimeContext.Provider>
      </TestRouterProvider>
    );
  }

  function installRecordingChatTransport(): void {
    canvasStreamCallbacks = [];
    routeNewChatStreamsToRecordingTransport();
  }

  function routeNewChatStreamsToRecordingTransport(): void {
    __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
      canvasStreamCallbacks.push(callbacks);
      return recordingChatStreamHandle();
    });
  }

  function recordingChatStreamHandle(): ChatStreamClientHandle {
    return {
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      close: () => undefined,
    };
  }

  function createRealPoolChatStreamClient(
    epicId: string,
    chatId: string,
    callbacks: ChatStreamCallbacks,
  ): ChatStreamClient {
    const entry = currentPoolDirectoryEntry();
    const fixture = poolSessionFixtures.find(
      (candidate) =>
        candidate.entry.websocketUrl === entry.websocketUrl &&
        candidate.authPolicy === "durable",
    );
    if (fixture === undefined) {
      throw new Error("no durable peer fixture matches the pool directory");
    }
    const transport = fixture.acquire();
    transport.session.start();
    return new ChatStreamClient({
      wsStreamClient: transport.streamClient,
      epicId,
      chatId,
      callbacks,
    });
  }

  function installRealPoolChatTransport(): void {
    canvasStreamCallbacks = [];
    routeNewChatStreamsToRealPoolTransport();
  }

  function routeNewChatStreamsToRealPoolTransport(): void {
    __setChatStreamClientFactoryForTests((epicId, chatId, callbacks) => {
      canvasStreamCallbacks.push(callbacks);
      return createRealPoolChatStreamClient(epicId, chatId, callbacks);
    });
  }

  function installRealPoolTransportForFirstStream(): void {
    canvasStreamCallbacks = [];
    let realStreamUsed = false;
    __setChatStreamClientFactoryForTests((epicId, chatId, callbacks) => {
      canvasStreamCallbacks.push(callbacks);
      if (!realStreamUsed) {
        realStreamUsed = true;
        return createRealPoolChatStreamClient(epicId, chatId, callbacks);
      }
      return recordingChatStreamHandle();
    });
  }

  function publishAuthoritySnapshot(
    snapshot: SelectionAuthoritySnapshot,
  ): void {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      preferredHostId: snapshot.preferredHostId,
      targetHostId: snapshot.targetHostId,
      effectiveHostId: snapshot.effectiveHostId,
      servingPeer: snapshot.servingPeer,
      noPeerPresentation: snapshot.noPeerPresentation,
      leases: snapshot.leases,
      selectionRevision: snapshot.revision,
    });
  }

  function createCanvasAuthority(
    ownerStatus: "ready" | "dead",
  ): CanvasAuthorityFixture {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost(OWNER_NODE.hostId, "remote")],
      },
      initialIdentityKey: "account-canvas-chat-switch",
      clock,
      poolConfigured: true,
    });
    const reporterId = "canvas-chat-switch-window";
    const ownerSessionId = "canvas-owner-session";
    const attach = authority.engine.attach(reporterId, {
      attachSeq: authority.engine.allocateAttachSeq(reporterId),
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [
        {
          hostId: OWNER_NODE.hostId,
          sessionId: ownerSessionId,
          transportKind: "remote-relay",
        },
        {
          hostId: POOL_ID,
          sessionId: "canvas-pool-session",
          transportKind: "pool-direct",
        },
      ],
    });
    if (!attach.ok) throw new Error("selection authority attach failed");
    const fixture: CanvasAuthorityFixture = {
      authority,
      reporterId,
      incarnationId: attach.incarnationId,
      ownerSessionId,
    };
    handleHostIds.set(
      session,
      ownerStatus === "dead" ? POOL_ID : OWNER_NODE.hostId,
    );
    if (ownerStatus === "dead") markCanvasOwnerDead(fixture);
    const snapshot = authority.engine.snapshot();
    expect(
      snapshot.leases.find((lease) => lease.hostId === OWNER_NODE.hostId)
        ?.status,
    ).toBe(ownerStatus);
    if (ownerStatus === "dead") {
      expect(snapshot.servingPeer).toEqual({ kind: "pool" });
    }
    publishAuthoritySnapshot(snapshot);
    onTestFinished(() => authority.dispose());
    return fixture;
  }

  function markCanvasOwnerDead(fixture: CanvasAuthorityFixture): void {
    const { authority, reporterId, incarnationId, ownerSessionId } = fixture;
    const at = authority.clock.now();
    authority.engine.ingestEvidence(reporterId, incarnationId, {
      kind: "session",
      hostId: OWNER_NODE.hostId,
      sessionId: ownerSessionId,
      transition: "lost",
      transportKind: "remote-relay",
      at,
    });
    for (
      let attempt = 0;
      attempt < CONFIRMED_DEATH_REFUSAL_STREAK;
      attempt += 1
    ) {
      authority.engine.ingestEvidence(reporterId, incarnationId, {
        kind: "dial",
        hostId: OWNER_NODE.hostId,
        attemptId: `canvas-owner-refusal-${attempt}`,
        outcome: "confirmed-refusal",
        transportKind: "remote-relay",
        at,
      });
    }
  }

  function restoreCanvasOwner(fixture: CanvasAuthorityFixture): void {
    const { authority, reporterId, incarnationId } = fixture;
    fixture.ownerSessionId = "canvas-owner-returned-session";
    authority.engine.ingestEvidence(reporterId, incarnationId, {
      kind: "session",
      hostId: OWNER_NODE.hostId,
      sessionId: fixture.ownerSessionId,
      transition: "established",
      transportKind: "remote-relay",
      at: authority.clock.now(),
    });
    const snapshot = authority.engine.snapshot();
    expect(
      snapshot.leases.find((lease) => lease.hostId === OWNER_NODE.hostId)
        ?.status,
    ).toBe("ready");
    publishAuthoritySnapshot(snapshot);
  }

  function canvasHandle(
    node: EpicCanvasTileRef,
    servingPeer: "owner" | "pool",
  ): ChatSessionStoreHandle | null {
    return __getChatSessionRegistryForTests().peek(
      TASK_ID,
      servingPeer === "pool"
        ? { chatId: node.id, tileInstanceId: node.instanceId }
        : node.id,
      node.hostId,
    );
  }

  async function waitForCanvasHandle(
    node: EpicCanvasTileRef,
    servingPeer: "owner" | "pool",
  ): Promise<ChatSessionStoreHandle> {
    await waitFor(() => {
      expect(canvasHandle(node, servingPeer)).not.toBeNull();
    });
    const handle = canvasHandle(node, servingPeer);
    if (handle === null) throw new Error("expected the canvas chat handle");
    return handle;
  }

  function openCanvasChat(node: EpicCanvasTileRef): string {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    store.openTileInTab(TAB_ID, node);
    const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
    if (root === null || root === undefined) {
      throw new Error("expected the pool chat canvas root");
    }
    const [pane] = collectPanes(root);
    return pane.id;
  }

  function publishedCanvasChat(hostId: string): PublishedChatTileRef {
    return makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
      ownerHostId: OWNER_NODE.hostId,
      name: "Published pool chat",
      hostId,
    });
  }

  function canvasChatNode(chatId: string): EpicCanvasTileRef | null {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    return (
      Object.values(canvas?.tilesByInstanceId ?? {}).find(
        (node) => node?.type === "chat" && node.id === chatId,
      ) ?? null
    );
  }

  function seedOwnerRecord(ownerUserId: string, hostId: string): void {
    const chat: ChatProjection = {
      id: OWNER_NODE.id,
      title: OWNER_NODE.name,
      parentId: null,
      createdAt: 1,
      updatedAt: 2,
      userId: ownerUserId,
      ownedByViewer: true,
      hostId,
      isTitleEditedByUser: false,
      docResident: null,
      settings: null,
      archivedAt: null,
    };
    session.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
    });
  }

  function deliverWindow(
    callbacks: ChatStreamCallbacks,
    messageText: string,
  ): void {
    const snapshot = poolWindowSnapshot("u-1", messageText, OWNER_NODE.hostId);
    act(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(snapshot);
      callbacks.onSkeletonChunk(poolWindowSkeleton(snapshot));
    });
  }

  async function startDeferredPoolCopyRead(
    instanceId: string,
  ): Promise<PendingPoolCopyRead> {
    retirePoolSessionFixtures();
    const entry = poolHostDirectoryEntry(
      `wss://pool-deferred-copy-${instanceId}.test/v1/session`,
    );
    if (entry === null) throw new Error("pool test entry must build");
    act(() => setPoolDirectoryEntryForTest?.(entry));
    const pool = mountPoolSession(
      entry,
      chatSubscribeV17.schemaVersion,
      "durable",
      false,
    );
    installRealPoolChatTransport();
    const authority = createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    const deferred = createDeferredCloudChatHead();
    cloudResolverDeferred = deferred;
    await clearChatPartCache(undefined);

    const node = { ...OWNER_NODE, instanceId };
    openCanvasChat(node);
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(
      screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
    );
    const clickedNode = await waitFor(() => {
      const candidate = canvasChatNode(OWNER_NODE.id);
      expect(candidate).not.toBeNull();
      return candidate;
    });
    if (clickedNode === null) throw new Error("expected the clicked chat tile");
    const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
    await waitFor(() => expect(pool.peer.opens).toHaveLength(1));
    let notificationIdsAtFatalClose: readonly string[] | null = null;
    const stopFatalCloseObservation = poolHandle.store.subscribe(() => {
      if (
        notificationIdsAtFatalClose === null &&
        poolHandle.store.getState().fatalClose?.code === "INCOMPATIBLE"
      ) {
        notificationIdsAtFatalClose = [
          ...useAppLocalNotificationsStore.getState().orderedIds,
        ];
      }
    });
    onTestFinished(stopFatalCloseObservation);
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(poolHandle.store.getState().fatalClose?.code).toBe("INCOMPATIBLE");
      expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
    });
    await waitFor(() => {
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      });
    });
    return {
      pool,
      poolHandle,
      authority,
      notificationIdsBefore,
      notificationIdsAtFatalClose,
      deferred,
    };
  }

  function expectOnePoolFailureNotification(
    notificationIdsBefore: readonly string[],
    reason: string | undefined,
  ): void {
    const notifications = useAppLocalNotificationsStore.getState();
    const addedIds = notifications.orderedIds.filter(
      (id) => !notificationIdsBefore.includes(id),
    );
    expect(addedIds).toHaveLength(1);
    const notificationId = addedIds.at(0);
    if (notificationId === undefined) {
      throw new Error("expected the single pool-close notification");
    }
    expect(notifications.byId[notificationId]).toMatchObject({
      kind: "stream.transport.error",
      sourceRef: OWNER_NODE.id,
      message: "Agent stream closed unexpectedly.",
      detail: reason,
    });
  }

  function poolFailureNotificationId(
    notificationIdsBefore: readonly string[],
  ): string {
    const addedId = useAppLocalNotificationsStore
      .getState()
      .orderedIds.filter((id) => !notificationIdsBefore.includes(id))
      .at(0);
    if (addedId === undefined) {
      throw new Error("expected the pool close notification id");
    }
    return addedId;
  }

  function ensureInitialPoolFailureNotification(
    notificationIdsBefore: readonly string[],
  ): string {
    const existingId = useAppLocalNotificationsStore
      .getState()
      .orderedIds.filter((id) => !notificationIdsBefore.includes(id))
      .at(0);
    if (existingId !== undefined) return existingId;

    // Isolate the second attempt's notification policy by starting it with an existing row.
    useAppLocalNotificationsStore.getState().upsertRecurringFailure(
      chatStreamErrorNotification({
        hostId: OWNER_NODE.hostId,
        epicId: TASK_ID,
        chatId: OWNER_NODE.id,
        details: REMOTE_POOL_INCOMPATIBLE_DETAILS,
      }),
    );
    return poolFailureNotificationId(notificationIdsBefore);
  }

  beforeEach(async () => {
    poolSessionFixtures = [];
    setPoolDirectoryEntryForTest = null;
    __resetEpicParkingForTests();
    installLegendListViewportMetrics();
    installLegendListTestClock();
    setLegendListScrollContainerScrollHeightOverride(700);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    mountTeamPageOnPoolBuild(personalPoolSource(), {});
    accountBinding = requireTeamHostBinding();
    accountBinding.hostClient.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-1",
        identity: {
          userId: "u-1",
          username: "Test reader",
          providerHandle: null,
        },
      }),
    );
    const directoryFindById = accountBinding.directory.findById.bind(
      accountBinding.directory,
    );
    vi.spyOn(accountBinding.directory, "findById").mockImplementation(
      (hostId) => {
        if (hostId === OWNER_HOST_ID) return remoteEntry(OWNER_HOST_ID, null);
        if (hostId === LEGACY_TEAM_SANDBOX_HOST_ID) {
          return LEGACY_TEAM_SANDBOX_ROW;
        }
        return directoryFindById(hostId);
      },
    );
    await accountBinding.directory.start();
    installMutablePoolDirectoryAdapter();
    environments.pool = true;
    recordNegotiatedHostMethods(POOL_ID, [
      "epic.resolveCloudChatHead",
      "epic.readCloudChatPart",
    ]);
    recordNegotiatedStreamMethodVersions(
      OWNER_NODE.hostId,
      new Map([["chat.subscribe", chatSubscribeV18.schemaVersion]]),
    );
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Owner's computer",
    });
    transcriptQueryTestState.useRealCloudTranscript = true;
    transcriptQueryTestState.useRealChatSessionView = true;
    installRecordingChatTransport();
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    queryClient.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "u-1",
        userName: "Test reader",
        email: "u1@example.test",
      },
      contextMetadata: { userId: "u-1", username: "Test reader" },
    });
    await mountReadyPoolSession(chatSubscribeV18.schemaVersion);
    cloudResolverFixture = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [FIRST_COHORT],
    });
    session = openStoreForTest({
      epicId: TASK_ID,
      userId: "u-1",
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    seedOwnerRecord("u-1", OWNER_NODE.hostId);
  });

  afterEach(() => {
    restoreLegendListTestClock();
    setEpicSurfaceVisibility(TASK_ID, TAB_ID, true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    session.dispose();
    __setChatStreamClientFactoryForTests(null);
    __getChatSessionRegistryForTests().disposeForEpic(TASK_ID);
    for (const fixture of poolSessionFixtures) fixture.close();
    poolSessionFixtures = [];
    retireAllRemoteSessions();
    setPoolDirectoryEntryForTest = null;
    canvasStreamCallbacks = [];
    accountBinding = null;
    canvasServingWitness = null;
    __resetAppLocalNotificationsStoreForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("reads the clicked owner on a cold off-switch, rejects the other row, and opens windows after reopening", async () => {
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    expect(accountBinding?.directory.hasConcludedDiscovery()).toBe(true);
    expect(
      accountBinding?.directory.findById(OWNER_NODE.hostId),
    ).not.toBeNull();
    expect(accountBinding?.directory.findById(POOL_ID)).not.toBeNull();
    const firstNode = { ...OWNER_NODE, instanceId: "cold-pool-instance" };
    const paneId = openCanvasChat(firstNode);
    renderCanvas();
    await advanceLegendListTime(0);
    expect(canvasStreamCallbacks).toHaveLength(1);
    const coldPool = await waitForCanvasHandle(firstNode, "pool");
    expect(coldPool.servingHostId).toBe(POOL_ID);
    expect(canvasStreamCallbacks).toHaveLength(1);
    const coldCallbacks = canvasStreamCallbacks[0];
    cloudResolverOwnerUserId = "different-owner";
    const poolHandshake = poolSessionFixtures.at(0)?.currentHandshake();
    if (poolHandshake === null || poolHandshake === undefined) {
      throw new Error("expected the ready pool handshake for the cold refusal");
    }
    const onPoolStreamHandshake = coldCallbacks.onPoolStreamHandshake;
    if (onPoolStreamHandshake === undefined) {
      throw new Error("expected the pool handshake callback");
    }
    act(() => {
      onPoolStreamHandshake(poolHandshake);
      coldCallbacks.onConnectionStatus("open", null, null, null);
      coldCallbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(coldPool.store.getState().fatalClose).toMatchObject({
      code: "CHAT_INDEX_UNAVAILABLE",
    });
    seedOwnerRecord("projected-owner-after-open", OWNER_NODE.hostId);
    await advanceLegendListTime(0);

    await waitFor(() =>
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      }),
    );

    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "This chat could not be identified",
      ),
    );
    expect(screen.queryByText("here is the change")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );

    cloudResolverOwnerUserId = null;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(screen.queryByText("This chat could not be identified")).toBeNull();

    const reopenedNode = {
      ...OWNER_NODE,
      instanceId: "reopened-pool-instance",
    };
    const streamsBeforeReopen = canvasStreamCallbacks.length;
    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(TAB_ID, paneId, firstNode.instanceId);
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, reopenedNode);
    });
    await advanceLegendListTime(0);
    const reopenedPool = await waitForCanvasHandle(reopenedNode, "pool");
    expect(reopenedPool.servingHostId).toBe(POOL_ID);
    expect(canvasStreamCallbacks).toHaveLength(streamsBeforeReopen + 1);
    const reopenedCallbacks = canvasStreamCallbacks[streamsBeforeReopen];
    deliverWindow(reopenedCallbacks, "New pool window after reopening");
    expect(
      await screen.findByText("New pool window after reopening"),
    ).not.toBeNull();
    expect(reopenedPool.store.getState()).toMatchObject({
      connectionStatus: "open",
      snapshotLoaded: true,
      access: { ownerUserId: "u-1" },
    });
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("restores a saved live tile through the pool published copy when the ready pool lacks chat.subscribe", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    const savedLiveNode = {
      ...OWNER_NODE,
      instanceId: "restored-live-pool-chat",
    };
    openCanvasChat(savedLiveNode);
    renderCanvas();
    await advanceLegendListTime(0);

    expect(canvasChatNode(savedLiveNode.id)).toMatchObject({
      type: "chat",
      id: OWNER_NODE.id,
      instanceId: savedLiveNode.instanceId,
    });
    await waitFor(() => {
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      });
    });
    await waitFor(() => expect(cloudPartRequests.length).toBeGreaterThan(0));
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it("reports the pool incompatibility when the complete-identity copy read is unusable", async () => {
    retirePoolSessionFixtures();
    const entry = poolHostDirectoryEntry(
      "wss://pool-unusable-copy.test/v1/session",
    );
    if (entry === null) throw new Error("pool test entry must build");
    act(() => setPoolDirectoryEntryForTest?.(entry));
    const pool = mountPoolSession(
      entry,
      chatSubscribeV17.schemaVersion,
      "durable",
      false,
    );
    installRealPoolChatTransport();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    cloudReadUnsupportedMethod = "epic.resolveCloudChatHead";
    await clearChatPartCache(undefined);
    const node = { ...OWNER_NODE, instanceId: "unusable-pool-copy-read" };
    openCanvasChat(node);
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(
      screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
    );

    const clickedNode = await waitFor(() => {
      const candidate = canvasChatNode(OWNER_NODE.id);
      expect(candidate).not.toBeNull();
      return candidate;
    });
    if (clickedNode === null) throw new Error("expected the clicked chat tile");
    expect(clickedNode).toMatchObject({
      id: OWNER_NODE.id,
      instanceId: node.instanceId,
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
    const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
    await waitFor(() => expect(pool.peer.opens).toHaveLength(1));
    expect(pool.peer.subscribeFrames).toHaveLength(0);
    let notificationIdsAtFatalClose: readonly string[] | null = null;
    const stopFatalCloseObservation = poolHandle.store.subscribe(() => {
      if (
        notificationIdsAtFatalClose === null &&
        poolHandle.store.getState().fatalClose?.code === "INCOMPATIBLE"
      ) {
        notificationIdsAtFatalClose = [
          ...useAppLocalNotificationsStore.getState().orderedIds,
        ];
      }
    });
    onTestFinished(stopFatalCloseObservation);
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(poolHandle.store.getState().fatalClose?.code).toBe("INCOMPATIBLE");
      expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
    });
    expect(notificationIdsAtFatalClose).toHaveLength(
      notificationIdsBefore.length + 1,
    );
    const fatalClose = poolHandle.store.getState().fatalClose;
    expect(fatalClose?.reason).toBe(
      "Stream method 'chat.subscribe' is not compatible with the host",
    );
    expect(await screen.findByText("Could not reach the cloud")).not.toBeNull();
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });

    expectOnePoolFailureNotification(notificationIdsBefore, fatalClose?.reason);
    const notifications = useAppLocalNotificationsStore.getState();
    const notificationId = notifications.orderedIds
      .filter((id) => !notificationIdsBefore.includes(id))
      .at(0);
    if (notificationId === undefined) {
      throw new Error("expected the baseline pool-close notification");
    }
    expect(notifications.byId[notificationId]).toMatchObject({
      kind: "stream.transport.error",
      sourceRef: OWNER_NODE.id,
      message: "Agent stream closed unexpectedly.",
      detail: fatalClose?.reason,
    });
  });

  it("reports the refused pool close before applying status, then keeps the readable copy without a duplicate row", async () => {
    const read = vi.spyOn(cloudChatReader, "readCloudChat");
    onTestFinished(() => read.mockRestore());
    const pending = await startDeferredPoolCopyRead("deferred-readable-copy");
    const readResult = read.mock.results.at(0);
    if (readResult?.type !== "return") {
      throw new Error("expected the published copy read to start");
    }
    const fatalReason = pending.poolHandle.store.getState().fatalClose?.reason;
    if (fatalReason === undefined) {
      throw new Error("expected the pool incompatibility reason");
    }
    const notificationIdsAtFatalClose = pending.notificationIdsAtFatalClose;
    if (notificationIdsAtFatalClose === null) {
      throw new Error("expected the close notification before stream status");
    }
    expect(notificationIdsAtFatalClose).toHaveLength(
      pending.notificationIdsBefore.length + 1,
    );
    expectOnePoolFailureNotification(
      pending.notificationIdsBefore,
      fatalReason,
    );
    const notificationIdsAfterClose = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];

    await advanceLegendListTime(TILE_CONTENT_BUDGET_MS);
    const cloudPartRequestsAtTimeout = [...cloudPartRequests];

    const fixture = cloudResolverFixture;
    if (fixture === null)
      throw new Error("expected the published chat fixture");
    // The fake list clock can advance before Web Crypto finishes the read.
    await act(async () => {
      pending.deferred.resolve(servingBehaviour(fixture).resolve());
      await readResult.value;
    });
    expect(cloudPartRequests.length).toBeGreaterThan(0);
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(cloudPartRequestsAtTimeout).toEqual([]);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsAfterClose,
    );
  });

  it("does not read credentials or add pool listeners while the directory has no pool row", async () => {
    const binding = accountBinding;
    if (binding === null) throw new Error("expected the host runtime binding");
    const entry = currentPoolDirectoryEntry();
    const contextReader = vi.spyOn(binding.hostClient, "getRequestContext");
    const clientSubscriptions = vi.spyOn(binding.hostClient, "onChange");
    const capabilityReads = vi.spyOn(
      durablePoolTransport,
      "readReadyDurablePoolHandshake",
    );
    const readinessSubscriptions = vi.spyOn(
      poolReadiness,
      "subscribeRemoteSessionReadiness",
    );
    act(() => setPoolDirectoryEntryForTest?.(null));
    createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "missing-pool-capability-row" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(contextReader).not.toHaveBeenCalled();
    expect(capabilityReads).not.toHaveBeenCalled();
    // The identity and feedback-draft observers account for these two calls.
    expect(clientSubscriptions).toHaveBeenCalledTimes(2);
    // Ten existing host/owner capability observers do not depend on this row.
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);

    act(() => setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(capabilityReads).toHaveBeenCalled());
    expect(contextReader).toHaveBeenCalled();
    expect(clientSubscriptions).toHaveBeenCalledTimes(3);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(11);
  });

  it("reads a relevant pool's missing auth context without registering capability listeners", async () => {
    const binding = accountBinding;
    if (binding === null) throw new Error("expected the host runtime binding");
    const client = binding.hostClient;
    const entry = currentPoolDirectoryEntry();
    const contextReader = vi.spyOn(client, "getRequestContext");
    const clientSubscriptions = vi.spyOn(client, "onChange");
    const capabilityReads = vi.spyOn(
      durablePoolTransport,
      "readReadyDurablePoolHandshake",
    );
    const readinessSubscriptions = vi.spyOn(
      poolReadiness,
      "subscribeRemoteSessionReadiness",
    );
    client.setRequestContext(null);
    act(() => setPoolDirectoryEntryForTest?.(null));
    createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "missing-pool-auth-context" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(contextReader).not.toHaveBeenCalled();
    expect(capabilityReads).not.toHaveBeenCalled();
    expect(clientSubscriptions).toHaveBeenCalledTimes(2);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);

    act(() => setPoolDirectoryEntryForTest?.(entry));
    await waitFor(() => expect(contextReader).toHaveBeenCalled());
    expect(capabilityReads).not.toHaveBeenCalled();
    expect(clientSubscriptions).toHaveBeenCalledTimes(2);
    expect(readinessSubscriptions).toHaveBeenCalledTimes(10);
  });

  it.each([
    { route: "proactively selected", refusesPoolStream: false },
    { route: "selected after a pool refusal", refusesPoolStream: true },
  ])(
    "retires the $route fallback after owner proof, including during owner retry",
    async ({ refusesPoolStream }) => {
      if (!refusesPoolStream) {
        await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
        installRealPoolTransportForFirstStream();
      }
      const authority = createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      const node = {
        ...OWNER_NODE,
        instanceId: refusesPoolStream
          ? "owner-proof-after-pool-refusal"
          : "owner-proof-after-proactive-copy",
      };
      openCanvasChat(node);
      const rendered = renderCanvas();
      await advanceLegendListTime(0);

      if (refusesPoolStream) {
        const poolHandle = await waitForCanvasHandle(node, "pool");
        const poolCallbacks = canvasStreamCallbacks.at(0);
        if (poolCallbacks === undefined) {
          throw new Error("expected the refused pool stream callback");
        }
        const poolHandshake = poolSessionFixtures.at(0)?.currentHandshake();
        if (poolHandshake === null || poolHandshake === undefined) {
          throw new Error("expected the ready pool handshake for the refusal");
        }
        const onPoolStreamHandshake = poolCallbacks.onPoolStreamHandshake;
        if (onPoolStreamHandshake === undefined) {
          throw new Error("expected the pool handshake callback");
        }
        act(() => {
          onPoolStreamHandshake(poolHandshake);
          poolCallbacks.onConnectionStatus("open", null, null, null);
          poolCallbacks.onConnectionStatus(
            "closed",
            FATAL_INDEX_UNAVAILABLE,
            null,
            null,
          );
        });
        expect(poolHandle.store.getState().poolCopyRefusal).not.toBeNull();
      }

      expect(await screen.findByText("here is the change")).not.toBeNull();
      const callbacksBeforeOwnerReturns = canvasStreamCallbacks.length;

      act(() => restoreCanvasOwner(authority));

      expect(await screen.findByText("here is the change")).not.toBeNull();
      await waitFor(() => {
        expect(canvasStreamCallbacks).toHaveLength(
          callbacksBeforeOwnerReturns + 1,
        );
      });
      const ownerHandle = await waitForCanvasHandle(node, "owner");
      expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
      expect(ownerHandle.store.getState().snapshotLoaded).toBe(false);
      const ownerCallbacks = canvasStreamCallbacks.at(-1);
      if (ownerCallbacks === undefined) {
        throw new Error("expected the owner probe stream callback");
      }

      const ownerSnapshotText =
        "The current owner snapshot proves this chat is live";
      deliverWindow(ownerCallbacks, ownerSnapshotText);
      await waitFor(() => {
        const state = ownerHandle.store.getState();
        expect(state.snapshotLoaded).toBe(true);
        expect(state.transcriptBaselineEpoch).toBe(state.connectionEpoch);
      });
      expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      expect(canvasStreamCallbacks).toHaveLength(
        callbacksBeforeOwnerReturns + 1,
      );

      const liveRoot = rendered.container.querySelector(
        `div[data-node-id="${OWNER_NODE.id}"]`,
      );
      if (liveRoot === null) {
        throw new Error("expected the mounted owner chat root");
      }
      expect(liveRoot.getAttribute("data-node-id")).toBe(OWNER_NODE.id);
      const callbacksBeforeRetry = canvasStreamCallbacks.length;
      act(() => ownerHandle.store.getState().retry());
      await waitFor(() => {
        expect(canvasStreamCallbacks).toHaveLength(callbacksBeforeRetry + 1);
      });
      expect(
        rendered.container.querySelector(
          `div[data-node-id="${OWNER_NODE.id}"]`,
        ),
      ).toBe(liveRoot);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      const retryCallbacks = canvasStreamCallbacks.at(-1);
      if (retryCallbacks === undefined) {
        throw new Error("expected the owner retry stream callback");
      }
      const retrySnapshotText = "The owner snapshot after retry stays live";
      deliverWindow(retryCallbacks, retrySnapshotText);
      expect(await screen.findByText(retrySnapshotText)).not.toBeNull();
      expect(
        rendered.container.querySelector(
          `div[data-node-id="${OWNER_NODE.id}"]`,
        ),
      ).toBe(liveRoot);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
    },
  );

  it("does not report a computer owner probe failure before the copy is adopted", async () => {
    const pending = await startDeferredPoolCopyRead(
      "owner-probe-fails-before-adoption",
    );
    const fixture = cloudResolverFixture;
    if (fixture === null) {
      throw new Error("expected the published chat fixture");
    }
    pending.deferred.resolve(servingBehaviour(fixture).resolve());
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const notificationIdsBeforeOwnerProbe = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];

    installRecordingChatTransport();
    act(() => restoreCanvasOwner(pending.authority));
    await waitFor(() => expect(canvasStreamCallbacks).toHaveLength(1));
    const node = canvasChatNode(OWNER_NODE.id);
    if (node === null) throw new Error("expected the clicked live tile");
    const ownerHandle = await waitForCanvasHandle(node, "owner");
    const ownerCallbacks = canvasStreamCallbacks.at(0);
    if (ownerCallbacks === undefined) {
      throw new Error("expected the computer owner probe stream callback");
    }
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    await waitFor(() => {
      expect(ownerHandle.store.getState().fatalClose?.code).toBe(
        "HOST_OLDER_THAN_DATA",
      );
    });
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBeforeOwnerProbe,
    );
    expect(await screen.findByText("here is the change")).not.toBeNull();
  });

  it.each([
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: true,
      postAdoptionFailure: false,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: true,
    },
    {
      arrival: "A refusal first",
      candidatePolicy: "one-shot" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "B ready first",
      candidatePolicy: "durable" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
    {
      arrival: "B ready first",
      candidatePolicy: "one-shot" as const,
      backgroundFailure: false,
      postAdoptionFailure: false,
    },
  ])(
    "reconciles the clicked pool tile when $candidatePolicy B becomes ready with $arrival (background failure: $backgroundFailure, after-adoption failure: $postAdoptionFailure)",
    async ({
      arrival,
      candidatePolicy,
      backgroundFailure,
      postAdoptionFailure,
    }) => {
      retirePoolSessionFixtures();
      const poolAEntry = poolHostDirectoryEntry(
        "wss://pool-prior.test/v1/session",
      );
      const poolBEntry = poolHostDirectoryEntry(
        "wss://pool-current.test/v1/session",
      );
      if (poolAEntry === null || poolBEntry === null) {
        throw new Error("pool test entries must build");
      }
      act(() => setPoolDirectoryEntryForTest?.(poolAEntry));
      useAppLocalNotificationsStore.getState().activateIdentity("u-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      const poolA = mountPoolSession(
        poolAEntry,
        chatSubscribeV17.schemaVersion,
        "durable",
        false,
      );
      installRealPoolChatTransport();
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
      renderCanvasWithCloudChatRow(true);
      await advanceLegendListTime(0);

      fireEvent.click(
        screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
      );
      await waitFor(() => {
        expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
          type: "chat",
          id: OWNER_NODE.id,
          hostId: OWNER_NODE.hostId,
          ownerUserId: "u-1",
        });
      });
      const clickedNode = canvasChatNode(OWNER_NODE.id);
      if (clickedNode === null) {
        throw new Error("expected the sidebar click to persist a live tile");
      }
      const poolHandle = await waitForCanvasHandle(clickedNode, "pool");
      expect(poolHandle.servingHostId).toBe(POOL_ID);
      await waitFor(() => expect(poolA.peer.opens).toHaveLength(1));
      expect(poolA.peer.subscribeFrames).toHaveLength(0);
      let refusedPoolCopyObserved = false;
      let notificationIdsAtFatalClose: readonly string[] | null = null;
      const stopPoolObservation = poolHandle.store.subscribe(() => {
        const state = poolHandle.store.getState();
        if (
          state.fatalClose?.code === "INCOMPATIBLE" &&
          state.poolCopyRefusal !== null
        ) {
          refusedPoolCopyObserved = true;
          notificationIdsAtFatalClose ??= [
            ...useAppLocalNotificationsStore.getState().orderedIds,
          ];
        }
      });
      onTestFinished(stopPoolObservation);

      const makePoolBReady = async (): Promise<ReadyPoolSessionFixture> => {
        act(() => setPoolDirectoryEntryForTest?.(poolBEntry));
        const fixture = mountPoolSession(
          poolBEntry,
          chatSubscribeV18.schemaVersion,
          candidatePolicy,
          true,
        );
        fixture.start();
        await waitForPoolReady(fixture);
        return fixture;
      };

      const expectNoEarlySubscribe = (
        fixture: ReadyPoolSessionFixture | null,
      ): void => {
        if (fixture !== null) {
          expect(fixture.peer.subscribeFrames).toHaveLength(0);
        }
      };

      const expectOrdinaryFailure = (
        idsAtFatalClose: readonly string[] | null | undefined,
        reason: string | undefined,
      ): void => {
        if (backgroundFailure || postAdoptionFailure) return;
        if (idsAtFatalClose !== undefined) {
          expect(idsAtFatalClose).toHaveLength(
            notificationIdsBefore.length + 1,
          );
        }
        expectOnePoolFailureNotification(notificationIdsBefore, reason);
      };

      const proveBackgroundRetryStaysRead = async (
        candidatePool: ReadyPoolSessionFixture,
        streamId: number,
      ): Promise<void> => {
        const notificationId = ensureInitialPoolFailureNotification(
          notificationIdsBefore,
        );
        const notifications = useAppLocalNotificationsStore.getState();
        const initialFailure = notifications.byId[notificationId];
        expect(initialFailure).toBeDefined();
        const existingRowIds = [...notifications.orderedIds];
        act(() =>
          useAppLocalNotificationsStore
            .getState()
            .markAsRead(notificationId, Date.now()),
        );
        const readFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(readFailure).toBeDefined();
        expect(readFailure.readAt).not.toBeNull();

        const currentPoolHandle = await waitForCanvasHandle(
          clickedNode,
          "pool",
        );
        const poolBHandshake = candidatePool.currentHandshake();
        if (poolBHandshake === null) {
          throw new Error("expected B's ready pool handshake");
        }
        let poolBAttemptOpened = false;
        const stopPoolBObservation = currentPoolHandle.store.subscribe(() => {
          const state = currentPoolHandle.store.getState();
          if (
            state.poolStreamHandshake === poolBHandshake &&
            state.connectionStatus === "open"
          ) {
            poolBAttemptOpened = true;
          }
        });
        onTestFinished(stopPoolBObservation);
        act(() =>
          candidatePool.sendStreamFatal(
            streamId,
            REMOTE_POOL_INCOMPATIBLE_DETAILS,
          ),
        );
        await waitFor(() => {
          const state = currentPoolHandle.store.getState();
          expect(state.poolStreamHandshake).toBe(poolBHandshake);
          expect(state.fatalClose?.reason).toBe(
            REMOTE_POOL_INCOMPATIBLE_DETAILS.reason,
          );
        });
        expect(poolBAttemptOpened).toBe(false);
        expect(
          useAppLocalNotificationsStore.getState().byId[notificationId],
        ).toEqual(readFailure);
        expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(0);
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
          existingRowIds,
        );
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(poolA.peer.subscribeFrames).toHaveLength(0);
        expect(candidatePool.peer.subscribeFrames).toHaveLength(1);
      };

      const proveAdoptedFailureRefreshes = async (
        candidatePool: ReadyPoolSessionFixture,
        streamId: number,
        currentPoolHandle: ChatSessionStoreHandle,
      ): Promise<void> => {
        const notificationId = ensureInitialPoolFailureNotification(
          notificationIdsBefore,
        );
        const priorFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(priorFailure).toBeDefined();
        expect(currentPoolHandle.store.getState()).toMatchObject({
          connectionStatus: "open",
          snapshotLoaded: true,
          poolCopyRefusal: null,
        });
        act(() =>
          useAppLocalNotificationsStore
            .getState()
            .markAsRead(notificationId, Date.now()),
        );
        const readFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(readFailure).toBeDefined();
        act(() =>
          candidatePool.sendStreamFatal(
            streamId,
            REMOTE_POOL_INCOMPATIBLE_DETAILS,
          ),
        );
        await waitFor(() => {
          const state = currentPoolHandle.store.getState();
          expect(state.poolStreamHandshake).toBe(
            candidatePool.currentHandshake(),
          );
          expect(state.fatalClose?.reason).toBe(
            REMOTE_POOL_INCOMPATIBLE_DETAILS.reason,
          );
        });
        const refreshedFailure =
          useAppLocalNotificationsStore.getState().byId[notificationId];
        expect(refreshedFailure.readAt).toBeNull();
        expect(refreshedFailure.updatedAt).toBeGreaterThanOrEqual(
          readFailure.updatedAt,
        );
        expect(useAppLocalNotificationsStore.getState().unreadCount).toBe(1);
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([
          notificationId,
        ]);
      };

      const poolBBeforeA =
        arrival === "B ready first" ? await makePoolBReady() : null;
      expectNoEarlySubscribe(poolBBeforeA);
      act(() => poolA.acknowledgeOpen());
      await waitFor(() => expect(refusedPoolCopyObserved).toBe(true));
      const poolRefusalReason = poolHandle.store.getState().fatalClose?.reason;
      expectOrdinaryFailure(notificationIdsAtFatalClose, poolRefusalReason);
      await waitFor(() => {
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        });
      });
      await waitFor(() => expect(cloudPartRequests.length).toBeGreaterThan(0));
      expect(await screen.findByText("here is the change")).not.toBeNull();
      expectOrdinaryFailure(undefined, poolRefusalReason);

      const poolB = poolBBeforeA ?? (await makePoolBReady());
      expect(poolA.transport.session).not.toBe(poolB.transport.session);
      expect(poolB.currentHandshake()?.get("chat.subscribe")).toEqual(
        chatSubscribeV18.schemaVersion,
      );

      const { userId, bearer } = currentPoolCredentials();
      const durableCandidate = readReadyDurablePoolHandshake(
        poolB.entry,
        userId,
        bearer,
      );
      if (candidatePolicy === "durable") {
        expect(durableCandidate).toBe(poolB.currentHandshake());
        await waitFor(() => expect(poolB.peer.subscribeFrames).toHaveLength(1));
        const subscribe = poolB.peer.subscribeFrames.at(0);
        if (subscribe === undefined) {
          throw new Error("expected B's one chat.subscribe frame");
        }
        expect(subscribe.json.method).toBe("chat.subscribe");
        if (backgroundFailure) {
          await proveBackgroundRetryStaysRead(poolB, subscribe.streamId);
          return;
        }
        const snapshot = poolWindowSnapshot(
          "u-1",
          "The selected B stream is live",
          OWNER_NODE.hostId,
        );
        poolB.sendStreamFrame(subscribe.streamId, { ...snapshot });
        poolB.sendStreamFrame(subscribe.streamId, {
          ...poolWindowSkeleton(snapshot),
        });
        expect(
          await screen.findByText("The selected B stream is live"),
        ).not.toBeNull();
        const currentPoolHandle = await waitForCanvasHandle(
          clickedNode,
          "pool",
        );
        expect(currentPoolHandle.store.getState().poolCopyRefusal).toBeNull();
        expect(poolA.peer.subscribeFrames).toHaveLength(0);
        expect(poolB.peer.subscribeFrames).toHaveLength(1);
        if (!postAdoptionFailure) {
          expectOnePoolFailureNotification(
            notificationIdsBefore,
            poolRefusalReason,
          );
        }
        if (postAdoptionFailure) {
          await proveAdoptedFailureRefreshes(
            poolB,
            subscribe.streamId,
            currentPoolHandle,
          );
        }
      } else {
        expect(durableCandidate).toBeNull();
        expect(poolB.peer.subscribeFrames).toHaveLength(0);
        expect(canvasStreamCallbacks).toHaveLength(1);
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(screen.queryByTestId("chat-tile-host-update")).toBeNull();
        expectOnePoolFailureNotification(
          notificationIdsBefore,
          poolRefusalReason,
        );
      }
    },
  );

  it.each([
    {
      order: "owner snapshot before replacement OPEN",
      ownerFirst: true,
      ownerFatalBeforeSnapshot: false,
    },
    {
      order: "replacement OPEN before owner snapshot",
      ownerFirst: false,
      ownerFatalBeforeSnapshot: false,
    },
    {
      order: "replacement OPEN then owner fatal before owner snapshot",
      ownerFirst: false,
      ownerFatalBeforeSnapshot: true,
    },
  ])(
    "settles the live chat to the owner when $order",
    async ({ ownerFirst, ownerFatalBeforeSnapshot }) => {
      retirePoolSessionFixtures();
      const poolAEntry = poolHostDirectoryEntry(
        "wss://pool-owner-race-prior.test/v1/session",
      );
      const poolBEntry = poolHostDirectoryEntry(
        "wss://pool-owner-race-current.test/v1/session",
      );
      if (poolAEntry === null || poolBEntry === null) {
        throw new Error("pool race entries must build");
      }
      act(() => setPoolDirectoryEntryForTest?.(poolAEntry));
      useAppLocalNotificationsStore.getState().activateIdentity("u-1");
      const notificationIdsBefore = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      const poolA = mountPoolSession(
        poolAEntry,
        chatSubscribeV17.schemaVersion,
        "durable",
        false,
      );
      installRealPoolChatTransport();
      const authority = createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
      renderCanvasWithCloudChatRow(true);
      await advanceLegendListTime(0);
      fireEvent.click(
        screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
      );

      const clickedNode = await waitFor(() => {
        const candidate = canvasChatNode(OWNER_NODE.id);
        expect(candidate).not.toBeNull();
        return candidate;
      });
      if (clickedNode === null)
        throw new Error("expected the clicked chat tile");
      const poolAHandle = await waitForCanvasHandle(clickedNode, "pool");
      await waitFor(() => expect(poolA.peer.opens).toHaveLength(1));
      let notificationIdsAtFatalClose: readonly string[] | null = null;
      const stopFatalCloseObservation = poolAHandle.store.subscribe(() => {
        if (
          notificationIdsAtFatalClose === null &&
          poolAHandle.store.getState().fatalClose?.code === "INCOMPATIBLE"
        ) {
          notificationIdsAtFatalClose = [
            ...useAppLocalNotificationsStore.getState().orderedIds,
          ];
        }
      });
      onTestFinished(stopFatalCloseObservation);
      act(() => poolA.acknowledgeOpen());
      await waitFor(() => {
        expect(poolAHandle.store.getState().fatalClose?.code).toBe(
          "INCOMPATIBLE",
        );
        expect(poolAHandle.store.getState().poolCopyRefusal).not.toBeNull();
      });
      expect(notificationIdsAtFatalClose).toHaveLength(
        notificationIdsBefore.length + 1,
      );
      expectOnePoolFailureNotification(
        notificationIdsBefore,
        poolAHandle.store.getState().fatalClose?.reason,
      );
      const notificationIdsAfterRefusal = [
        ...useAppLocalNotificationsStore.getState().orderedIds,
      ];
      expect(await screen.findByText("here is the change")).not.toBeNull();

      act(() => setPoolDirectoryEntryForTest?.(poolBEntry));
      const poolB = mountPoolSession(
        poolBEntry,
        chatSubscribeV18.schemaVersion,
        "durable",
        false,
      );
      poolB.start();
      await waitFor(() => expect(poolB.peer.opens).toHaveLength(1));

      const callbacksBeforeOwnerReturns = canvasStreamCallbacks.length;
      routeNewChatStreamsToRecordingTransport();
      act(() => restoreCanvasOwner(authority));
      await waitFor(() => {
        expect(canvasStreamCallbacks).toHaveLength(
          callbacksBeforeOwnerReturns + 1,
        );
      });
      const ownerCallbacks = canvasStreamCallbacks.at(-1);
      if (ownerCallbacks === undefined) {
        throw new Error("expected the returning owner's stream callback");
      }
      const ownerHandle = await waitForCanvasHandle(clickedNode, "owner");
      expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
      expect(ownerHandle.store.getState().snapshotLoaded).toBe(false);
      routeNewChatStreamsToRealPoolTransport();
      const ownerSnapshotText =
        "The owner snapshot wins the pool recovery race";
      if (ownerFirst) {
        deliverWindow(ownerCallbacks, ownerSnapshotText);
        expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
        expect(screen.queryByText("here is the change")).toBeNull();
      }

      act(() => poolB.acknowledgeOpen());
      await waitFor(() => expect(poolB.transport.session.isReady()).toBe(true));
      if (!ownerFirst) {
        await waitFor(() =>
          expect(poolB.peer.subscribeFrames.length).toBeGreaterThan(0),
        );
        const subscribe = poolB.peer.subscribeFrames.at(0);
        if (subscribe === undefined) {
          throw new Error("expected the replacement pool stream frame");
        }
        const replacementSnapshot = poolWindowSnapshot(
          "u-1",
          "The capable replacement stream opens",
          OWNER_NODE.hostId,
        );
        poolB.sendStreamFrame(subscribe.streamId, { ...replacementSnapshot });
        poolB.sendStreamFrame(subscribe.streamId, {
          ...poolWindowSkeleton(replacementSnapshot),
        });
        expect(
          await screen.findByText("The capable replacement stream opens"),
        ).not.toBeNull();
        if (ownerFatalBeforeSnapshot) {
          expect(poolB.peer.subscribeFrames.length).toBeGreaterThan(0);
          expect(
            screen.getByText("The capable replacement stream opens"),
          ).not.toBeNull();

          const failureId = poolFailureNotificationId(notificationIdsBefore);
          act(() =>
            useAppLocalNotificationsStore
              .getState()
              .markAsRead(failureId, Date.now()),
          );
          const notificationsBeforeOwnerFatal =
            useAppLocalNotificationsStore.getState();
          const idsBeforeOwnerFatal = [
            ...notificationsBeforeOwnerFatal.orderedIds,
          ];
          const rowsBeforeOwnerFatal = idsBeforeOwnerFatal.map((id) => ({
            ...notificationsBeforeOwnerFatal.byId[id],
          }));
          const unreadCountBeforeOwnerFatal =
            notificationsBeforeOwnerFatal.unreadCount;
          expect(
            notificationsBeforeOwnerFatal.byId[failureId].readAt,
          ).not.toBeNull();

          act(() =>
            ownerCallbacks.onConnectionStatus("open", null, null, null),
          );
          expect(ownerHandle.store.getState()).toMatchObject({
            connectionStatus: "open",
            snapshotLoaded: false,
          });
          expect(
            screen.getByText("The capable replacement stream opens"),
          ).not.toBeNull();
          act(() =>
            ownerCallbacks.onConnectionStatus(
              "closed",
              PRODUCER_CHAT_INVALID_FATAL,
              null,
              null,
            ),
          );
          expect(ownerHandle.store.getState().fatalClose).toMatchObject({
            code: "CHAT_INVALID",
            reason: PRODUCER_CHAT_INVALID_FATAL.details.reason,
          });

          const notificationsAfterOwnerFatal =
            useAppLocalNotificationsStore.getState();
          expect(notificationsAfterOwnerFatal.orderedIds).toEqual(
            idsBeforeOwnerFatal,
          );
          expect(
            notificationsAfterOwnerFatal.orderedIds.map(
              (id) => notificationsAfterOwnerFatal.byId[id],
            ),
          ).toEqual(rowsBeforeOwnerFatal);
          expect(notificationsAfterOwnerFatal.unreadCount).toBe(
            unreadCountBeforeOwnerFatal,
          );

          expect(
            await screen.findByText("The capable replacement stream opens"),
          ).not.toBeNull();
          expect(screen.queryByText(ownerSnapshotText)).toBeNull();
          expect(screen.queryByText("here is the change")).toBeNull();
          return;
        }
        deliverWindow(ownerCallbacks, ownerSnapshotText);
        expect(await screen.findByText(ownerSnapshotText)).not.toBeNull();
      }

      const ownerMessage = screen.getByText(ownerSnapshotText);
      const currentOwnerHandle = await waitForCanvasHandle(
        clickedNode,
        "owner",
      );
      expect(currentOwnerHandle.store.getState()).toMatchObject({
        connectionStatus: "open",
        snapshotLoaded: true,
        access: { ownerUserId: "u-1" },
      });
      expect(screen.queryByText(ownerSnapshotText)).toBe(ownerMessage);
      expect(screen.queryByText("here is the change")).toBeNull();
      expect(
        screen.queryByText("The capable replacement stream opens"),
      ).toBeNull();
      expect(screen.queryByTestId("published-chat-notice-state")).toBeNull();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
        notificationIdsAfterRefusal,
      );
    },
  );

  it("keeps the live pool stream when a real sidebar click sees negotiated chat.subscribe 1.8", async () => {
    installRealPoolChatTransport();
    createCanvasAuthority("dead");
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);

    fireEvent.click(
      screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
    );

    await waitFor(() => {
      expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
        type: "chat",
        id: OWNER_NODE.id,
        hostId: OWNER_NODE.hostId,
        ownerUserId: "u-1",
      });
    });
    const clickedNode = canvasChatNode(OWNER_NODE.id);
    if (clickedNode === null) {
      throw new Error("expected the sidebar click to persist a live tile");
    }
    const livePool = await waitForCanvasHandle(clickedNode, "pool");
    expect(livePool.servingHostId).toBe(POOL_ID);
    expect(canvasStreamCallbacks).toHaveLength(1);
    const poolFixture = poolSessionFixtures.at(0);
    if (poolFixture === undefined) {
      throw new Error("expected the ready V18 pool fixture");
    }
    await waitFor(() =>
      expect(poolFixture.peer.subscribeFrames).toHaveLength(1),
    );
    const subscribe = poolFixture.peer.subscribeFrames.at(0);
    if (subscribe === undefined) {
      throw new Error("expected the live pool chat.subscribe frame");
    }
    const snapshot = poolWindowSnapshot(
      "u-1",
      "Live pool stream from row click",
      OWNER_NODE.hostId,
    );
    poolFixture.sendStreamFrame(subscribe.streamId, { ...snapshot });
    poolFixture.sendStreamFrame(subscribe.streamId, {
      ...poolWindowSkeleton(snapshot),
    });
    expect(
      await screen.findByText("Live pool stream from row click"),
    ).not.toBeNull();
    expect(cloudResolverRequests).toEqual([]);
    expect(cloudPartRequests).toEqual([]);
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("resumes from a capable re-handshake on the same RemoteSession after retaining the copy", async () => {
    retirePoolSessionFixtures();
    const entry = poolHostDirectoryEntry(
      "wss://pool-rehandshake.test/v1/session",
    );
    if (entry === null) throw new Error("pool re-handshake entry must build");
    act(() => setPoolDirectoryEntryForTest?.(entry));
    const pool = mountPoolSession(
      entry,
      chatSubscribeV17.schemaVersion,
      "durable",
      false,
    );
    installRealPoolChatTransport();
    createCanvasAuthority("dead");
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, TASK_ID, "Pool task");
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(
      screen.getByTestId(`epic-sidebar-cloud-item-${OWNER_NODE.id}`),
    );

    const node = await waitFor(() => {
      const clickedNode = canvasChatNode(OWNER_NODE.id);
      expect(clickedNode).not.toBeNull();
      return clickedNode;
    });
    if (node === null) throw new Error("expected the clicked live chat tile");
    const initialHandle = await waitForCanvasHandle(node, "pool");
    await waitFor(() => expect(pool.peer.opens).toHaveLength(1));
    expect(pool.currentHandshake()).toBeNull();
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(initialHandle.store.getState().fatalClose?.code).toBe(
        "INCOMPATIBLE",
      );
      expect(initialHandle.store.getState().poolCopyRefusal).not.toBeNull();
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();
    const refusalReason = initialHandle.store.getState().fatalClose?.reason;
    expectOnePoolFailureNotification(notificationIdsBefore, refusalReason);
    const notificationIdsAfterRefusal = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    const session = pool.transport.session;
    const refusedHandshake = pool.currentHandshake();
    expect(refusedHandshake?.get("chat.subscribe")).toBeUndefined();
    expect(pool.peer.subscribeFrames).toHaveLength(0);

    pool.setChatSubscribeVersion(chatSubscribeV18.schemaVersion);
    pool.dropLive();
    await waitFor(() => expect(pool.peer.opens).toHaveLength(2));
    act(() => pool.acknowledgeOpen());
    await waitFor(() => {
      expect(session.isReady()).toBe(true);
      expect(pool.currentHandshake()).not.toBeNull();
      expect(pool.currentHandshake()).not.toBe(refusedHandshake);
      expect(pool.currentHandshake()?.get("chat.subscribe")).toEqual(
        chatSubscribeV18.schemaVersion,
      );
    });
    await waitFor(() => expect(pool.peer.subscribeFrames).toHaveLength(1));
    const subscribe = pool.peer.subscribeFrames.at(0);
    if (subscribe === undefined) {
      throw new Error("expected the renewed pool stream subscribe");
    }
    const snapshot = poolWindowSnapshot(
      "u-1",
      "The same pool session is live after re-handshake",
      OWNER_NODE.hostId,
    );
    pool.sendStreamFrame(subscribe.streamId, { ...snapshot });
    pool.sendStreamFrame(subscribe.streamId, {
      ...poolWindowSkeleton(snapshot),
    });
    expect(
      await screen.findByText(
        "The same pool session is live after re-handshake",
      ),
    ).not.toBeNull();
    expect(pool.transport.session).toBe(session);
    expect(pool.peer.subscribeFrames).toHaveLength(1);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsAfterRefusal,
    );
  });

  it("restores an unscoped live tile through the pool copy using the owner from the projection", async () => {
    await renegotiateCurrentPoolSession(chatSubscribeV17.schemaVersion);
    installRealPoolTransportForFirstStream();
    createCanvasAuthority("dead");
    canvasServingWitness = poolAtRestWitness;
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    await clearChatPartCache(undefined);
    const savedLegacyNode: EpicCanvasTileRef = {
      id: OWNER_NODE.id,
      instanceId: "restored-unscoped-live-pool-chat",
      type: "chat",
      name: OWNER_NODE.name,
      hostId: LEGACY_TEAM_SANDBOX_HOST_ID,
    };
    seedOwnerRecord("u-1", LEGACY_TEAM_SANDBOX_HOST_ID);
    openCanvasChat(savedLegacyNode);
    renderCanvas();

    expect(canvasChatNode(savedLegacyNode.id)).toMatchObject({
      type: "chat",
      instanceId: savedLegacyNode.instanceId,
    });
    await waitFor(() => {
      expect(cloudResolverRequests).toContainEqual({
        taskId: TASK_ID,
        chatId: OWNER_NODE.id,
        ownerUserId: "u-1",
      });
    });
    await waitFor(() => expect(cloudPartRequests.length).toBeGreaterThan(0));
    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvasStreamCallbacks).toHaveLength(0);
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(
      notificationIdsBefore,
    );
  });

  it.each([
    { method: "epic.resolveCloudChatHead", reader: POOL_ID, kind: "pool" },
    { method: "epic.readCloudChatPart", reader: POOL_ID, kind: "pool" },
    { method: "epic.resolveCloudChatHead", reader: "host-1", kind: "computer" },
  ] as const)(
    "keeps the $kind unsupported $method read on its existing notice copy",
    async ({ method, reader, kind }) => {
      cloudReadUnsupportedMethod = method;
      createCanvasAuthority("dead");
      await clearChatPartCache(undefined);
      const node = publishedCanvasChat(reader);
      openCanvasChat(node);
      renderCanvas();

      const expectedTitle =
        kind === "pool"
          ? "Could not reach the cloud"
          : "This device's Traycer is too old to read published chats";
      expect(await screen.findByText(expectedTitle)).not.toBeNull();
      const failedRead = runtime.messenger?.calls.find(
        (call) => call.method === method,
      );
      expect(failedRead).toBeDefined();
      expect(failedRead?.authority.endpoint.hostId).toBe(reader);
      if (method === "epic.resolveCloudChatHead") {
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        });
      } else {
        expect(cloudPartRequests).not.toEqual([]);
      }
      if (kind === "pool") {
        expect(
          await screen.findByText(
            "The published copy could not be fetched. Check your connection and reopen this agent.",
          ),
        ).not.toBeNull();
        expect(
          screen.queryByText(
            "This device's Traycer is too old to read published chats",
          ),
        ).toBeNull();
      }
    },
  );

  it.each([
    { outcome: "matching owner", resolverOwnerUserId: null },
    { outcome: "different owner", resolverOwnerUserId: "different-owner" },
  ])(
    "replaces an already loaded pool window with the whole-copy result for a $outcome",
    async ({ resolverOwnerUserId }) => {
      createCanvasAuthority("dead");
      const node = { ...OWNER_NODE, instanceId: "loaded-pool-instance" };
      openCanvasChat(node);
      renderCanvas();
      await advanceLegendListTime(0);
      const loadedPool = await waitForCanvasHandle(node, "pool");
      expect(loadedPool.servingHostId).toBe(POOL_ID);
      const loadedCallbacks = canvasStreamCallbacks[0];
      deliverWindow(loadedCallbacks, "Loaded pool window before off-switch");
      expect(loadedPool.store.getState()).toMatchObject({
        connectionStatus: "open",
        snapshotLoaded: true,
        access: { ownerUserId: "u-1" },
      });
      await advanceLegendListTime(0);

      expect(screen.getByTestId("chat-tile")).not.toBeNull();

      await waitFor(() =>
        expect(document.body.textContent).toContain(
          "Loaded pool window before off-switch",
        ),
      );
      seedOwnerRecord(
        "projection-owner-after-loaded-window",
        OWNER_NODE.hostId,
      );
      await advanceLegendListTime(0);
      expect(document.body.textContent).toContain(
        "Loaded pool window before off-switch",
      );
      cloudResolverOwnerUserId = resolverOwnerUserId;
      act(() => {
        loadedCallbacks.onConnectionStatus(
          "closed",
          FATAL_INDEX_UNAVAILABLE,
          null,
          null,
        );
      });
      await waitFor(() =>
        expect(cloudResolverRequests).toContainEqual({
          taskId: TASK_ID,
          chatId: OWNER_NODE.id,
          ownerUserId: "u-1",
        }),
      );
      if (resolverOwnerUserId === null) {
        expect(await screen.findByText("here is the change")).not.toBeNull();
        expect(
          screen.queryByText("This chat could not be identified"),
        ).toBeNull();
      } else {
        expect(
          await screen.findByText("This chat could not be identified"),
        ).not.toBeNull();
        expect(screen.queryByText("here is the change")).toBeNull();
      }
      expect(
        screen.queryByText("Loaded pool window before off-switch"),
      ).toBeNull();
    },
  );

  it("renders the whole copy after the ready owner refuses before any pool subscription", async () => {
    createCanvasAuthority("ready");
    const node = { ...OWNER_NODE, instanceId: "ready-owner-refusal" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const ownerHandle = await waitForCanvasHandle(node, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
    expect(canvasStreamCallbacks).toHaveLength(1);
    const ownerCallbacks = canvasStreamCallbacks[0];
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(ownerHandle.store.getState().fatalClose).toMatchObject({
      code: "HOST_OLDER_THAN_DATA",
    });

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvasStreamCallbacks).toHaveLength(1);
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
  });

  it("switches from the held pool view to the refused ready owner copy", async () => {
    const authority = createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "held-pool-owner-refusal" };
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    const poolCallbacks = canvasStreamCallbacks[0];
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
    });

    act(() => restoreCanvasOwner(authority));
    await waitFor(() => expect(canvasStreamCallbacks).toHaveLength(2));
    const ownerHandle = await waitForCanvasHandle(node, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);
    const ownerCallbacks = canvasStreamCallbacks[1];
    act(() => {
      ownerCallbacks.onConnectionStatus(
        "closed",
        FATAL_OWNER_STORE_REFUSAL,
        null,
        null,
      );
    });
    expect(ownerHandle.store.getState().fatalClose).toMatchObject({
      code: "HOST_OLDER_THAN_DATA",
    });

    expect(await screen.findByText("here is the change")).not.toBeNull();
    expect(canvasStreamCallbacks).toHaveLength(2);
    expect(cloudResolverRequests).toContainEqual({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
    });
  });

  it("keeps the fallback copy parked when its owner returns ready", async () => {
    const authority = createCanvasAuthority("dead");
    const node = { ...OWNER_NODE, instanceId: "parked-pool-copy" };
    __setAgentActivityPlaneAnsweringForTests();
    setEpicSurfaceVisibility(TASK_ID, TAB_ID, true);
    openCanvasChat(node);
    renderCanvas();
    await advanceLegendListTime(0);

    const poolHandle = await waitForCanvasHandle(node, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    const poolCallbacks = canvasStreamCallbacks[0];
    act(() => {
      poolCallbacks.onConnectionStatus("open", null, null, null);
      poolCallbacks.onConnectionStatus(
        "closed",
        FATAL_INDEX_UNAVAILABLE,
        null,
        null,
      );
    });
    expect(await screen.findByText("here is the change")).not.toBeNull();

    setEpicSurfaceVisibility(TASK_ID, TAB_ID, false);
    __syncEpicParkingOpenTabsForTests();
    await advanceLegendListTime(PARK_HIDDEN_EPIC_AFTER_MS);
    expect(isEpicParked(TASK_ID)).toBe(true);
    const streamCountAtPark = canvasStreamCallbacks.length;

    act(() => restoreCanvasOwner(authority));
    await advanceLegendListTime(0);
    expect(screen.getByText("here is the change")).not.toBeNull();
    expect(canvasStreamCallbacks).toHaveLength(streamCountAtPark);
    expect(canvasHandle(node, "pool")).toBeNull();
  });

  it("converts a ready owner's published copy with its clicked owner, then routes to the pool after damped death", async () => {
    const authority = createCanvasAuthority("ready");
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Owner's computer",
    });
    const publishedNode = makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId: OWNER_NODE.id,
      ownerUserId: "u-1",
      ownerHostId: OWNER_NODE.hostId,
      name: OWNER_NODE.name,
      hostId: POOL_ID,
    });
    openCanvasChat(publishedNode);
    renderCanvas();
    await advanceLegendListTime(0);

    await waitFor(() => {
      expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
        type: "chat",
        id: OWNER_NODE.id,
        hostId: OWNER_NODE.hostId,
        ownerUserId: "u-1",
      });
    });
    const liveNode = canvasChatNode(OWNER_NODE.id);
    if (liveNode?.type !== "chat") {
      throw new Error("expected the published tile to convert to a live chat");
    }
    const ownerHandle = await waitForCanvasHandle(liveNode, "owner");
    expect(ownerHandle.servingHostId).toBe(OWNER_NODE.hostId);

    markCanvasOwnerDead(authority);
    publishAuthoritySnapshot(authority.authority.engine.snapshot());
    await waitFor(() => expect(canvasStreamCallbacks).toHaveLength(2));
    const poolHandle = await waitForCanvasHandle(liveNode, "pool");
    expect(poolHandle.servingHostId).toBe(POOL_ID);
    expect(canvasChatNode(OWNER_NODE.id)).toMatchObject({
      type: "chat",
      hostId: OWNER_NODE.hostId,
      ownerUserId: "u-1",
    });
  });
});

describe("PublishedChatTile - the sandbox's own state", () => {
  const ROW = sandboxSummaryFixture({
    id: "sbx-p",
    hostId: "owner-host-1",
    displayName: "e2e-sbx-stop3",
  });
  const RESTING: ChatSandboxState = {
    kind: "resting",
    sandbox: ROW,
    configuration: { kind: "personal" },
  };

  function signInAsOwner(): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
  }

  function mountCopy(): void {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  it("says a destroyed sandbox in one footer line with its actions, and draws no banner", () => {
    sandboxSurface.state = {
      kind: "destroyed",
      ended: {
        name: "e2e-sbx-p3",
        end: {
          state: "destroyed",
          destroyedAt: new Date(2026, 9, 28, 0, 55).getTime(),
          cause: "resting",
          actor: null,
          idleMinutes: null,
        },
      },
    };
    signInAsOwner();
    mountCopy();

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    const footer = screen.getByTestId("chat-tile-session-view");
    expect(footer.textContent).toBe(
      "e2e-sbx-p3 was destroyed on Oct 28 at 00:55 after its idle period. Its files are gone; this chat stays readable.",
    );
    // Its actions ride in the same line, for the chat's own owner host.
    const actions = within(footer).getByTestId("sandbox-end-actions");
    expect(actions.getAttribute("data-source-host")).toBe("owner-host-1");
  });

  it("passes a resting sandbox to the session view so the composer can send, with no offline banner and no lock sentence", () => {
    sandboxSurface.state = RESTING;
    signInAsOwner();
    mountCopy();

    const call = chatTileSessionViewCalls.at(-1);
    expect(call?.restingSandbox).toEqual(RESTING);
    expect(call?.readOnlyNotice).toBeNull();
    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
  });

  it("shows no clone banner for a sandbox that is awake but cannot be reached; its footer says so", () => {
    sandboxSurface.state = {
      kind: "unreachable",
      sandbox: ROW,
      lastSeenAt: null,
    };
    signInAsOwner();
    mountCopy();

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(screen.getByText(/running, but Traycer can’t connect/)).toBeTruthy();
  });
});

/**
 * The REAL state hook over its data sources: what a sandbox chat shows while
 * its state is moving or not yet known to this device, as after a Stop and
 * after a reload of a destroyed chat.
 */
describe("PublishedChatTile - a sandbox chat whose state is not known yet", () => {
  const TASK_ROW: TaskHostRow = {
    hostId: "owner-host-1",
    label: "e2e-sbx-p1",
    principal: { kind: "user", id: "user-1" },
    reach: "same_principal",
    sandboxEnd: null,
  };

  function mountOwnCopy(): RenderResult {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
    // The directory has no row for the host, so reachability falls back to
    // the raw id, as `useHostReachability` does.
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "owner-host-1",
    });
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    return render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  it("draws no offline banner, no Clone and no offline footer while the sandbox is stopping", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "hosts", hosts: [TASK_ROW] },
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: "owner-host-1",
          displayName: "e2e-sbx-p1",
          state: "stopping",
        }),
      ],
      entry: {
        ...remoteEntry("owner-host-1", sandboxFacts(null)),
        label: "e2e-sbx-p1",
      },
    };
    mountOwnCopy();

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clone agent" })).toBeNull();
    // A known move says what it is, once, never the generic unknown line.
    const text = screen.getByTestId("chat-tile-session-view").textContent;
    expect(text).toBe("Stopping e2e-sbx-p1 · pending");
  });

  it("never prints the raw host id of a sandbox the task names and the directory no longer lists, before and after its end arrives", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "hosts", hosts: [TASK_ROW] },
      sandboxes: [],
      entry: null,
    };
    const view = mountOwnCopy();

    expect(view.container.textContent).not.toContain("owner-host-1");

    sandboxSurface.sources = {
      ...sandboxSurface.sources,
      taskHosts: {
        kind: "hosts",
        hosts: [
          {
            ...TASK_ROW,
            sandboxEnd: {
              state: "destroyed",
              destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
              cause: "verb",
              actor: "you",
              idleMinutes: null,
            },
          },
        ],
      },
    };
    view.rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(view.container.textContent).not.toContain("owner-host-1");
    expect(chatTileSessionViewCalls.at(-1)?.readOnlyNotice).toBe(
      "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this chat stays readable.",
    );
  });
});

/**
 * One precedence on the copy, through the real hook: a task end, then a
 * listed row's known state, then a move, then a named sandbox not known here.
 * A host nothing names as a sandbox takes the surface's own path.
 */
describe("PublishedChatTile - a sandbox chat's state, by precedence", () => {
  function mountOwnCopy(): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "owner-host-1",
    });
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  function listed(overrides: Partial<SandboxSummary>): SandboxSummary {
    return sandboxSummaryFixture({
      id: "sbx-p1",
      hostId: "owner-host-1",
      displayName: "e2e-sbx-p1",
      ...overrides,
    });
  }

  const FAILED_AT = new Date(2026, 9, 28, 1, 2).getTime();
  const FAILED_TIME = new Date(FAILED_AT).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  it("takes the ordinary offline path for a host nothing names as a sandbox, when both the task's hosts and the list fail", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "error", retry: () => undefined },
      sandboxes: null,
      entry: null,
    };
    mountOwnCopy();

    expect(screen.getByTestId("published-chat-dead-tile-chat-1")).toBeTruthy();
    expect(chatTileSessionViewCalls.at(-1)?.readOnlyNotice).not.toContain(
      "isn't available",
    );
  });

  it.each([
    ["suspended", "e2e-sbx-p1 is suspended"],
    ["stopped", "e2e-sbx-p1 is stopped"],
  ] as const)(
    "says a listed %s team sandbox's state alone, read-only with no wake, before its configuration resolves",
    (state, line) => {
      sandboxSurface.sources = {
        taskHosts: { kind: "none" },
        sandboxes: [
          listed({
            state,
            environmentId: "env-not-loaded",
            createdBy: { userId: "member-2", displayName: "Dana" },
          }),
        ],
        entry: null,
      };
      mountOwnCopy();

      // The composer's place is the state line, so there is no Send to press.
      expect(chatTileSessionViewCalls.at(-1)?.restingSandbox).toBeUndefined();
      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        line,
      );
      expect(document.body.textContent).not.toContain("your next message");
      expect(document.body.textContent).not.toContain("isn't available");
    },
  );

  it.each([
    [
      "failed",
      {
        state: "failed",
        failureCode: "boot-timeout",
        lastTransitionAt: FAILED_AT,
      },
      `Couldn't start e2e-sbx-p1 at ${FAILED_TIME} · The sandbox took too long to start. · SBX-0414RetryDetailsDestroy`,
    ],
    [
      "released",
      { state: "released", kind: "automation" },
      "e2e-sbx-p1 is not running · files kept · the next shell starts it",
    ],
    [
      "destroyed before the task records its end",
      { state: "destroyed" },
      "Destroyed e2e-sbx-p1 · pending",
    ],
  ] as const)(
    "says a listed %s sandbox's own line, never the unknown one",
    (_state, overrides, line) => {
      sandboxSurface.sources = {
        taskHosts: { kind: "none" },
        sandboxes: [listed(overrides)],
        entry: null,
      };
      mountOwnCopy();

      expect(
        screen.queryByTestId("published-chat-dead-tile-chat-1"),
      ).toBeNull();
      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        line,
      );
    },
  );
});

/**
 * The unknown line is the state's, never the role's: a team member and a
 * collaborator looking at a sandbox whose state this device cannot read get
 * the same line the owner does.
 */
describe("PublishedChatTile - an unknown sandbox state, for every role", () => {
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: NODE.ownerUserId,
        ownerKind: "organization",
        ownerId: "org-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };
  const PERSONAL_ONLY_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "viewer-user",
        ownerKind: "user",
        ownerId: "viewer-user",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };

  it.each([
    ["a team member", TEAM_ENVIRONMENTS],
    ["a collaborator", PERSONAL_ONLY_ENVIRONMENTS],
  ] as const)(
    "gives %s the unknown line, by the sandbox's name",
    (_role, list) => {
      environments.pool = true;
      environments.list = list;
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "viewer-user",
          userName: "Viewer",
          email: "viewer@example.com",
        },
        contextMetadata: { userId: "viewer-user", username: "Viewer" },
      });
      sandboxSurface.sources = {
        taskHosts: {
          kind: "hosts",
          hosts: [
            {
              hostId: "owner-host-1",
              label: "e2e-sbx-p1",
              principal: { kind: "team", id: "team-1" },
              reach: "same_principal",
              sandboxEnd: null,
            },
          ],
        },
        sandboxes: null,
        entry: null,
      };
      mockUseHostReachability.mockReturnValue({
        status: "unreachable",
        hostLabel: "owner-host-1",
      });
      mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
      mockUseChatReplicaRead.mockReturnValue(replicaOk());
      render(
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />,
      );

      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        "e2e-sbx-p1 isn't available — this chat stays readable.",
      );
      expect(
        screen.queryByTestId("published-chat-dead-tile-chat-1"),
      ).toBeNull();
    },
  );
});
