import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutQueryClient,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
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
  publishCloudChat,
  recordingPort,
  servingBehaviour,
  type PublishedCloudChat,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import type { TriggerProposalSession } from "@/components/chat/segments/trigger-proposal-context";
import type { ChatReplicaReadResponse } from "@traycer/protocol/host/epic/chat-replica-read";
import type {
  CloudChatIdentity,
  CloudChatSummary,
  ReadCloudChatPartRequest,
  ResolveCloudChatHeadResponse,
} from "@traycer/protocol/host/epic/cloud-chat";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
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
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  HostDirectoryEntry,
  PoolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  isPoolHostDirectoryEntry,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import {
  CONFIRMED_DEATH_REFUSAL_STREAK,
  FAILOVER_CANDIDATE_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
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
  RemoteHostSandboxFacts,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  mountTeamPageOnPoolBuild,
  personalPoolSource,
  requireTeamHostBinding,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { type HostReachabilityHostKind } from "@/hooks/agent/use-host-reachability";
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
import { noteHostListRead } from "@/lib/chats/chat-continuing-on-host";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { publishTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  __setChatStreamClientFactoryForTests,
  __getChatSessionRegistryForTests,
} from "@/lib/registries/chat-session-registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { PoolCanvasBody } from "./published-chat-tile-canvas-body";
import { CloudChatOpenButton } from "./published-chat-tile-cloud-chat-open-button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { POOL_HOST_ID as POOL_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { resetChatRemoteDeletionRegistryForTesting } from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { resetTileSurfaceEnvironmentRegistryForTesting } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { __resetAgentActivityStoreForTests } from "@/stores/agent-activity-store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type {
  ChatBoxSandbox,
  ChatSandboxState,
} from "@/lib/sandboxes/chat-sandbox-state";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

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

export interface MockHostReachability {
  readonly status: "reachable" | "unreachable" | "checking" | "host-starting";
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
  readonly publicId?: string | null | undefined;
  readonly renderExtraActions?: (inBanner: boolean) => ReactNode;
}

export const deadTileBannerContainerProps: DeadTileBannerContainerProps[] = [];

/**
 * Every `ChatTileSessionView` render, recording the `handle` prop it
 * received - the head-keyed refresh suite's whole assertion is that a LATER
 * ready state hands the same `handle` object back rather than a fresh one.
 */
interface ChatTileSessionViewProps {
  readonly cloudChat: CloudChatSummary | undefined;
  readonly readOnlyNotice: string | null;
  readonly restingSandbox?: ChatBoxSandbox;
  readonly handle: ChatSessionStoreHandle;
  readonly triggerSession: TriggerProposalSession | null;
}

export const chatTileSessionViewCalls: ChatTileSessionViewProps[] = [];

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

export const mockUseCloudChatTranscript =
  vi.fn<() => CloudChatTranscriptState>();

const transcriptQueryTestState = vi.hoisted<{
  identities: CloudChatIdentity[];
  useRealCloudTranscript: boolean;
  useRealReplicaRead: boolean;
  useRealChatSessionView: boolean;
  defaultTabHostId: string;
}>(() => ({
  identities: [],
  useRealCloudTranscript: false,
  useRealReplicaRead: false,
  useRealChatSessionView: false,
  defaultTabHostId: "host-1",
}));

interface DeferredCloudChatHead {
  readonly promise: Promise<ResolveCloudChatHeadResponse>;
  readonly resolve: (response: ResolveCloudChatHeadResponse) => void;
}

export const cloudResolverRequests: CloudChatIdentity[] = [];

export const cloudPartRequests: ReadCloudChatPartRequest[] = [];

export const fixtureState: {
  realDeadTileBanner: boolean;
  cloudResolverFixture: PublishedCloudChat | null;
  cloudResolverOwnerUserId: string | null;
  cloudResolverDeferred: DeferredCloudChatHead | null;
  cloudReadUnsupportedMethod:
    | "epic.resolveCloudChatHead"
    | "epic.readCloudChatPart"
    | null;
  queryClient: QueryClient;
  accountBinding: HostRuntimeBinding<HostRpcRegistry> | null;
} = {
  realDeadTileBanner: false,
  cloudResolverFixture: null,
  cloudResolverOwnerUserId: null,
  cloudResolverDeferred: null,
  cloudReadUnsupportedMethod: null,
  queryClient: new QueryClient(),
  accountBinding: null,
};

export const mockUseChatReplicaRead =
  vi.fn<(args: { readonly enabled: boolean }) => MockReplicaQueryResult>();

export const mockUseHostReachability =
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

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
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

export function runtimeClient(): HostClient<HostRpcRegistry> {
  if (runtime.client === null) {
    throw new Error("test host client not configured");
  }
  return runtime.client;
}

const collaboratorList = vi.hoisted((): { entries: CollaboratorEntry[] } => ({
  entries: [],
}));

/** The rows the task's `epic.listCloudChats` answers; empty unless a case sets them. */
const cloudChatList = vi.hoisted((): { rows: CloudChatSummaryV13[] } => ({
  rows: [],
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
    useSandboxRow: (...args: Parameters<typeof actual.useSandboxRow>) => {
      const sources = sandboxSurface.sources;
      if (sources === null) return actual.useSandboxRow(...args);
      const [field, id] = args;
      return sources.sandboxes?.find((row) => row[field] === id);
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

// The footer's actions use a mutation behind a runner host this suite does not
// mount; its boundary is stubbed and the footer's own text stays real.
const runSandboxVerb = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: () => ({ mutate: runSandboxVerb, isPending: false }),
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

vi.mock("@/hooks/chats/use-chat-replica-read", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-chat-replica-read")
    >();
  return {
    ...actual,
    useChatReplicaRead: (
      args: Parameters<typeof actual.useChatReplicaRead>[0],
    ) =>
      transcriptQueryTestState.useRealReplicaRead
        ? actual.useChatReplicaRead(args)
        : mockUseChatReplicaRead(args),
  };
});

// The real banner's Report action reaches for app context this suite does
// not mount; the banner around it (message, Clone button) stays real.
vi.mock("@/components/report-issue/report-issue-action", () => ({
  ReportIssueAction: () => null,
}));

vi.mock("@/components/chat/chat-fork-dialog", () => ({
  ChatForkDialog: () => null,
}));

vi.mock("@/components/epic-canvas/renderers/chat-tile", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/chat-tile")
  >("@/components/epic-canvas/renderers/chat-tile");
  const { ChatDeadTileBanner } = await vi.importActual<
    typeof import("@/components/epic-canvas/renderers/dead-tile-banner")
  >("@/components/epic-canvas/renderers/dead-tile-banner");
  const { useContext } = await import("react");
  const { TriggerProposalContext } = await vi.importActual<
    typeof import("@/components/chat/segments/trigger-proposal-context")
  >("@/components/chat/segments/trigger-proposal-context");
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
  const { ChatSandboxFooter } = await vi.importActual<
    typeof import("@/components/chat/chat-sandbox-footer")
  >("@/components/chat/chat-sandbox-footer");
  return {
    // The composer slot as the real one fills it: a sandbox state line with
    // its actions when the tile hands one, else the read-only notice. Under it,
    // the sandbox's footer line.
    ChatTileSessionView: (
      props: ComponentProps<typeof actual.ChatTileSessionView>,
    ) => {
      const stateLine = useContext(ChatStateLineContext);
      const triggerSession = useContext(TriggerProposalContext);
      chatTileSessionViewCalls.push({
        cloudChat: props.cloudChat,
        readOnlyNotice: props.readOnlyNotice,
        restingSandbox: props.restingSandbox,
        handle: props.handle,
        triggerSession,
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
          <ChatSandboxFooter
            line={props.sandboxLine}
            typingStarts={props.restingSandbox?.kind === "resting"}
            changeHost={null}
          />
        </div>
      );
    },
    // The real actions run the clone offer, like the container below; their
    // own buttons are pinned by `dead-tile-banner-container.test.tsx`.
    SandboxLineActions: (props: {
      readonly chat: {
        readonly sourceHostId: string;
        readonly sourceOwnerUserId: string;
        readonly publishedSourceListing: CloudChatSummary | null;
      };
    }) => (
      <span
        data-testid="sandbox-end-actions"
        data-source-host={props.chat.sourceHostId}
        data-source-owner={props.chat.sourceOwnerUserId}
        data-source-harness={
          props.chat.publishedSourceListing?.runSettingsSummary
        }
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
      const chatKind = useChatTitleKind(props.chatId);
      const ownership = useChatOwnerCopyFacts(
        ownerUserId,
        props.sourceHostId,
        props.chatId,
      );
      const ownerName = useCollaboratorDisplayName(props.epicId, ownerUserId);
      const cloneTargetLabel = useChatCloneTargetLabel();
      if (fixtureState.realDeadTileBanner) {
        return <actual.ChatDeadTileBannerContainer {...props} />;
      }
      return (
        <ChatDeadTileBanner
          chatKind={chatKind}
          hostLabel={props.hostLabel}
          reason={props.reason}
          ownedByViewer={ownership.ownedByViewer}
          ownerName={ownerName}
          cloneTargetLabel={cloneTargetLabel}
          environmentOwned={ownership.environmentOwned}
          showsPublishedCopy={props.showsPublishedCopy}
          onAction={() => undefined}
          actionPending={false}
          extraActions={
            props.renderExtraActions
              ? props.renderExtraActions(true)
              : undefined
          }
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

export const NODE: PublishedChatTileRef = {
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
 * The same ref applies during a restart and after CHAT_NOT_VISIBLE.
 */
export const SAME_HOST_NODE: PublishedChatTileRef = {
  ...NODE,
  ownerHostId: NODE.hostId,
};

type PoolWindowSnapshot = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

export function poolWindowSnapshot(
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
      pendingRequests: [],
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

export function poolWindowSkeleton(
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

export function refusedUnpublished(): CloudChatTranscriptState {
  const read: CloudChatRead = { chat: null, outcome: { kind: "unpublished" } };
  return { kind: "refused", read };
}

export async function readyStateWithCreator(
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

export function refusedCorrupt(): CloudChatTranscriptState {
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

export function replicaOk(): MockReplicaQueryResult {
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
export function replicaOkWithUnreadableBlock(): MockReplicaQueryResult {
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

export function replicaAbsent(): MockReplicaQueryResult {
  return { isPending: false, data: { outcome: { status: "absent" } } };
}

export function replicaFailed(code: RpcErrorCode): MockReplicaQueryResult {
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

export function replicaNotFetched(): MockReplicaQueryResult {
  return { isPending: true, data: undefined };
}

export function render(ui: ReactNode): RenderResult {
  return renderWithoutQueryClient(ui, {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={fixtureState.queryClient}>
        {fixtureState.accountBinding === null ? (
          props.children
        ) : (
          <HostRuntimeContext.Provider value={fixtureState.accountBinding}>
            {props.children}
          </HostRuntimeContext.Provider>
        )}
      </QueryClientProvider>
    ),
  });
}

/**
 * A computer row whose key does not decode, as these canvas cases are built
 * on: its own remote transport never builds, so a case sees only the pool's
 * and the cover's reads.
 */
function canvasComputerRow(
  hostId: string,
  sandbox: RemoteHostSandboxFacts | null,
): RemoteHostDirectoryEntry {
  return {
    ...remoteEntry(hostId, sandbox),
    publicKey: `pubkey-${hostId}`,
    pqPublicKey: null,
  };
}

/** Rows the recovery cases dial: the serving host and the copy's owner. */
const OWNER_BASE_ROW = canvasComputerRow("owner-host-1", null);

const OWNER_HOST_ID = "host-origin";

export const LEGACY_TEAM_SANDBOX_HOST_ID = "team-sandbox-legacy";

const LEGACY_TEAM_SANDBOX_ROW = canvasComputerRow(
  LEGACY_TEAM_SANDBOX_HOST_ID,
  sandboxFacts("team-1"),
);

export const OFFLINE_OWNER_ROW: RemoteHostDirectoryEntry = {
  ...OWNER_BASE_ROW,
  transportDialability: "not-dialable",
  remoteStatus: { ...OWNER_BASE_ROW.remoteStatus, connectivity: "offline" },
};

const HOST_ROWS: readonly HostDirectoryEntry[] = [
  canvasComputerRow("host-1", null),
  OFFLINE_OWNER_ROW,
  canvasComputerRow(OWNER_HOST_ID, null),
  LEGACY_TEAM_SANDBOX_ROW,
  mockRemoteHostEntry,
];

/** A `ready` transcript built through the real publish → read → compose pipeline. */
export async function readyState(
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

type PublishedChatSetup = {
  readonly setDetailedChoice?: boolean;
  readonly seedOwnerRecord?: boolean;
};

let publishedSetupForTest: (
  testName: string,
) => PublishedChatSetup = () => ({});

function clearChatChoices(): void {
  const key = persistKey(STORE_KEYS.courierDetailedView);
  const oldValue = localStorage.getItem(key);
  const newValue = JSON.stringify({
    state: { detailedChatIds: {}, conversationChatIds: {} },
    version: 1,
  });
  localStorage.setItem(key, newValue);
  window.dispatchEvent(
    new StorageEvent("storage", { key, oldValue, newValue }),
  );
}

export function installPublishedChatTileHooks(
  setupForTest: ((testName: string) => PublishedChatSetup) | undefined,
): void {
  publishedSetupForTest = setupForTest ?? (() => ({}));
  beforeEach(() => {
    fixtureState.queryClient = new QueryClient();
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
          recordsHub: false,
        }),
        "epic.listCollaborators": () => ({
          collaborators: collaboratorList.entries,
          collaboratorsAvailable: true,
        }),
        "epic.listCloudChats": () => ({
          chats: cloudChatList.rows.map((row) => ({ ...row, publicId: null })),
        }),
        "epic.listCloudChatPayloads": () => ({
          outcome: { status: "ok", refs: [] },
        }),
        "epic.resolveCloudChatHead": (identity) => {
          const fixture = fixtureState.cloudResolverFixture;
          if (fixture === null) {
            throw new Error("expected the pool copy resolver fixture");
          }
          cloudResolverRequests.push(identity);
          if (
            fixtureState.cloudReadUnsupportedMethod ===
            "epic.resolveCloudChatHead"
          ) {
            throw unsupportedHostMethodError(
              "epic.resolveCloudChatHead",
              "host-request",
            );
          }
          const answered = servingBehaviour(fixture).resolve();
          const response =
            answered.chat === null
              ? answered
              : {
                  ...answered,
                  // The cloud says it for whoever is signed in.
                  chat: {
                    ...answered.chat,
                    isOwnedByViewer:
                      answered.chat.identity.ownerUserId ===
                      useAuthStore.getState().profile?.userId,
                  },
                };
          if (fixtureState.cloudResolverDeferred !== null) {
            return fixtureState.cloudResolverDeferred.promise;
          }
          if (
            fixtureState.cloudResolverOwnerUserId === null ||
            response.chat === null
          ) {
            return response;
          }
          return {
            ...response,
            outcome: {
              status: "ambiguous-identity",
              resolvedOwnerUserId: fixtureState.cloudResolverOwnerUserId,
            },
            chat: {
              ...response.chat,
              ownerHostId: "owner-host-1",
              identity: {
                ...response.chat.identity,
                ownerUserId: fixtureState.cloudResolverOwnerUserId,
              },
            },
          };
        },
        "epic.readCloudChatPart": (request) => {
          const fixture = fixtureState.cloudResolverFixture;
          if (fixture === null) {
            throw new Error("expected the pool copy resolver fixture");
          }
          cloudPartRequests.push(request);
          if (
            fixtureState.cloudReadUnsupportedMethod === "epic.readCloudChatPart"
          ) {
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
      invalidator: createHostQueryInvalidator(fixtureState.queryClient),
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
    fixtureState.queryClient.clear();
    runtime.client?.dispose();
    runtime.client = null;
    runtime.messenger = null;
    resetTeamPageHarness();
    fixtureState.accountBinding = null;
    appHost.hostsByEnvironmentId.clear();
    collaboratorList.entries = [];
    cloudChatList.rows = [];
    useSelectionAuthorityStore.getState().reset();
    realDirectory.entries = null;
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    vi.clearAllMocks();
    transcriptQueryTestState.identities.length = 0;
    transcriptQueryTestState.useRealCloudTranscript = false;
    transcriptQueryTestState.useRealReplicaRead = false;
    transcriptQueryTestState.useRealChatSessionView = false;
    transcriptQueryTestState.defaultTabHostId = "host-1";
    fixtureState.cloudResolverFixture = null;
    fixtureState.cloudResolverOwnerUserId = null;
    fixtureState.cloudResolverDeferred = null;
    cloudResolverRequests.length = 0;
    cloudPartRequests.length = 0;
    fixtureState.cloudReadUnsupportedMethod = null;
    deadTileBannerContainerProps.length = 0;
    fixtureState.realDeadTileBanner = false;
    chatTileSessionViewCalls.length = 0;
    environments.pool = false;
    environments.list = undefined;
    sandboxSurface.state = { kind: "none" };
    sandboxSurface.sources = null;
    resetHostConnectionRegistryForTest();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });
}

export function mountPublishedChatCanvas() {
  let sessionClientHostId: string | null = null;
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

  interface CanvasAuthorityFixture {
    readonly authority: TestAuthority;
    readonly reporterId: string;
    readonly incarnationId: string;
    ownerSessionId: string;
    readonly serveFromB: () => Promise<void>;
    /** B goes away after it served. */
    readonly loseB: () => void;
    /** A third computer serves once B is gone. */
    readonly serveFromC: () => void;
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
    subscribe: () => () => undefined,
    retain: () => () => undefined,
    reopen: () => undefined,
    servingFor: () => null,
  };

  type PoolDirectoryListener = Parameters<
    HostRuntimeBinding<HostRpcRegistry>["directory"]["onChange"]
  >[0];

  function installMutablePoolDirectoryAdapter(): void {
    if (fixtureState.accountBinding === null) {
      throw new Error("expected the host directory binding");
    }
    const source = fixtureState.accountBinding.directory;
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
    fixtureState.accountBinding = { ...fixtureState.accountBinding, directory };
    setPoolDirectoryEntryForTest = (entry) => {
      poolEntry = entry;
      const entries = source.snapshot();
      const localEntry = entries.find((row) => row.kind === "local") ?? null;
      for (const listener of [...listeners]) listener(entries, localEntry);
    };
  }

  function currentPoolDirectoryEntry(): PoolHostDirectoryEntry {
    const entry = fixtureState.accountBinding?.directory.findById(POOL_ID);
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
    const client = fixtureState.accountBinding?.hostClient;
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

  function renderCanvas(): RenderResult {
    return renderCanvasWithCloudChatRow(false);
  }

  function renderCanvasWithCloudChatRow(
    includeCloudChatRow: boolean,
  ): RenderResult {
    return render(canvasTree(includeCloudChatRow));
  }

  function canvasTree(includeCloudChatRow: boolean): ReactNode {
    if (fixtureState.accountBinding === null) {
      throw new Error("expected the canvas host binding");
    }
    return (
      <TestRouterProvider>
        <HostRuntimeContext.Provider value={fixtureState.accountBinding}>
          <EpicSessionContext value={session}>
            <EpicSessionHostClientContext
              value={
                sessionClientHostId === null
                  ? runtimeClient()
                  : runtimeClient().createRequesterForHostId(
                      sessionClientHostId,
                    )
              }
            >
              <ChatServingWitnessContext value={canvasServingWitness}>
                <PaneVisibilityContext value>
                  <TabBodySelectedContext value>
                    <TooltipProvider>
                      {includeCloudChatRow &&
                      fixtureState.cloudResolverFixture !== null ? (
                        <CloudChatOpenButton
                          chat={fixtureState.cloudResolverFixture.summary}
                          tabId={TAB_ID}
                        />
                      ) : null}
                      <PoolCanvasBody epicId={TASK_ID} tabId={TAB_ID} />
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
      heldRecordsLine: () => null,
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
      expected: null,
      expectationChecked: false,
      onExpectationChecked: () => undefined,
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

  function createCanvasAuthority(
    ownerStatus: "ready" | "dead",
  ): CanvasAuthorityFixture {
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [
          fleetHost(OWNER_NODE.hostId, "remote"),
          fleetHost("host-1", "remote"),
          fleetHost(LEGACY_TEAM_SANDBOX_HOST_ID, "remote"),
        ],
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
    const serveFrom = (hostId: string, sessionId: string): void => {
      authority.engine.ingestEvidence(reporterId, attach.incarnationId, {
        kind: "session",
        hostId,
        sessionId,
        transition: "established",
        transportKind: "remote-relay",
        at: authority.clock.now(),
      });
      authority.clock.advance(FAILOVER_CANDIDATE_STABILITY_MS + 1);
      publishTestSelectionAuthority(authority.engine);
    };
    const fixture: CanvasAuthorityFixture = {
      authority,
      reporterId,
      incarnationId: attach.incarnationId,
      ownerSessionId,
      serveFromB: () => {
        serveFrom("host-1", "canvas-b-session");
        return Promise.resolve();
      },
      loseB: () => {
        markHostDead(fixture, "host-1", "canvas-b-session");
        publishTestSelectionAuthority(authority.engine);
      },
      serveFromC: () =>
        serveFrom(LEGACY_TEAM_SANDBOX_HOST_ID, "canvas-c-session"),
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
    publishTestSelectionAuthority(authority.engine);
    onTestFinished(() => authority.dispose());
    return fixture;
  }

  function markCanvasOwnerDead(fixture: CanvasAuthorityFixture): void {
    markHostDead(fixture, OWNER_NODE.hostId, fixture.ownerSessionId);
    publishTestSelectionAuthority(fixture.authority.engine);
  }

  function markHostDead(
    fixture: CanvasAuthorityFixture,
    hostId: string,
    sessionId: string,
  ): void {
    const { authority, reporterId, incarnationId } = fixture;
    const at = authority.clock.now();
    authority.engine.ingestEvidence(reporterId, incarnationId, {
      kind: "session",
      hostId,
      sessionId,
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
        hostId,
        attemptId: `${sessionId}-refusal-${attempt}`,
        outcome: "confirmed-refusal",
        absentParkId: null,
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
    publishTestSelectionAuthority(authority.engine);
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

  // The task's status lane keeps its computer for the lifetime of its handle.
  function bindCanvasTaskToOwner(): void {
    handleHostIds.set(session, OWNER_NODE.hostId);
  }

  function markCanvasChatSetAside(): void {
    seedOwnerRecord("u-1", OWNER_NODE.hostId);
    session.store.setState({
      chatMigration: {
        generation: "canvas-generation",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: [{ ownerUserId: "u-1", chatId: OWNER_NODE.id }],
          counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
        },
        lastFinished: null,
      },
    });
  }

  /** The owner's record of a chat with a copy in Traycer cloud. */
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
      pendingMove: false,
      settings: null,
      archivedAt: null,
    };
    session.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
      chatRecordHeads: {
        [chatRecordKey(ownerUserId, hostId, chat.id)]: {
          headSha256: "a".repeat(64),
          throughRecordSeq: 1,
          publishedAt: 2,
        },
      },
    });
  }

  function setChatProjectionsForTest(
    projections: ReadonlyArray<ChatProjection>,
  ): void {
    session.store.setState((state) => ({
      chats: {
        allIds: [
          ...state.chats.allIds.filter(
            (id) => !projections.some((projection) => projection.id === id),
          ),
          ...projections.map((projection) => projection.id),
        ],
        byId: {
          ...state.chats.byId,
          ...Object.fromEntries(
            projections.map((projection) => [projection.id, projection]),
          ),
        },
      },
    }));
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
    taskStatusHost: "owner" | "pool",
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
    if (taskStatusHost === "owner") bindCanvasTaskToOwner();
    useAppLocalNotificationsStore.getState().activateIdentity("u-1");
    const notificationIdsBefore = [
      ...useAppLocalNotificationsStore.getState().orderedIds,
    ];
    const deferred = createDeferredCloudChatHead();
    fixtureState.cloudResolverDeferred = deferred;
    await clearChatPartCache(undefined);

    const node = { ...OWNER_NODE, instanceId };
    openCanvasChat(node);
    renderCanvasWithCloudChatRow(true);
    await advanceLegendListTime(0);
    fireEvent.click(screen.getByTestId(`cloud-chat-open-${OWNER_NODE.id}`));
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
    const setup = publishedSetupForTest(
      expect.getState().currentTestName ?? "",
    );
    if (setup.setDetailedChoice !== false) {
      // A task's top-level chat draws as a conversation unless this device
      // shows it in Detailed view; these cases read the transcript's rows.
      setCourierDetailedView("chat-1", true);
    } else {
      clearChatChoices();
    }
    poolSessionFixtures = [];
    setPoolDirectoryEntryForTest = null;
    __resetEpicParkingForTests();
    installLegendListViewportMetrics();
    installLegendListTestClock();
    setLegendListScrollContainerScrollHeightOverride(700);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const tabRef = { kind: "epic", id: TAB_ID } as const;
    useTabsStore.setState((state) => ({
      ...state,
      items: [
        { kind: "tab", id: `tab:${tabRef.kind}:${tabRef.id}`, ref: tabRef },
      ],
      activeItemId: `tab:${tabRef.kind}:${tabRef.id}`,
      stripOrder: [tabRef],
    }));
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
    mountTeamPageOnPoolBuild(personalPoolSource(), {});
    fixtureState.accountBinding = requireTeamHostBinding();
    fixtureState.accountBinding.hostClient.setRequestContext(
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
    const directoryFindById =
      fixtureState.accountBinding.directory.findById.bind(
        fixtureState.accountBinding.directory,
      );
    vi.spyOn(
      fixtureState.accountBinding.directory,
      "findById",
    ).mockImplementation((hostId) => {
      if (hostId === OWNER_HOST_ID)
        return canvasComputerRow(OWNER_HOST_ID, null);
      if (hostId === LEGACY_TEAM_SANDBOX_HOST_ID) {
        return LEGACY_TEAM_SANDBOX_ROW;
      }
      return directoryFindById(hostId);
    });
    await fixtureState.accountBinding.directory.start();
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
    fixtureState.queryClient.clear();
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
    fixtureState.cloudResolverFixture = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [FIRST_COHORT],
    });
    session = openStoreForTest({
      epicId: TASK_ID,
      userId: "u-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    if (setup.seedOwnerRecord !== false) {
      seedOwnerRecord("u-1", OWNER_NODE.hostId);
    }
  });

  afterEach(() => {
    const setup = publishedSetupForTest(
      expect.getState().currentTestName ?? "",
    );
    if (setup.setDetailedChoice !== false) {
      setCourierDetailedView("chat-1", false);
    }
    setDefaultDetailedView(false);
    restoreLegendListTestClock();
    setEpicSurfaceVisibility(TASK_ID, TAB_ID, true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    session.dispose();
    __setChatStreamClientFactoryForTests(null);
    __getChatSessionRegistryForTests().disposeForEpic(TASK_ID);
    // A chat opened from its host counts as back there until that list is read.
    noteHostListRead(OWNER_NODE.hostId, TASK_ID, new Set());
    for (const fixture of poolSessionFixtures) fixture.close();
    poolSessionFixtures = [];
    retireAllRemoteSessions();
    setPoolDirectoryEntryForTest = null;
    canvasStreamCallbacks = [];
    fixtureState.accountBinding = null;
    canvasServingWitness = null;
    sessionClientHostId = null;
    __resetAppLocalNotificationsStoreForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    resetChatRemoteDeletionRegistryForTesting();
    resetTileSurfaceMembershipForTesting();
    resetTileSurfaceEnvironmentRegistryForTesting();
  });
  return {
    TAB_ID,
    TASK_ID,
    OWNER_NODE,
    FATAL_INDEX_UNAVAILABLE,
    FATAL_OWNER_STORE_REFUSAL,
    PRODUCER_CHAT_INVALID_FATAL,
    REMOTE_POOL_INCOMPATIBLE_DETAILS,
    poolAtRestWitness,
    currentPoolDirectoryEntry,
    currentPoolCredentials,
    mountPoolSession,
    waitForPoolReady,
    retirePoolSessionFixtures,
    renegotiateCurrentPoolSession,
    renderCanvas,
    renderCanvasWithCloudChatRow,
    installRecordingChatTransport,
    routeNewChatStreamsToRecordingTransport,
    installRealPoolChatTransport,
    routeNewChatStreamsToRealPoolTransport,
    installRealPoolTransportForFirstStream,
    createCanvasAuthority,
    markCanvasOwnerDead,
    restoreCanvasOwner,
    bindCanvasTaskToOwner,
    markCanvasChatSetAside,
    canvasHandle,
    waitForCanvasHandle,
    openCanvasChat,
    publishedCanvasChat,
    canvasChatNode,
    seedOwnerRecord,
    setChatProjectionsForTest,
    deliverWindow,
    startDeferredPoolCopyRead,
    expectOnePoolFailureNotification,
    poolFailureNotificationId,
    ensureInitialPoolFailureNotification,
    get session() {
      return session;
    },
    /** The computer the epic session's own client is pinned to; `null` addresses none. */
    set sessionClientHostId(hostId: string | null) {
      sessionClientHostId = hostId;
    },
    get canvasStreamCallbacks() {
      return canvasStreamCallbacks;
    },
    get poolSessionFixtures() {
      return poolSessionFixtures;
    },
    get setPoolDirectoryEntryForTest() {
      return setPoolDirectoryEntryForTest;
    },
    get canvasServingWitness() {
      return canvasServingWitness;
    },
    set canvasServingWitness(witness: RetainingChatServingWitness | null) {
      canvasServingWitness = witness;
    },
  };
}

export {
  appHost,
  cloudChatList,
  collaboratorList,
  environments,
  realDirectory,
  runSandboxVerb,
  runtime,
  sandboxSurface,
  transcriptQueryTestState,
};
