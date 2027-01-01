import {
  readUnsentMessage,
  withdrawUnsentMessage,
} from "@/stores/chats/unsent-message-store";
import { transcriptPendingRows } from "@/components/chat/transcript-queue";
import { openingScreenOrdinals } from "@/stores/chats/opening-screen";
import { turnEvent } from "@/stores/chats/__tests__/range-record-fixtures";
import { steer } from "@/components/courier/__tests__/courier-webhook-folds-support";
import { useFirstScreenLoaded } from "@/stores/chats/use-first-screen-loaded";
import {
  userMessage as steerUser,
  runningTurn,
  assistantWithBlocks,
} from "@/stores/chats/__tests__/windowed-session-fixtures";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { readTurnSchema } from "@traycer/protocol/host/agent/gui/subscribe-records";
import {
  IDS,
  eventAppendedEnvelope,
  rangeEnvelope,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import { assistantRow } from "@traycer/protocol/host/agent/gui/__tests__/chat-subscribe-frame-fixtures";
import {
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_RECORDS_MINOR,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import {
  chatLoadRangeRequestSchema,
  openChatRangeResponseSchema,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import type {
  IStreamSession,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { NegotiatingChatClient, type WireOpen } from "./negotiating-chat-wire";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { toast } from "sonner";
import { useCloseRefusedAddressOpen } from "@/components/chat/use-close-refused-address-open";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "@/components/chat/located-agent-open";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
  useChatOpenExpectation,
  reissueCheckedChatOpenExpectation,
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  chatPlacementAuthority,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { useChatTileLiveSurface } from "@/lib/chats/chat-tile-surface-owner";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  poolEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { directoryOf } from "@/lib/chats/test-support/chat-hosts";
import { openListedEpic } from "@/lib/chats/test-support/listed-epic";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  forgetListedSandboxStates,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { ChatStreamClient } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  ChatSessionState,
  ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";

// `useChatSessionHandle`'s own module state (the process-wide registry) is
// exercised for real below - only its collaborators are mocked, so the
// rotation drives the REAL `remoteAwareOwnerIdentityKey` computation, not
// the `__setChatStreamClientFactoryForTests` test seam (which collapses BOTH
// `transportKey` and `ownerIdentityKey` to one hardcoded string, structurally
// unable to prove this discriminator - see `chat-tile.test.tsx`).
/** The open task's row of the chat a test publishes, and that task. */
const listedChatRef = vi.hoisted(
  (): {
    value: { readonly hostId: string; readonly userId: string } | null;
  } => ({ value: null }),
);
let openTask: OpenEpicStoreHandle | null = null;
vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-1",
  useChatById: () => listedChatRef.value,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => actual.createHostRpcTierPlan(poolEntry),
    };
  },
);

const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const hostEntryRef = vi.hoisted((): { value: HostDirectoryEntry | null } => ({
  value: null,
}));
const accessRef = vi.hoisted((): { value: number | null } => ({ value: null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    getHostBindingSnapshot: () =>
      accessRef.value === null
        ? actual.getHostBindingSnapshot()
        : {
            directory: {
              accessOf: () => accessRef.value,
              getLocalHostId: () => null,
            },
          },
  };
});
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    hostId === POOL_HOST_ID ? poolEntry : hostEntryRef.value,
}));

// `hostTransportKey` (reached through `hostStreamTransportKeyFor`, exercised
// for real below) asks this for live-session evidence. Unmocked, no test in
// this file ever registers a real remote session, so it would always answer
// `false` - fine for the "no ready session" direction, but unable to prove
// the "a ready session survives a confirmed refusal" direction the single
// transport-survival rule also requires.
const readySessionHosts = vi.hoisted(() => ({ value: new Set<string>() }));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        readySessionHosts.value.has(hostId),
    };
  },
);

const globalClientRef = vi.hoisted(
  (): { value: HostClient<HostRpcRegistry> | null } => ({ value: null }),
);
const authServiceStub = vi.hoisted(() => ({
  revalidateCurrentContext: vi.fn(() =>
    Promise.resolve({ kind: "valid" as const }),
  ),
}));
const directoryRef = vi.hoisted((): { value: HostDirectoryService | null } => ({
  value: null,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    directoryRef.value === null ? null : { directory: directoryRef.value },
  useHostClient: () => {
    if (globalClientRef.value === null) {
      throw new Error("test: globalClientRef not configured");
    }
    return globalClientRef.value;
  },
  useAuthService: () => authServiceStub,
}));

// The real `useDurableStreamTransportFactory` returns a referentially-STABLE
// opener (a `useCallback` with an empty dep array) - the acquire effect below
// depends on it, so a mock returning a FRESH closure on every render would
// re-run that effect every commit and loop forever (confirmed while building
// the sibling terminal-registry rotation test). `stableOpenTransport` is
// defined once, here, and indirects through the mutable ref so tests can
// still swap behavior per-case.
const openTransportRef = vi.hoisted(
  (): { fn: ((hostId: string) => DurableStreamTransport) | null } => ({
    fn: null,
  }),
);
const stableOpenTransport = vi.hoisted(() => {
  return (hostId: string) => {
    if (openTransportRef.fn === null) {
      throw new Error("test: openTransportRef not configured");
    }
    return openTransportRef.fn(hostId);
  };
});
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => stableOpenTransport,
}));

const skeletonResumeCacheHooks = vi.hoisted(() => ({
  shouldLoad: null as (() => boolean) | null,
  hydrate: null as (() => Promise<void>) | null,
  prewarmUsers: [] as string[],
}));
vi.mock("@/stores/chats/skeleton-resume-cache", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/skeleton-resume-cache")
    >();
  return {
    ...actual,
    shouldLoadDurableSkeletonForResume: (
      key: Parameters<typeof actual.shouldLoadDurableSkeletonForResume>[0],
    ) =>
      skeletonResumeCacheHooks.shouldLoad?.() ??
      actual.shouldLoadDurableSkeletonForResume(key),
    hydrateSkeletonForResume: (
      key: Parameters<typeof actual.hydrateSkeletonForResume>[0],
    ) =>
      skeletonResumeCacheHooks.hydrate?.() ??
      actual.hydrateSkeletonForResume(key),
    primeDurableSkeletonsForResume: (userId: string) => {
      skeletonResumeCacheHooks.prewarmUsers.push(userId);
      actual.primeDurableSkeletonsForResume(userId);
    },
  };
});

import {
  disposeAllChatSessions,
  getChatSessionRegistry,
  useChatSessionHandle,
  useChatHasOpenTile,
  useExistingChatSessionClosure,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type ChatStreamClientFactory,
} from "@/stores/chats/chat-session-store";
import {
  CONTENT,
  queuedPrompt,
  SETTINGS,
} from "@/stores/chats/__tests__/reaction-store-harness";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import type { ChatPeerState } from "@/lib/chats/chat-peer-state";
import {
  DEFAULT_CHAT_IDLE_TTL_MS,
  type ChatSessionAddress,
} from "@/stores/chats/session-registry";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatOpenExpectationEntry } from "@/lib/chats/chat-open-expectations";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { __resetCrossWindowEpicVisibilityForTests } from "@/lib/epics/cross-window-epic-visibility";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { scopedPersistKey } from "@/lib/persist/keys";
import {
  beginMove,
  updateMove,
  useMoveActivityBridge,
  type MoveActivity,
} from "@/stores/settings/move-activity";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  applyEpicCanvasDesktopProjection,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Files (or joins) the expectation at `address` and places its chat tile the way
 * an open by reference does: through the placement authority of the filing's
 * token. Returns the instance the canvas reducer actually created.
 */
function openFiledChatTile(args: {
  readonly address: ChatOpenAddress;
  readonly expected: ChatOpenExpectation;
  readonly tabId: string;
  readonly instanceId: string;
  readonly hostId: string;
  readonly ownerTag?: string;
}): string {
  const { address, expected, tabId, instanceId, hostId } = args;
  const store = useEpicCanvasStore.getState();
  if (store.tabsById[tabId] === undefined) {
    store.openEpicTabWithId(tabId, address.epicId, "Task");
  }
  const install = installChatOpenExpectation(address, expected, "agt-public-1");
  if (install.kind !== "filed" && install.kind !== "joined") {
    throw new Error("the expectation was not filed");
  }
  const { placement } = openTileReportingPlacement(
    {
      ...tileIntent(
        {
          ...makeOpenableNodeRef({
            id: address.chatId,
            instanceId,
            type: "chat",
            name: "Fix the build",
            hostId,
          }),
          ...(args.ownerTag === undefined
            ? {}
            : { ownerUserId: args.ownerTag }),
        },
        { tabId },
        "explicit",
        "direct_ui",
      ),
      addressAuthority: chatPlacementAuthority({
        address,
        token: install.token,
        ownerUserId: expected.ownerUserId,
        focusOnly: false,
        checkDestination: () => true,
      }),
    },
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
  if (placement.kind !== "created") throw new Error("no tile was created");
  return placement.instanceId;
}

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
}));
vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: undefined }),
}));

afterAll(() => {
  vi.doUnmock("@/lib/epic-selectors");
  vi.doUnmock("@/hooks/host/use-host-directory-entry");
  vi.doUnmock("@traycer-clients/shared/host-transport/remote/index");
  vi.doUnmock("@/lib/host");
  vi.doUnmock("@/lib/host/use-durable-stream-transport");
  vi.doUnmock("@/stores/chats/skeleton-resume-cache");
  vi.doUnmock("@/stores/tabs/use-system-tab-modal");
  vi.doUnmock("@/lib/layout-overrides");
});

/** Matches `createRequestContextFixture`'s default identity. */
const FIXTURE_USER_ID = "user-fixture-1";
const RELAY_URL = "wss://relay.test/attach";
const REMOTE_HOST_ID = "chat-registry-remote-host";
const CHAT_PROFILE_USER_ID = "chat-test-user";

afterEach(() => {
  openTask = null;
  listedChatRef.value = null;
  directoryRef.value = null;
  forgetListedSandboxStates();
});

/** Puts the team sandbox, which the server starts and stops, in this state. */
function teamSandboxIs(state: "running" | "away"): void {
  const { hostId } = teamSandboxEntry;
  readySessionHosts.value = new Set(state === "running" ? [hostId] : []);
  useListedSandboxStatesStore.setState({
    byHostId: { [hostId]: state === "running" ? "awake" : "suspended" },
  });
}

/** The open task lists `chatId` on the team sandbox, with a copy in Traycer cloud. */
function publishTeamSandboxChat(chatId: string, ownerUserId: string): void {
  const { hostId } = teamSandboxEntry;
  directoryRef.value = directoryOf(teamSandboxEntry);
  listedChatRef.value = { hostId, userId: ownerUserId };
  openTask = openListedEpic("epic-1", hostId);
  openTask.store.setState({
    chatRecordHeads: {
      [chatRecordKey(ownerUserId, hostId, chatId)]: {
        headSha256: "a".repeat(64),
        publishedAt: 1,
        throughRecordSeq: 1,
      },
    },
  });
}

/** The team sandbox fixture with no app version, so this build may own a session on it. */
function ownableTeamSandbox(): RemoteHostDirectoryEntry {
  return {
    ...teamSandboxEntry,
    remoteStatus: { ...teamSandboxEntry.remoteStatus, appVersion: null },
  };
}

function remoteTarget(publicKey: string): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: REMOTE_HOST_ID,
    label: REMOTE_HOST_ID,
    kind: "remote",
    // Every remote host shares one fixed relay attach URL - a rotation is a
    // same-URL event by construction, so this stays identical across A/B.
    websocketUrl: RELAY_URL,
    version: "1.0.0",
    transportDialability: "dialable",
    publicKey,
    relayFuseGrace: false,
    sandbox: null,
    owner: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  };
}

function buildGlobalClient(): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    // A warm owner still reads its directory row after the tile unmounts.
    findHostById: (hostId) =>
      hostEntryRef.value?.hostId === hostId ? hostEntryRef.value : null,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
    }),
  );
  return client;
}

function fakeStreamSession(): IStreamSession {
  return {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    // Never negotiates: this fake exercises no version-dependent path.
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
  };
}

function fakeWsStreamClient(): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    subscribe: () => fakeStreamSession(),
    // The path a chat session opens through: `ChatStreamClient` re-reads its
    // skeleton-resume claim on every wire subscribe.
    subscribeWithParamsProvider: () => fakeStreamSession(),
    close: () => undefined,
    isClosed: () => false,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    isReady: () => true,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: "fake-stream-client",
  };
}

interface TrackedTransportRecord {
  readonly hostId: string;
  closeCount: number;
}

function createTrackedOpenTransport(): {
  readonly openTransport: (hostId: string) => DurableStreamTransport;
  readonly records: () => ReadonlyArray<TrackedTransportRecord>;
} {
  const records: TrackedTransportRecord[] = [];
  const openTransport = (hostId: string): DurableStreamTransport => {
    const record: TrackedTransportRecord = { hostId, closeCount: 0 };
    records.push(record);
    return {
      wsStreamClient: fakeWsStreamClient(),
      close: () => {
        record.closeCount += 1;
      },
    };
  };
  return { openTransport, records: () => records };
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={openTask}>{props.children}</EpicSessionContext>
    </QueryClientProvider>
  );
}

const LOCAL_HOST_ID = "chat-registry-local-host";
/**
 * This machine's host as the directory lists it: dialable at `websocketUrl`,
 * or, with a null URL, the booting twin `HostDirectoryService.snapshot()`
 * substitutes while the local snapshot is absent.
 */
function localEntry(
  websocketUrl: string | null,
  version: string,
): HostDirectoryEntry {
  return {
    hostId: LOCAL_HOST_ID,
    label: "This Mac",
    kind: "local",
    websocketUrl,
    version,
    transportDialability: websocketUrl === null ? "not-dialable" : "dialable",
  };
}

/** Publishes one host's lease the way the selection bridge does. */
function publishLease(lease: HostLeaseSnapshot): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: lease.hostId,
    effectiveHostId: lease.hostId,
    servingPeer: { kind: "computer", hostId: lease.hostId },
    noPeerPresentation: null,
    leases: [lease],
    selectionRevision: 1,
  });
}

function signIn(): void {
  signInTo(useAuthStore);
}

function signInTo(store: typeof useAuthStore): void {
  store.setState({
    status: "signed-in",
    profile: {
      userId: CHAT_PROFILE_USER_ID,
      userName: CHAT_PROFILE_USER_ID,
      email: `${CHAT_PROFILE_USER_ID}@example.com`,
    },
  });
}

function unauthorizedClose(doorReason: string | null): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "UNAUTHORIZED",
      reason: "test host refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...(doorReason === null ? {} : { doorReason }),
    },
  };
}

/**
 * Flushes effects and microtasks before a survival assertion: a release is
 * asynchronous, so a synchronous read would stay green even if a regression
 * released the handle one microtask after the rerender.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  accessRef.value = null;
});

describe("useChatSessionHandle owner identity (R-1)", () => {
  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    skeletonResumeCacheHooks.shouldLoad = null;
    skeletonResumeCacheHooks.hydrate = null;
    skeletonResumeCacheHooks.prewarmUsers.length = 0;
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  it("keeps an open tab while the listing is withheld", async () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    const globalClient = buildGlobalClient();
    expect(globalClient.getRequestContextUserId()).toBe(FIXTURE_USER_ID);
    globalClientRef.value = globalClient;
    const first = { ...remoteTarget("pubkey-a"), registrationRevision: "7" };
    hostEntryRef.value = first;

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-1", REMOTE_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;
    if (firstHandle === null) {
      throw new Error("expected initial handle");
    }
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);

    hostEntryRef.value = {
      hostId: first.hostId,
      label: first.label,
      owner: first.owner,
      kind: "remote",
      withheld: true,
      websocketUrl: null,
      version: null,
      transportDialability: "not-dialable",
    };
    rerender();
    expect.soft(tracked.records()[0].closeCount).toBe(0);
    expect(result.current === firstHandle).toBe(true);
  });

  it.each(["public key", "registration"])(
    "opens an open tab's stream again on a same-host change of $0",
    async (field) => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: CHAT_PROFILE_USER_ID,
          userName: CHAT_PROFILE_USER_ID,
          email: `${CHAT_PROFILE_USER_ID}@example.com`,
        },
      });
      const tracked = createTrackedOpenTransport();
      openTransportRef.fn = tracked.openTransport;
      const globalClient = buildGlobalClient();
      expect(globalClient.getRequestContextUserId()).toBe(FIXTURE_USER_ID);
      globalClientRef.value = globalClient;
      const first = { ...remoteTarget("pubkey-a"), registrationRevision: "7" };
      hostEntryRef.value = first;

      const { result, rerender } = renderHook(
        () => useChatSessionHandle("chat-1", REMOTE_HOST_ID, true),
        { wrapper },
      );

      await waitFor(() => {
        expect(result.current).not.toBeNull();
      });
      const firstHandle = result.current;
      if (firstHandle === null) {
        throw new Error("expected initial handle");
      }
      expect(tracked.records()).toHaveLength(1);
      expect(tracked.records()[0].closeCount).toBe(0);

      const replacement =
        field === "registration"
          ? { ...first, registrationRevision: "12" }
          : { ...first, publicKey: "pubkey-b" };
      hostEntryRef.value = replacement;
      rerender();

      await waitFor(() => {
        expect(tracked.records()).toHaveLength(2);
      });
      expect(result.current).toBe(firstHandle);
      expect(tracked.records()[0].closeCount).toBe(1);
      expect(tracked.records()[1].closeCount).toBe(0);
    },
  );

  it("acquires while a hinted durable skeleton load is still pending", async () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    skeletonResumeCacheHooks.shouldLoad = () => true;
    let hydrationStarted = false;
    skeletonResumeCacheHooks.hydrate = () => {
      hydrationStarted = true;
      return new Promise<void>(() => {});
    };
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("resume-prewarm-key");

    const { result } = renderHook(
      () => useChatSessionHandle("chat-resume-pending", REMOTE_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    expect(hydrationStarted).toBe(true);
    expect(tracked.records()).toHaveLength(1);
    expect(skeletonResumeCacheHooks.prewarmUsers).toContain(
      CHAT_PROFILE_USER_ID,
    );
  });

  // Control: the scope dropped the websocket URL, but only for a LOCAL
  // host. A remote host's relay attach URL is part of its owner identity, so
  // a move there still rebuilds, exactly as the public-key rotation above does.
  it("opens the stream again when a remote host's relay attach URL changes", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("pubkey-a");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-relay-1", REMOTE_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;

    hostEntryRef.value = {
      ...remoteTarget("pubkey-a"),
      websocketUrl: "wss://relay-2.test/attach",
    };
    rerender();

    await waitFor(() => {
      expect(tracked.records()).toHaveLength(2);
    });
    expect(result.current).toBe(firstHandle);
    expect(tracked.records()[0].closeCount).toBe(1);
  });

  it("builds the session that replaces an evicted one for the same chat with a later sessionGeneration, so a card's baseline tells the two apart", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("pubkey-a");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-generation-1", REMOTE_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const evicted = result.current;
    if (evicted === null) {
      throw new Error("expected initial handle");
    }

    hostEntryRef.value = {
      ...remoteTarget("pubkey-a"),
      owner: { kind: "user", id: "another-owner" },
    };
    rerender();
    await waitFor(() => {
      expect(result.current).not.toBeNull();
      expect(result.current).not.toBe(evicted);
    });
    const replacement = result.current;
    if (replacement === null) {
      throw new Error("expected the replacement handle");
    }

    expect(tracked.records()[0].closeCount).toBe(1);
    expect([replacement.epicId, replacement.chatId]).toEqual([
      evicted.epicId,
      evicted.chatId,
    ]);
    expect(replacement.sessionGeneration).toBeGreaterThan(
      evicted.sessionGeneration,
    );
  });
});

/**
 * Use the real mapper on a registry row so the
 * only thing that changes between the two renders is the cloud's connectivity
 * verdict. A synthetic literal would not do: it carries no `remoteStatus`, so
 * `hostUnavailability` falls to "offline" and the case under test cannot be
 * reached.
 */
describe("a live chat session survives a degraded liveness read", () => {
  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    useAuthStore.setState({ profile: null, status: "signed-out" });
    useSelectionAuthorityStore.getState().reset();
  });

  function mappedEntry(connectivity: HostConnectivity): HostDirectoryEntry {
    const item: HostListItem = {
      hostId: REMOTE_HOST_ID,
      displayName: REMOTE_HOST_ID,
      platform: "Ubuntu",
      kind: "personal",
      publicKey: "pubkey-a",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatePolicy: "manual",
      status: {
        connectivity,
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "2.0.0",
        lastSeenAt: "2026-08-01T00:00:00.000Z",
      },
    };
    return hostListItemToDirectoryEntry(item, RELAY_URL);
  }

  it("keeps the same handle and never closes the transport when connectivity goes `unknown`", async () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = mappedEntry("connectable");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-unknown-1", REMOTE_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const liveHandle = result.current;
    expect(tracked.records()).toHaveLength(1);

    // Redis liveness reads go degraded on the cloud side. Nothing about this
    // machine, this socket, or this chat changed.
    hostEntryRef.value = mappedEntry("unknown");
    rerender();

    // Flush effects and microtasks before asserting survival: release is
    // asynchronous (the release test above needs `waitFor`), so a synchronous
    // read here would stay green even if a regression released the handle one
    // microtask after the rerender.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).toBe(liveHandle);
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);
  });

  it("still releases the handle when the cloud CONFIRMS the host is offline, and no ready session is open", async () => {
    // The other direction, so the test above cannot pass by the registry
    // having simply stopped reacting to the directory at all. `readySessionHosts`
    // is empty (default) here - see the counterpart below for the same
    // transition WITH a ready session open, which must survive instead.
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = mappedEntry("connectable");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-offline-1", REMOTE_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });

    hostEntryRef.value = mappedEntry("offline");
    rerender();

    // The handle is released. The transport itself is not asserted here: the
    // registry lingers it deliberately, so a close count is a statement about
    // the eviction timer rather than about this decision.
    await waitFor(() => {
      expect(result.current).toBeNull();
    });
  });

  it("keeps the handle when the cloud CONFIRMS the host is offline but a ready session is open", async () => {
    // The cloud's offline verdict gates new dials. A ready session
    // keeps its transport.
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = mappedEntry("connectable");
    readySessionHosts.value = new Set([REMOTE_HOST_ID]);

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-offline-live-1", REMOTE_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const liveHandle = result.current;

    hostEntryRef.value = mappedEntry("offline");
    rerender();

    // Flush effects and microtasks before asserting survival: release is
    // asynchronous (the release test above needs `waitFor`), so a synchronous
    // read here would stay green even if a regression released the handle one
    // microtask after the rerender.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).toBe(liveHandle);
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);
  });

  // A remote host has no booting shape: what changes when it
  // restarts is the cloud's verdict, and a confirmed `offline` nulls the
  // transport key. The lease is what knows the restart was announced. The
  // control is the test above that still releases on the same verdict with no
  // lease vouching.
  it("keeps the handle through a confirmed offline while the lease says the restart is expected, and the same store revives", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = mappedEntry("connectable");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-restart-1", REMOTE_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const liveHandle = result.current;

    // The host announced its restart, then went down.
    act(() => {
      publishLease({
        hostId: REMOTE_HOST_ID,
        status: "restarting-expected",
        dead: null,
      });
    });
    hostEntryRef.value = mappedEntry("offline");
    rerender();
    await settle();
    expect(result.current).toBe(liveHandle);

    // And it is back.
    act(() => {
      publishLease({ hostId: REMOTE_HOST_ID, status: "ready", dead: null });
    });
    hostEntryRef.value = mappedEntry("connectable");
    rerender();
    await settle();
    expect(result.current).toBe(liveHandle);
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);
  });

  it("releases the held handle once the lease stops vouching and the host is still offline", async () => {
    signIn();
    openTransportRef.fn = createTrackedOpenTransport().openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = mappedEntry("connectable");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-restart-2", REMOTE_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    act(() => {
      publishLease({
        hostId: REMOTE_HOST_ID,
        status: "restarting-expected",
        dead: null,
      });
    });
    hostEntryRef.value = mappedEntry("offline");
    rerender();
    await settle();
    expect(result.current).not.toBeNull();

    // The episode ran out with the host still down.
    act(() => {
      publishLease({
        hostId: REMOTE_HOST_ID,
        status: "dead",
        dead: { reason: "offline" },
      });
    });
    await waitFor(() => {
      expect(result.current).toBeNull();
    });
  });
});

/**
 * A local host restart keeps the chat's store. The scope is the chat's
 * identity (host id, kind and owner identity), so neither the websocket URL
 * nor the host version is part of it, and the handle is held while the host is
 * coming back.
 */
describe("useChatSessionHandle through a local host restart (G1)", () => {
  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    useAuthStore.setState({ profile: null, status: "signed-out" });
    useSelectionAuthorityStore.getState().reset();
  });

  const FIRST_URL = "ws://127.0.0.1:55300/rpc";
  const RESPAWN_URL = "ws://127.0.0.1:61234/rpc";

  it.each([
    ["the websocket URL", localEntry(RESPAWN_URL, "2.0.0")],
    ["the host version", localEntry(FIRST_URL, "2.1.0")],
  ] as const)(
    "keeps the same store when %s changes, and never reopens the transport",
    async (_label, changed) => {
      signIn();
      const tracked = createTrackedOpenTransport();
      openTransportRef.fn = tracked.openTransport;
      globalClientRef.value = buildGlobalClient();
      hostEntryRef.value = localEntry(FIRST_URL, "2.0.0");

      const { result, rerender } = renderHook(
        () => useChatSessionHandle("chat-local-1", LOCAL_HOST_ID, true),
        { wrapper },
      );
      await waitFor(() => {
        expect(result.current).not.toBeNull();
      });
      const liveHandle = result.current;

      hostEntryRef.value = changed;
      rerender();
      await settle();

      // The same handle is the same store, so the same transcript. The owned
      // transport stays open and follows the endpoint itself: its re-dial on
      // an endpoint move is pinned in `durable-stream-transport.test.ts`.
      expect(result.current).toBe(liveHandle);
      expect(tracked.records()).toHaveLength(1);
      expect(tracked.records()[0].closeCount).toBe(0);
    },
  );

  it("keeps an at-floor owner while the host boots, and the URL returning revives the same store", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = localEntry(FIRST_URL, "2.0.0");

    const { result, rerender } = renderHook(
      () => useChatSessionHandle("chat-boot-1", LOCAL_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const liveHandle = result.current;

    // The restart: the directory swaps in the booting twin.
    hostEntryRef.value = localEntry(null, "2.0.0");
    rerender();
    await settle();
    expect(result.current).toBe(liveHandle);

    // The host publishes again, on a new port and a new build.
    hostEntryRef.value = localEntry(RESPAWN_URL, "2.1.0");
    rerender();
    await settle();
    expect(result.current).toBe(liveHandle);
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);
  });

  const losses: ReadonlyArray<
    readonly [string, (client: HostClient<HostRpcRegistry>) => void]
  > = [
    [
      "the request context is cleared",
      (client) => {
        client.setRequestContext(null);
      },
    ],
    [
      "the directory entry goes missing",
      () => {
        hostEntryRef.value = null;
      },
    ],
  ];

  it.each(losses)(
    "still releases the booting host's handle when %s",
    async (_label, loseIt) => {
      signIn();
      openTransportRef.fn = createTrackedOpenTransport().openTransport;
      const globalClient = buildGlobalClient();
      globalClientRef.value = globalClient;
      hostEntryRef.value = localEntry(FIRST_URL, "2.0.0");

      const { result, rerender } = renderHook(
        () => useChatSessionHandle("chat-boot-lost-1", LOCAL_HOST_ID, true),
        { wrapper },
      );
      await waitFor(() => {
        expect(result.current).not.toBeNull();
      });
      hostEntryRef.value = localEntry(null, "2.0.0");
      rerender();
      await settle();
      // Held by the booting shape, so the release below is the loss's doing.
      expect(result.current).not.toBeNull();

      loseIt(globalClient);
      rerender();
      await waitFor(() => {
        expect(result.current).toBeNull();
      });
    },
  );
  it("does not acquire an owner for a below-floor host in the local booting shape", () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = localEntry(null, "1.5.4");

    const { result } = renderHook(
      () => useChatSessionHandle("chat-boot-below-floor", LOCAL_HOST_ID, true),
      { wrapper },
    );

    expect(result.current).toBeNull();
    expect(tracked.records()).toHaveLength(0);
  });

  it("releases an at-floor remote owner when appVersion falls below floor during restarting-expected", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    const remote = remoteTarget("pubkey-a");
    const remoteAtFloor: RemoteHostDirectoryEntry = {
      ...remote,
      websocketUrl: null,
      transportDialability: "not-dialable",
      version: "9.9.9",
      remoteStatus: { ...remote.remoteStatus, appVersion: "2.0.0" },
    };
    hostEntryRef.value = remoteAtFloor;
    publishLease({
      hostId: REMOTE_HOST_ID,
      status: "restarting-expected",
      dead: null,
    });

    const registry = getChatSessionRegistry();
    const releaseHandle = vi.spyOn(registry, "releaseHandle");
    try {
      const { result, rerender } = renderHook(
        () =>
          useChatSessionHandle(
            "chat-remote-restart-below-floor",
            REMOTE_HOST_ID,
            true,
          ),
        { wrapper },
      );
      await waitFor(() => {
        expect(result.current).not.toBeNull();
      });
      expect(tracked.records()).toHaveLength(1);
      const owner = result.current;
      if (owner === null) throw new Error("remote chat owner was not acquired");

      const remoteBelowFloor: RemoteHostDirectoryEntry = {
        ...remoteAtFloor,
        remoteStatus: { ...remoteAtFloor.remoteStatus, appVersion: "1.5.4" },
      };
      hostEntryRef.value = remoteBelowFloor;
      rerender();
      await waitFor(() => {
        expect(result.current).toBeNull();
      });
      await waitFor(() => {
        expect(releaseHandle).toHaveBeenCalledWith(
          "epic-1",
          "chat-remote-restart-below-floor",
          REMOTE_HOST_ID,
          owner,
        );
      });
      expect(
        registry.peek(
          "epic-1",
          "chat-remote-restart-below-floor",
          REMOTE_HOST_ID,
        ),
      ).toBe(owner);
    } finally {
      releaseHandle.mockRestore();
    }
  });

  it("keeps an at-floor remote owner when its absent endpoint is covered by restarting-expected", async () => {
    signIn();
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    globalClientRef.value = buildGlobalClient();
    const remote = remoteTarget("pubkey-a");
    const remoteAtFloor: RemoteHostDirectoryEntry = {
      ...remote,
      websocketUrl: null,
      transportDialability: "not-dialable",
      remoteStatus: { ...remote.remoteStatus, appVersion: "2.0.0" },
    };
    hostEntryRef.value = remoteAtFloor;
    publishLease({
      hostId: REMOTE_HOST_ID,
      status: "restarting-expected",
      dead: null,
    });

    const { result } = renderHook(
      () =>
        useChatSessionHandle(
          "chat-remote-restart-at-floor",
          REMOTE_HOST_ID,
          true,
        ),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });

    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);
  });
});

describe("useChatSessionHandle retryFromUser silence gate", () => {
  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  function signInAndBind(fake: FakeStreamClient): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    openTransportRef.fn = () => ({
      wsStreamClient: fake,
      close: () => {
        fake.close();
      },
    });
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("pubkey-a");
  }

  it("wakes the bound FakeStreamClient when silentFor is true, and only re-subscribes when it is false", async () => {
    const fake = new FakeStreamClient(false);
    const reconnectAll = vi.spyOn(fake, "reconnectAll");
    signInAndBind(fake);

    const { result } = renderHook(
      () => useChatSessionHandle("chat-silence-1", REMOTE_HOST_ID, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const handle = result.current;
    if (handle === null) {
      throw new Error("expected a chat session handle");
    }

    fake.silentFor = true;
    handle.store.getState().retryFromUser();
    expect(reconnectAll).toHaveBeenCalledWith("user-retry", {
      probeFirst: false,
      wakeProbe: null,
    });

    reconnectAll.mockClear();
    fake.silentFor = false;
    handle.store.getState().retryFromUser();
    expect(reconnectAll).not.toHaveBeenCalled();
  });
});

/**
 * The production `streamClientFactory` wraps the real `ChatStreamClient` in a
 * hand-written handle. A probe it forgets to forward reads as absent in the
 * store (the optional ones collapse to `false`/`null`), and a double that
 * implements the probe itself can never see that.
 */
type HandleProbe = Extract<keyof ChatStreamClientHandle, `${string}Supported`>;

const PROBE_NAMES = [
  "sameTurnSteeringProtocolSupported",
  "draftBlobBridgeSupported",
  "interviewSettlementActionsProtocolSupported",
  "autoPermissionModeProtocolSupported",
  "ultracodeProtocolSupported",
  "deferredTriggerProtocolSupported",
  "requestsProtocolSupported",
  "queuePauseReasonProtocolSupported",
  "managedCommandsOpenOnlyProtocolSupported",
  "historyFactProtocolSupported",
  "queuedSteerRestartConfirmationSupported",
  "spokenSendProtocolSupported",
  "queuedWorktreeIntentProtocolSupported",
  "sendCheckProtocolSupported",
  "accessPublicationProtocolSupported",
  "secretSavedProtocolSupported",
  "focusedIndexProtocolSupported",
] as const satisfies readonly HandleProbe[];

// A `...Supported` member the handle gains and this list lacks resolves the
// type to `never`, so the assignment stops compiling.
type EveryHandleProbe<T extends readonly HandleProbe[]> = [
  Exclude<HandleProbe, T[number]>,
] extends [never]
  ? T
  : never;
const FORWARDED_PROBES: EveryHandleProbe<typeof PROBE_NAMES> = PROBE_NAMES;

/** What the session derives from each probe once the connection opens. */
const STORE_READS: Record<
  (typeof FORWARDED_PROBES)[number],
  (handle: ChatSessionStoreHandle) => unknown
> = {
  sameTurnSteeringProtocolSupported: (h) =>
    h.store.getState().steerProtocolSupported,
  draftBlobBridgeSupported: (h) => h.store.getState().draftBlobBridgeSupported,
  interviewSettlementActionsProtocolSupported: (h) =>
    h.store.getState().interviewDeliveryRetryProtocolSupported,
  autoPermissionModeProtocolSupported: (h) =>
    h.store.getState().autoPermissionModeProtocolSupported,
  ultracodeProtocolSupported: (h) =>
    h.store.getState().ultracodeProtocolSupported,
  deferredTriggerProtocolSupported: (h) =>
    h.store.getState().deferredTriggerProtocolSupported,
  requestsProtocolSupported: (h) =>
    h.store.getState().requestsProtocolSupported,
  queuePauseReasonProtocolSupported: (h) =>
    h.store.getState().queuePauseReasonProtocolSupported,
  managedCommandsOpenOnlyProtocolSupported: (h) =>
    h.store.getState().managedCommandsOpenOnly,
  historyFactProtocolSupported: (h) =>
    h.store.getState().historyFactProtocolSupported,
  queuedSteerRestartConfirmationSupported: (h) =>
    h.store.getState().queuedSteerRestartConfirmationSupported(),
  spokenSendProtocolSupported: (h) => h.store.getState().takesSpokenMessages(),
  sendCheckProtocolSupported: (h) => h.sendChecks?.supported(),
  queuedWorktreeIntentProtocolSupported: (h) =>
    h.store.getState().queuedWorktreeIntentProtocolSupported,
  accessPublicationProtocolSupported: (h) =>
    h.store.getState().publication?.kind === "unavailable",
  secretSavedProtocolSupported: (h) => h.savedSecrets?.view.getState().canTell,
  // A full window alone would answer for the Focused view on a line without it.
  focusedIndexProtocolSupported: (h) =>
    h.store.getState().snapshotLoaded &&
    h.transcripts?.ready("focused") === false,
};

/** An ordinary send from the composer, on the wire and not yet answered. */
function sendTypedMessage(handle: ChatSessionStoreHandle | null): string {
  act(() => {
    handle?.store.getState().sendMessage({
      content: sendable(CONTENT),
      sender: { type: "user", userId: CHAT_PROFILE_USER_ID },
      settings: SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: { content: CONTENT, browserAnnotations: [] },
    });
  });
  const sent = Object.keys(handle?.store.getState().pendingActions ?? {}).at(0);
  if (sent === undefined) throw new Error("the message was not sent");
  return sent;
}

describe("the production chat stream client factory forwards every probe", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  async function openChatAtHost(
    chatId: string,
    hostId: string,
    fake: FakeStreamClient,
  ) {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    openTransportRef.fn = () => ({
      wsStreamClient: fake,
      close: () => {
        fake.close();
      },
    });
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value =
      hostId === POOL_HOST_ID
        ? poolEntry
        : { ...remoteTarget("pubkey-a"), hostId };
    const { result } = renderHook(
      () => useChatSessionHandle(chatId, hostId, true),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const handle = result.current;
    if (handle === null) {
      throw new Error("expected a chat session handle");
    }
    return handle;
  }

  async function openChat(chatId: string, fake: FakeStreamClient) {
    return openChatAtHost(chatId, REMOTE_HOST_ID, fake);
  }

  it.each(["enrolment_broken", "host_claimed", null] as const)(
    "does not revalidate sign-in for a host-token stream close (%s)",
    async (doorReason) => {
      const fake = new FakeStreamClient(true);
      authServiceStub.revalidateCurrentContext.mockClear();
      await openChatAtHost("chat-host-token-close", REMOTE_HOST_ID, fake);
      await waitFor(() => expect(fake.sessions).toHaveLength(1));

      act(() => {
        fake.sessions[0]?.emitClosed(unauthorizedClose(doorReason));
      });

      expect(authServiceStub.revalidateCurrentContext).not.toHaveBeenCalled();
    },
  );

  it("still revalidates sign-in for the pool stream", async () => {
    const fake = new FakeStreamClient(true);
    authServiceStub.revalidateCurrentContext.mockClear();
    await openChatAtHost("chat-pool-close", POOL_HOST_ID, fake);
    await waitFor(() => expect(fake.sessions).toHaveLength(1));

    act(() => {
      fake.sessions[0]?.emitClosed(unauthorizedClose(null));
    });

    expect(authServiceStub.revalidateCurrentContext).toHaveBeenCalledTimes(1);
  });

  /** A sleeping team sandbox's published chat, whose stream the pool serves. */
  async function openAsleepOnPool(chatId: string) {
    const ownerHostId = teamSandboxEntry.hostId;
    const chatClient = new FakeStreamClient(true);
    const openedHostIds: string[] = [];
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CHAT_PROFILE_USER_ID,
        userName: CHAT_PROFILE_USER_ID,
        email: `${CHAT_PROFILE_USER_ID}@example.com`,
      },
    });
    openTransportRef.fn = (servingHostId) => {
      openedHostIds.push(servingHostId);
      return {
        wsStreamClient: chatClient,
        close: () => chatClient.close(),
      };
    };
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = teamSandboxEntry;
    publishTeamSandboxChat(chatId, CHAT_PROFILE_USER_ID);
    teamSandboxIs("away");

    const { result } = renderHook(
      () => useChatSessionHandle(chatId, ownerHostId, true),
      { wrapper },
    );
    await waitFor(() => expect(openedHostIds).toEqual([POOL_HOST_ID]));
    await waitFor(() => expect(result.current).not.toBeNull());
    await waitFor(() => expect(chatClient.sessions).toHaveLength(1));
    const handle = result.current;
    if (handle === null) {
      throw new Error("expected a chat session handle");
    }
    return { handle, chatClient };
  }

  it("revalidates sign-in when the pool serves a sleeping team sandbox's chat", async () => {
    authServiceStub.revalidateCurrentContext.mockClear();
    const { chatClient } = await openAsleepOnPool("chat-at-rest-on-pool");

    act(() => {
      chatClient.sessions[0]?.emitClosed(unauthorizedClose(null));
    });

    expect(authServiceStub.revalidateCurrentContext).toHaveBeenCalledTimes(1);
  });

  it("a person's retry redials the peer serving the chat, not the chat's own host", async () => {
    const { handle } = await openAsleepOnPool("chat-retry-on-pool");
    redialRemoteSessionsFor.mockClear();

    act(() => {
      handle.store.getState().retryFromUser();
    });

    expect(redialRemoteSessionsFor).toHaveBeenCalledExactlyOnceWith(
      POOL_HOST_ID,
      "user-retry",
    );
  });

  it("declares a tagged record on the next loadRange after reconnecting on the held-records line", async () => {
    const fake = new FakeStreamClient(false);
    const snapshot = snapshotEnvelope([], []);
    const handle = await openChat(IDS.chatId, fake);
    const session = fake.sessions[0];
    const minor = CHAT_SUBSCRIBE_HELD_RECORDS_MINOR;
    act(() => {
      session.negotiatedSchemaVersion = { major: 1, minor: minor - 1 };
      session.emitStatus("open");
      session.emitStatus("reconnecting");
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emitStatus("open");
      session.emit(
        {
          ...snapshot,
          snapshot: {
            ...openChatWindowedSnapshotSchema.parse(snapshot.snapshot),
            rowCount: 2,
            tail: { fromOrdinal: 2, messages: [], events: [] },
          },
        },
        null,
      );
    });
    const first = chatLoadRangeRequestSchema.parse(
      session.framesOfKind("loadRange")[0].request,
    );
    expect(first.held).toBeUndefined();
    act(() => {
      const answer = rangeEnvelope([], [assistantRow([])]);
      session.emit(
        {
          ...answer,
          range: {
            ...openChatRangeResponseSchema.parse(answer.range),
            requestId: first.requestId,
            rowIds: ["assistant-1"],
            reachedEnd: false,
            recordTags: { messages: { "assistant-1": "v1" }, events: {} },
          },
        },
        null,
      );
      handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 1, toOrdinal: 2 });
    });
    expect(session.framesOfKind("loadRange")[1]).toMatchObject({
      request: {
        fromOrdinal: 1,
        held: [{ kind: "message", id: "assistant-1", tag: "v1" }],
      },
    });
  });

  async function acceptBeforeDisconnect(
    tagged: boolean,
    queued: boolean,
    acknowledged: boolean,
  ) {
    const fake = new FakeStreamClient(false);
    const handle = await openChat(IDS.chatId, fake);
    const session = fake.sessions[0];
    const state = handle.store.getState;
    const envelope = snapshotEnvelope([], []);
    const snapshot = {
      ...openChatWindowedSnapshotSchema.parse(envelope.snapshot),
      chatRole: { kind: "bot" },
      publication: { kind: "published" },
      accessVerdict: { kind: "allowed" },
    };
    const tail = {
      messages: [],
      events: [],
      ...(tagged ? { recordTags: { messages: {}, events: {} } } : {}),
    };
    const active = {
      runStatus: "running",
      turnInProgress: true,
      activeTurn: runningTurn("other"),
    };
    act(() => {
      session.negotiatedSchemaVersion = {
        major: 1,
        minor: tagged
          ? CHAT_SUBSCRIBE_RECORDS_MINOR
          : CHAT_SUBSCRIBE_RECORDS_MINOR - 1,
      };
      session.emitStatus("open");
      session.emit(
        {
          ...envelope,
          snapshot: {
            ...snapshot,
            ...(queued ? active : {}),
            ...(tagged
              ? { recordIndexRevision: 1, turns: [], liveTurnIds: [] }
              : {}),
            tail: { ...tail, fromOrdinal: 0 },
          },
        },
        null,
      );
    });
    const clientActionId = sendTypedMessage(handle);
    const messageId = state().pendingActions[clientActionId].messageId;
    if (!messageId) throw new Error("No outgoing message");
    if (acknowledged)
      act(() => {
        session.emit(
          {
            ...IDS,
            kind: "actionAck",
            hasBinaryPayload: false,
            clientActionId,
            action: "send",
            status: "accepted",
            reason: null,
            code: null,
            backgroundStopTaskIds: [],
          },
          null,
        );
      });
    if (acknowledged)
      expect(state().acceptedActions[clientActionId]).toMatchObject({
        confirmedByHost: false,
      });
    expect(state().pendingUserMessages).toHaveLength(queued ? 0 : 1);
    act(() => {
      session.emitStatus("reconnecting");
      session.emitStatus("open");
    });
    return {
      state,
      session,
      snapshot,
      active,
      envelope,
      messageId,
      clientActionId,
      tail,
    };
  }

  it.each([
    { proof: "manifest", queued: false, ack: true, running: false },
    { proof: "manifest", queued: true, ack: true, running: true },
    { proof: "manifest", queued: true, ack: false, running: false },
    { proof: "manifest", queued: false, ack: false, running: false },
    { proof: "manifest", queued: false, ack: true, running: true },
    { proof: "page", queued: false, ack: true, running: false },
    { proof: "index", queued: false, ack: true, running: false },
    { proof: "none", queued: false, ack: true, running: false },
    { proof: "legacy", queued: false, ack: true, running: false },
    { proof: "legacy", queued: true, ack: true, running: true },
  ])(
    "reconciles an accepted cold send by $proof (queued $queued, ack $ack, running $running)",
    async ({ proof, queued, ack, running }) => {
      const tagged = proof !== "legacy";
      const {
        state,
        session,
        snapshot,
        active,
        envelope,
        messageId,
        clientActionId,
        tail,
      } = await acceptBeforeDisconnect(tagged, queued, ack);
      // The suffix proves the page edge before the prefix or any bodies arrive.
      const ordinal = proof === "page" ? 500 : 0;
      const rowCount = proof === "none" ? 0 : ordinal + 1;
      const group = {
        turnId: "m/" + messageId,
        terminal: true,
        state: "present",
        order: [{ kind: "message", id: messageId, tag: "new" }],
        placement: {
          epoch: 1,
          indexRevision: 2,
          rows: [{ rowId: messageId, ordinal, hidden: false, context: {} }],
        },
      };
      const indexed = proof === "index" || proof === "page";
      const entry = {
        rowId: messageId,
        role: "user",
        createdAt: 2,
        byteLength: 64,
        bodyDigest: "user",
      };
      const turns = proof === "none" || proof === "index" ? [] : [group];
      act(() => {
        session.emit(
          {
            ...envelope,
            snapshot: {
              ...snapshot,
              transcriptEpoch: 1,
              rowCount,
              ...(running ? active : { turnInProgress: false }),
              tail: { ...tail, fromOrdinal: rowCount },
              ...(tagged
                ? { recordIndexRevision: 2, liveTurnIds: [], turns }
                : {}),
              ...(indexed
                ? {
                    indexSuffix: {
                      base: null,
                      indexRevision: 2,
                      fromOrdinal: ordinal,
                      entries: [entry],
                    },
                  }
                : {}),
            },
          },
          null,
        );
      });
      expect(state().transcriptWindow.rowCount).toBe(rowCount);
      expect(state().messages).toHaveLength(0);
      if (proof === "none") {
        expect(state().failedSendRestoration?.content).toEqual(CONTENT);
        return;
      }
      if (tagged) {
        expect(state().pendingActions[clientActionId]).toBeUndefined();
        if (queued || !ack)
          expect(state().acceptedActions[clientActionId]?.confirmedByHost).toBe(
            true,
          );
        if (running)
          act(() =>
            session.emit(
              {
                ...IDS,
                kind: "turnStateChanged",
                hasBinaryPayload: false,
                turnInProgress: false,
                activeTurn: null,
                runStatus: "idle",
              },
              null,
            ),
          );
        expect(state().pendingUserMessages).toHaveLength(0);
      }
      expect(state().failedSendRestoration).toBeNull();
      expect(state().errorNotices).toHaveLength(0);
      expect(session.framesOfKind("send")).toHaveLength(1);
      if (tagged && !queued) {
        const copies = () =>
          [...transcriptPendingRows(state()), ...state().messages].filter(
            (m) => m.messageId === messageId,
          );
        expect(copies()).toHaveLength(1);
        const message = {
          ...steerUser(messageId, 2),
          message: { kind: "user", content: CONTENT, browserAnnotations: [] },
        };
        act(() =>
          session.emit(
            {
              ...IDS,
              kind: "turn",
              hasBinaryPayload: false,
              turns: [group],
              answer: null,
              bodies: {
                messages: [message],
                events: [],
                recordTags: { messages: { [messageId]: "new" }, events: {} },
              },
            },
            null,
          ),
        );
        expect(state().messages.map((m) => m.messageId)).toContain(messageId);
        expect(copies()).toHaveLength(1);
        expect(state().failedSendRestoration).toBeNull();
      }
    },
  );

  it.each([
    "later",
    "deleted",
    "removed",
    "index",
    "warm",
    "running",
    "unknown",
  ])(
    "waits for evidence on a second snapshot of an accepted cold send (%s)",
    async (mode) => {
      const { state, session, snapshot, active, envelope, messageId, tail } =
        await acceptBeforeDisconnect(true, false, true);
      const entry = {
        rowId: messageId,
        role: "user",
        createdAt: 2,
        byteLength: 64,
        bodyDigest: "user",
      };
      const copies = () =>
        [...transcriptPendingRows(state()), ...state().messages].filter(
          (m) => m.messageId === messageId,
        );
      function publish(epoch: number) {
        const first = epoch === 1;
        const named =
          first && mode !== "later" && mode !== "unknown" && mode !== "index";
        const revision = epoch + 1;
        const rowCount = first ? 1 : 0;
        const group = {
          turnId: "m/" + messageId,
          terminal: true,
          state: named ? "present" : "removed",
          order: named ? [{ kind: "message", id: messageId, tag: "new" }] : [],
          placement: {
            epoch,
            indexRevision: revision,
            rows: named
              ? [{ rowId: messageId, ordinal: 0, hidden: false, context: {} }]
              : [],
          },
        };
        const message = {
          ...steerUser(messageId, 2),
          message: { kind: "user", content: CONTENT, browserAnnotations: [] },
        };
        act(() =>
          session.emit(
            {
              ...envelope,
              snapshot: {
                ...snapshot,
                transcriptEpoch: epoch,
                rowCount,
                recordIndexRevision: revision,
                liveTurnIds: [],
                turns: named || mode === "removed" ? [group] : [],
                ...(first && mode === "running"
                  ? active
                  : { turnInProgress: false }),
                tail:
                  first && mode === "warm"
                    ? {
                        fromOrdinal: 0,
                        messages: [message],
                        events: [],
                        recordTags: {
                          messages: { [messageId]: "new" },
                          events: {},
                        },
                      }
                    : { ...tail, fromOrdinal: rowCount },
                ...(first && mode === "index"
                  ? {
                      indexSuffix: {
                        base: null,
                        indexRevision: revision,
                        fromOrdinal: 0,
                        entries: [entry],
                      },
                    }
                  : {}),
                ...(first && mode === "later"
                  ? {
                      indexSuffix: {
                        base: null,
                        indexRevision: revision,
                        fromOrdinal: 1,
                        entries: [],
                      },
                    }
                  : {}),
              },
            },
            null,
          ),
        );
      }
      function complete(epoch: number) {
        const current =
          mode === "unknown" ? { ...entry, rowId: "unrelated" } : entry;
        act(() =>
          session.emit(
            {
              ...IDS,
              kind: "skeletonChunk",
              hasBinaryPayload: false,
              chunk: {
                epoch,
                recordIndexRevision: epoch + 1,
                fromOrdinal: 0,
                entries: epoch === 1 ? [current] : [],
                isFinal: true,
              },
            },
            null,
          ),
        );
      }
      publish(1);
      expect(state().failedSendRestoration).toBeNull();
      expect(copies()).toHaveLength(1);
      if (mode === "later" || mode === "unknown") {
        act(() =>
          session.emit(
            {
              ...IDS,
              kind: "turnStateChanged",
              hasBinaryPayload: false,
              turnInProgress: false,
              activeTurn: null,
              runStatus: "idle",
            },
            null,
          ),
        );
        expect(state().failedSendRestoration).toBeNull();
        expect(copies()).toHaveLength(1);
        complete(1);
        if (mode === "unknown") {
          expect(state().failedSendRestoration?.content).toEqual(CONTENT);
          return;
        }
        expect(copies()).toHaveLength(1);
        expect(state().failedSendRestoration).toBeNull();
      }
      if (mode !== "removed") {
        act(() => session.emitStatus("reconnecting"));
        expect(copies()).toHaveLength(1);
        act(() => session.emitStatus("open"));
      }
      publish(2);
      complete(2);
      expect(state().failedSendRestoration).toBeNull();
      expect(copies()).toHaveLength(0);
      expect(session.framesOfKind("send")).toHaveLength(1);
    },
  );
  it.each([1, 9, 60])(
    "loads %i steer-only owners through the registry with visible Focused rows first",
    async (count) => {
      const fake = new FakeStreamClient(false);
      const switching = count === 1;
      setCourierDetailedView(IDS.chatId, switching);
      const session = await openChat(IDS.chatId, fake);
      const view = session.transcripts;
      if (!view) throw new Error("Expected transcript windows");
      // In the saved 501-row chat, row 475 was just above the first screen.
      const start = count === 60 ? 440 : 0;
      const ids = Array.from({ length: count }, (_, i) => "id" + i);
      const base = { ...IDS, hasBinaryPayload: false };
      const empty = {
        messages: [],
        events: [],
        recordTags: { messages: {}, events: {} },
      };
      const snap = snapshotEnvelope([], []);
      const common = {
        ...openChatWindowedSnapshotSchema.parse(snap.snapshot),
        transcriptEpoch: 1,
        recordIndexRevision: 2,
        chatRole: { kind: "bot" },
        publication: { kind: "published" },
        accessVerdict: { kind: "allowed" },
        liveTurnIds: [],
      };
      const version = { major: 1, minor: CHAT_SUBSCRIBE_RECORDS_MINOR };
      const main = fake.sessions[0];
      if (switching)
        act(() => {
          main.negotiatedSchemaVersion = version;
          main.emitStatus("open");
          main.emit(
            {
              ...snap,
              snapshot: {
                ...common,
                rowCount: 0,
                tail: { ...empty, fromOrdinal: 0 },
                turns: [],
              },
            },
            null,
          );
          view.open("focused");
        });
      const client = switching ? fake.sessions[1] : main;
      const groups = ids.map((id, ordinal) => ({
        turnId: "t/" + id,
        terminal: true,
        state: "present",
        order: [
          { kind: "message", id: "u" + id, tag: "m" },
          { kind: "message", id, tag: "m" },
          { kind: "event", id: "e" + id, tag: "e" },
        ],
        placement: {
          epoch: 1,
          indexRevision: 2,
          rows: [
            {
              rowId: "u" + id,
              ordinal: start + ordinal,
              hidden: false,
              context: {},
            },
          ],
        },
      }));
      const messages = ids.flatMap((id, i) => [
        steerUser("u" + id, i + 1),
        assistantWithBlocks(id, i + 1, id, [steer("u" + id, i + 1)]),
      ]);
      const entries = ids.map((id, i) => ({
        rowId: "u" + id,
        role: "user",
        createdAt: i + 1,
        byteLength: 64,
        bodyDigest: id,
        focusedClass: "drawn",
      }));
      entries.push({
        rowId: "assistant:trail",
        role: "assistant",
        createdAt: 20,
        byteLength: 0,
        bodyDigest: "trail",
        focusedClass: "none",
      });
      entries.unshift(
        ...Array.from({ length: start }, (_, i) => ({
          rowId: "older-" + i,
          role: "assistant",
          createdAt: 0,
          byteLength: 0,
          bodyDigest: "older-" + i,
          focusedClass: "none",
        })),
      );
      const store = () => view.storeOf("focused");
      const reads = () =>
        client
          .framesOfKind("readTurn")
          .map((frame) => readTurnSchema.parse(frame).request);
      act(() => {
        client.negotiatedSchemaVersion = version;
        client.emitStatus("open");
        client.emit(
          {
            ...snap,
            snapshot: {
              ...common,
              rowCount: entries.length,
              tail: {
                fromOrdinal: start,
                messages,
                events: [],
                recordTags: {
                  messages: Object.fromEntries(
                    messages.map((m) => [m.messageId, "m"]),
                  ),
                  events: {},
                },
              },
              turns: groups,
              focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION },
            },
          },
          null,
        );
        client.emit(
          {
            ...base,
            kind: "skeletonChunk",
            chunk: {
              epoch: 1,
              recordIndexRevision: 2,
              fromOrdinal: 0,
              entries,
              isFinal: true,
            },
          },
          null,
        );
        if (count === 9)
          store()
            .getState()
            .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: count });
      });
      const opening = { savedPlace: null, oldHistory: null };
      const screen = renderHook(() =>
        useFirstScreenLoaded(store(), {
          index: "focused",
          opening,
          standing: "current",
          replaces: false,
          firstPresentation: true,
        }),
      );
      const windowBefore = store().getState().transcriptWindow;
      const first =
        openingScreenOrdinals({
          window: windowBefore,
          opening,
          index: "focused",
          screenHeightPx: window.innerHeight,
          exchangePeers: windowBefore.exchangePeers,
        }) ?? [];
      const visible = new Set(first.map((at) => "t/" + ids[at - start]));
      if (count === 60) {
        expect(screen.result.current).toBe(false);
        expect(first.length).toBeGreaterThan(8);
        expect(first).not.toContain(475);
        vi.useFakeTimers();
        onTestFinished(() => {
          vi.useRealTimers();
        });
      }
      expect(reads()).toHaveLength(Math.min(count, 8));
      function checkReadAhead(n: number) {
        if (n + 1 === visible.size) {
          // No extra round trip for the initial page of held rows.
          expect(screen.result.current).toBe(true);
          act(() =>
            store().getState().reportVisibleTranscriptRange({
              fromOrdinal: 482,
              toOrdinal: 500,
            }),
          );
        }
        if (n === 31) {
          const window = store().getState().transcriptWindow;
          expect(window.turnLayout?.rows.some((r) => r.ordinal === 475)).toBe(
            true,
          );
          act(() =>
            store().getState().reportVisibleTranscriptRange({
              fromOrdinal: 475,
              toOrdinal: 493,
            }),
          );
        }
      }
      const before = client.framesOfKind("loadRange").length;
      for (let n = 0; n < count; n++) {
        if (count === 60 && n % 8 === 0)
          act(() => {
            vi.advanceTimersByTime(100);
          });
        const req = reads()[n];
        if (count === 60 && n < visible.size)
          expect(visible.has(req.turnId)).toBe(true);
        const id = req.turnId.slice(2);
        expect(req.want).toEqual([{ kind: "event", id: "e" + id }]);
        const event = { ...turnEvent("e" + id, id), type: "turn.completed" };
        act(() =>
          client.emit(
            {
              ...base,
              kind: "turn",
              turns: groups.filter((g) => g.turnId === req.turnId),
              answer: {
                turnId: req.turnId,
                requestId: req.requestId,
                status: "ok",
                unchanged: [],
                unavailable: [],
              },
              bodies: {
                messages: [],
                events: [event],
                recordTags: { events: { ["e" + id]: "e" }, messages: {} },
              },
            },
            null,
          ),
        );
        if (count === 60) checkReadAhead(n);
        expect(reads()).toHaveLength(Math.min(count, 9 + n));
      }
      expect(new Set(reads().map((r) => r.turnId))).toEqual(
        new Set(groups.map((g) => g.turnId)),
      );
      expect(view.ready("focused")).toBe(true);
      expect(screen.result.current).toBe(true);
      screen.unmount();
      expect(store().getState().transcriptWindow.turns?.frozen.size).toBe(0);
      expect(client.framesOfKind("loadRange")).toHaveLength(before);
    },
  );

  it("forwards a missing turn and rejects a backwards index through the production registry", async () => {
    const fake = new FakeStreamClient(false);
    const handle = await openChat(IDS.chatId, fake);
    const session = fake.sessions[0];
    const reconnect = vi.spyOn(session, "requestReconnect");
    const frame = snapshotEnvelope([], []);
    const snapshot = openChatWindowedSnapshotSchema.parse(frame.snapshot);
    const placement = {
      epoch: 0,
      indexRevision: 2,
      rows: [{ rowId: "assistant:t", ordinal: 0, hidden: false, context: {} }],
    };
    const turn = {
      turnId: "t/t",
      terminal: true,
      state: "present",
      order: [{ kind: "message", id: "a", tag: "a1" }],
      placement,
    };
    const opening = {
      ...frame,
      snapshot: {
        ...snapshot,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        rowCount: 1,
        recordIndexRevision: 2,
        liveTurnIds: [],
        turns: [turn],
        tail: {
          ...snapshot.tail,
          fromOrdinal: 1,
          recordTags: { messages: {}, events: {} },
        },
      },
    };
    act(() => {
      session.negotiatedSchemaVersion = {
        major: 1,
        minor: CHAT_SUBSCRIBE_RECORDS_MINOR,
      };
      session.emitStatus("open");
      session.emit(opening, null);
      handle.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
    });
    expect(session.framesOfKind("readTurn")).toMatchObject([
      { request: { turnId: "t/t", want: [{ kind: "message", id: "a" }] } },
    ]);
    act(() => {
      const conflict = {
        ...IDS,
        kind: "turn",
        hasBinaryPayload: false,
        turns: [
          turn,
          {
            ...turn,
            turnId: "t/other",
            order: [{ kind: "message", id: "b", tag: "b1" }],
          },
        ],
        answer: null,
        bodies: {
          messages: [],
          events: [],
          recordTags: { messages: {}, events: {} },
        },
      };
      session.emit(conflict, null);
      session.emit(conflict, null);
    });
    expect(session.framesOfKind("resnapshot")).toHaveLength(1);
    const stale = {
      ...IDS,
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      chunk: {
        epoch: 0,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        entries: [
          {
            rowId: "assistant:t",
            role: "assistant",
            createdAt: 1,
            byteLength: 64,
            bodyDigest: "a",
          },
        ],
        isFinal: true,
      },
    };
    act(() => {
      session.emit(stale, null);
      session.emit(stale, null);
    });
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it.each(FORWARDED_PROBES)(
    "%s reaches the store from the real ChatStreamClient",
    async (probe) => {
      // A fresh, never-negotiated session answers `false`/`null` on its own,
      // so a `true` in the store can only have come through the spy.
      const spy = vi
        .spyOn(ChatStreamClient.prototype, probe)
        .mockReturnValue(true);
      const fake = new FakeStreamClient(true);
      const chatId = `chat-probe-${probe}`;
      // A session that opens in the full index: Focused has yet to be asked for.
      setCourierDetailedView(chatId, true);
      const handle = await openChat(chatId, fake);

      await waitFor(() => {
        expect(handle.store.getState().connectionStatus).toBe("open");
      });
      const snapshot = snapshotEnvelope([], []);
      act(() => {
        const session = fake.sessions[0];
        // Only a windowed line's snapshot reaches the cards' controllers.
        session.negotiatedSchemaVersion = {
          major: 1,
          minor: CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
        };
        session.emit(
          {
            ...snapshot,
            epicId: handle.epicId,
            chatId,
            snapshot: {
              ...openChatWindowedSnapshotSchema.parse(snapshot.snapshot),
              chat: {
                ...openChatWindowedSnapshotSchema.parse(snapshot.snapshot).chat,
                id: chatId,
              },
            },
          },
          null,
        );
      });
      expect(STORE_READS[probe](handle)).toBe(true);
      expect(spy).toHaveBeenCalled();
    },
  );

  it.each([
    [40, true],
    [39, false],
  ] as const)(
    "chat.subscribe 1.%i answers queuedSteerRestartConfirmationSupported with %s through the store",
    async (minor, expected) => {
      const fake = new FakeStreamClient(false);
      const handle = await openChat(`chat-steer-confirm-${minor}`, fake);
      const session = fake.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor };
      session.emitStatus("open");

      await waitFor(() => {
        expect(handle.store.getState().connectionStatus).toBe("open");
      });
      expect(
        handle.store.getState().queuedSteerRestartConfirmationSupported(),
      ).toBe(expected);
    },
  );
});

describe("a tile holding an open expectation follows the line of the peer serving the chat", () => {
  const CHAT_ID = "chat-expecting";
  const OWNER_HOST_ID = teamSandboxEntry.hostId;
  const EXPECTED = { ownerUserId: "owner-key-1", publicId: "agt-public-1" };
  const ADDRESS = { epicId: "epic-1", chatId: CHAT_ID, hostId: OWNER_HOST_ID };
  const AT_THE_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR;
  const BELOW_THE_LINE = CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1;

  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    __resetChatOpenExpectationsForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  /** Opens the chat at `ADDRESS` as a tile of the header tab `tabId`, opening that tab for the task first. */
  function openAddressTile(tabId: string, instanceId: string): string {
    return openFiledChatTile({
      address: ADDRESS,
      expected: EXPECTED,
      tabId,
      instanceId,
      hostId: OWNER_HOST_ID,
    });
  }

  /** The tile instances of the chat at `ADDRESS` on every canvas. */
  function addressTiles(): string[] {
    return Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
      (canvas) =>
        Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
          ref?.id === CHAT_ID ? [ref.instanceId] : [],
        ),
    );
  }

  /** A team sandbox's published chat, opened while that sandbox is in `host`. */
  function openExpectingTile(tile: {
    readonly instanceId: string | undefined;
    readonly host: "running" | "away";
    readonly ownerMinor: number;
    readonly poolMinor: number;
  }) {
    const { instanceId, host } = tile;
    const opened: WireOpen[] = [];
    // The line each peer negotiates at its next open.
    const peerMinors = new Map<string, number>([
      [OWNER_HOST_ID, tile.ownerMinor],
      [POOL_HOST_ID, tile.poolMinor],
    ]);
    signIn();
    openTransportRef.fn = (servingHostId) => {
      const client = new NegotiatingChatClient(
        servingHostId,
        () => peerMinors.get(servingHostId) ?? BELOW_THE_LINE,
        opened,
      );
      return { wsStreamClient: client, close: () => client.close() };
    };
    globalClientRef.value = buildGlobalClient();
    // A host this build may own a session on, with a session of its own.
    hostEntryRef.value = ownableTeamSandbox();
    publishTeamSandboxChat(CHAT_ID, EXPECTED.ownerUserId);
    teamSandboxIs(host);
    installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    const placed =
      instanceId === undefined
        ? undefined
        : openFiledChatTile({
            address: ADDRESS,
            expected: EXPECTED,
            tabId: "wire-tab",
            instanceId,
            hostId: OWNER_HOST_ID,
            ownerTag: EXPECTED.ownerUserId,
          });
    const { result } = renderHook(
      () =>
        useChatSessionHandle(
          CHAT_ID,
          OWNER_HOST_ID,
          placed === undefined
            ? true
            : {
                instanceId: placed,
                enabled: true,
                ownerUserId: EXPECTED.ownerUserId,
                ownerPoolState: host === "running" ? "ready" : "offline",
              },
        ),
      { wrapper },
    );
    return { result, opened, peerMinors };
  }

  /** The sandbox at the expectation line and running, the pool below the line. */
  const RUNNING_AT_THE_LINE = {
    instanceId: undefined,
    host: "running",
    ownerMinor: AT_THE_LINE,
    poolMinor: BELOW_THE_LINE,
  } as const;

  /**
   * Serves the chat from a machine of the user's own, at the expectation
   * line. A session released by its last tile stays warm in the registry
   * (`retainWhenIdle`).
   * Returns the opens the peer sees.
   */
  function serveFromAMachine(): WireOpen[] {
    const opened: WireOpen[] = [];
    signIn();
    openTransportRef.fn = (servingHostId) => {
      const client = new NegotiatingChatClient(
        servingHostId,
        () => AT_THE_LINE,
        opened,
      );
      return { wsStreamClient: client, close: () => client.close() };
    };
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = {
      ...remoteTarget("machine-key"),
      hostId: OWNER_HOST_ID,
      label: OWNER_HOST_ID,
    };
    readySessionHosts.value = new Set([OWNER_HOST_ID]);
    return opened;
  }

  /** A server frame on `open`'s session: the peer accepting what it was opened with. */
  function firstFrame(open: WireOpen): void {
    act(() => {
      open.session.emit(
        { kind: "frame-for-test", hasBinaryPayload: false },
        null,
      );
    });
  }

  function states(open: WireOpen | undefined): "expected" | "no-key" | "none" {
    const params = open?.params;
    if (typeof params !== "object" || params === null) return "none";
    if (!("expected" in params)) return "no-key";
    return JSON.stringify(params.expected) === JSON.stringify(EXPECTED)
      ? "expected"
      : "none";
  }

  /** What an open states as its expectation: `null` for one that states none, whether it sends the key empty or not at all. */
  function statedExpectation(open: WireOpen): unknown {
    const params = open.params;
    return typeof params === "object" && params !== null && "expected" in params
      ? params.expected
      : null;
  }

  const checked = () => readChatOpenExpectation(ADDRESS)?.checked;

  it.each(["forfeit", "refusal"])(
    "never remounts a tile or opens another session when desktop replays it after %s",
    async (retirement) => {
      const tabId = "replayed-tab";
      const requestedId = "replayed-tile";
      const mounted = vi.fn();
      const opened = serveFromAMachine();
      const instanceId = openFiledChatTile({
        address: ADDRESS,
        expected: EXPECTED,
        tabId,
        instanceId: requestedId,
        hostId: OWNER_HOST_ID,
      });

      function Tile() {
        useEffect(() => {
          mounted();
        }, []);
        useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true);
        const expectation = useChatOpenExpectation(ADDRESS);
        const fatalClose = useExistingChatSessionClosure(
          ADDRESS.epicId,
          CHAT_ID,
          OWNER_HOST_ID,
          { expectation },
        ).fatalClose;
        useCloseRefusedAddressOpen({
          poolIdentityMismatch: false,
          tagged: false,
          address: ADDRESS,
          instanceId,
          expectation,
          fatalClose,
          retire: (members) => {
            useEpicCanvasStore
              .getState()
              .retireRefusedChatTiles(ADDRESS.epicId, members, tabId);
          },
        });
        return null;
      }

      function Canvas() {
        const tile = useEpicCanvasStore(
          (state) => state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId],
        );
        return tile === undefined ? null : <Tile />;
      }

      render(<Canvas />, { wrapper });
      await waitFor(() => expect(opened).toHaveLength(1));
      expect(states(opened[0])).toBe("expected");
      expect(checked()).toBe(false);
      const before = useEpicCanvasStore.getState();
      const epicTabs = projectTabsForDesktop(before);
      const canvasByTabId = projectCanvasByTabIdForDesktop(before);
      if (epicTabs === undefined || canvasByTabId === undefined) {
        throw new Error("expected a complete desktop projection");
      }
      const stale = {
        epicTabs,
        canvasByTabId,
        activeTabId: before.activeTabId,
        landingDrafts: [],
        activeLandingDraftId: null,
      };
      act(() => {
        applyEpicCanvasDesktopProjection({ ...stale, revision: 15 });
        if (retirement === "forfeit") {
          const store = useEpicCanvasStore.getState();
          store.openEpicTabWithId("foreign-tab", ADDRESS.epicId, "Task");
          store.openTileInTab("foreign-tab", {
            ...makeOpenableNodeRef({
              id: CHAT_ID,
              instanceId: "foreign-tile",
              type: "chat",
              name: "Foreign chat",
              hostId: OWNER_HOST_ID,
            }),
            ownerUserId: "other-owner",
          });
        } else {
          opened[0]?.session.emitFatalWithCode(
            CHAT_EXPECTATION_MISMATCH_CODE,
            "refused",
          );
        }
      });
      expect(addressTiles()).not.toContain(instanceId);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();

      await act(() => {
        applyEpicCanvasDesktopProjection({ ...stale, revision: 16 });
        return Promise.resolve();
      });
      expect({
        visible: addressTiles().includes(instanceId),
        mounts: mounted.mock.calls.length,
        subscribes: opened.length,
      }).toEqual({ visible: false, mounts: 1, subscribes: 1 });
    },
  );

  it("pins the first open to the expectation's minor, and the first frame of a 1.49 peer marks it checked, without resubscribing", async () => {
    const { opened } = openExpectingTile(RUNNING_AT_THE_LINE);
    await waitFor(() => expect(opened).toHaveLength(1));

    expect(opened[0]).toMatchObject({
      hostId: OWNER_HOST_ID,
      pinned: true,
      refused: false,
    });
    expect(opened[0]?.requested).toEqual({ major: 1, minor: 49 });
    expect(opened[0]?.version?.minor).toBe(AT_THE_LINE);
    expect(states(opened[0])).toBe("expected");
    expect(checked()).toBe(false);

    firstFrame(opened[0]);

    expect(checked()).toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.session.closed).toBe(false);
  });

  /** The chat as its tile holds it: a session that is on screen while mounted. */
  function useShownChat() {
    const handle = useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true);
    useLayoutEffect(() => handle?.retainLiveView?.(), [handle]);
    return handle;
  }

  /** A chat on the person's own sandbox, open and accepted by it. */
  async function openSandboxChat() {
    const opened = serveFromAMachine();
    const sandbox = {
      ...sandboxHostEntry(OWNER_HOST_ID, null),
      websocketUrl: RELAY_URL,
    };
    hostEntryRef.value = sandbox;
    // The directory names it a sandbox, as it does in the app.
    installHostDirectoryRows([sandbox]);
    onTestFinished(resetHostDirectoryRows);
    const { result, unmount } = renderHook(useShownChat, { wrapper });
    await waitFor(() => expect(opened).toHaveLength(1));
    firstFrame(opened[0]);
    return { result, unmount, opened };
  }

  const LISTED: RemoteHostDirectoryEntry = {
    ...remoteTarget("machine-key"),
    hostId: OWNER_HOST_ID,
    registrationRevision: "7",
    owner: { kind: "user", id: CHAT_PROFILE_USER_ID },
  };

  /** A chat showing one message, with another typed and not answered yet. */
  async function openChatWithWaitingSend() {
    const opened = serveFromAMachine();
    hostEntryRef.value =
      accessRef.value === null
        ? LISTED
        : { ...LISTED, access: accessRef.value };
    const { result, rerender } = renderHook(useShownChat, { wrapper });
    await waitFor(() => expect(opened).toHaveLength(1));
    firstFrame(opened[0]);
    loadChatHolding(opened[0], [userMessage("earlier-message", 1000)]);
    const handle = result.current;
    if (handle === null) throw new Error("expected an open chat");
    const token = sendTypedMessage(handle);
    const messageId = handle.store.getState().pendingActions[token]?.messageId;
    if (!messageId) throw new Error("missing pending message");
    onTestFinished(() => withdrawUnsentMessage(messageId));
    expect(opened[0].session.framesOfKind("send")).toHaveLength(1);
    const list = (row: RemoteHostDirectoryEntry, access: number | null) => {
      hostEntryRef.value = access === null ? row : { ...row, access };
      accessRef.value = access;
      rerender();
    };
    return { opened, result, handle, token, messageId, list };
  }

  it("keeps the chat, its history and a typed send awaiting a reply across a new registration", async () => {
    const { opened, result, handle, token, messageId, list } =
      await openChatWithWaitingSend();

    list({ ...LISTED, registrationRevision: "12" }, null);
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[0].session.closed).toBe(true);
    expect(result.current).toBe(handle);
    expect(handle.store.getState().messages).toMatchObject([
      { messageId: "earlier-message" },
    ]);
    expect(handle.store.getState().pendingActions[token]).toBeDefined();

    firstFrame(opened[1]);
    loadChatHolding(opened[1], [userMessage("earlier-message", 1000)]);
    expect(result.current).toBe(handle);
    expect(handle.store.getState().messages).toMatchObject([
      { messageId: "earlier-message" },
    ]);
    // The computer's answer did not name it: offered back, not sent again.
    expect(opened[1].session.framesOfKind("send")).toHaveLength(0);
    expect(readUnsentMessage(messageId)?.restoreContent).toEqual(CONTENT);
  });

  it.each([
    {
      name: "the computer goes to another person",
      access: 1,
      next: {
        ...LISTED,
        owner: { kind: "user" as const, id: "another-person" },
      },
    },
    {
      name: "the computer goes to a team",
      access: 1,
      next: {
        ...LISTED,
        registrationRevision: "12",
        owner: { kind: "team" as const, id: "team-1", name: "Team" },
      },
    },
    {
      name: "the same listing returns after the access ended",
      access: 2,
      next: LISTED,
    },
  ])(
    "never sends a waiting message again when $name, and keeps it in the chat as not sent",
    async ({ next, access }) => {
      accessRef.value = 1;
      const { opened, result, handle, messageId, list } =
        await openChatWithWaitingSend();
      list(LISTED, 1);
      expect(result.current).toBe(handle);

      list(next, access);
      await waitFor(() => expect(opened).toHaveLength(2));
      expect(opened[0].session.closed).toBe(true);
      expect(result.current).not.toBe(handle);
      firstFrame(opened[1]);
      loadChatHolding(opened[1], [userMessage("earlier-message", 1000)]);
      expect(opened[1].session.framesOfKind("send")).toHaveLength(0);
      expect(readUnsentMessage(messageId)).toMatchObject({
        chatId: CHAT_ID,
        restoreContent: CONTENT,
        reason: null,
      });
    },
  );

  it("keeps a left sandbox chat's session open, and a return uses it without a second open", async () => {
    const { result, unmount, opened } = await openSandboxChat();
    const left = result.current;
    expect(left).not.toBeNull();

    unmount();
    await settle();
    expect(opened[0]?.session.closed).toBe(false);

    const returned = renderHook(
      () => useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true),
      { wrapper },
    );
    await settle();
    expect(returned.result.current).toBe(left);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.session.closed).toBe(false);
  });

  it("closes a left sandbox chat's session only after the ordinary idle time", async () => {
    const { unmount, opened } = await openSandboxChat();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEFAULT_CHAT_IDLE_TTL_MS - 1);
    });
    expect(opened[0]?.session.closed).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(opened[0]?.session.closed).toBe(true);
  });

  /** The peer sends the chat's content: the tile now shows a working chat. */
  function loadChat(open: WireOpen | undefined): void {
    loadChatHolding(open, []);
  }

  /** As {@link loadChat}, with `messages` as the whole transcript. */
  function loadChatHolding(
    open: WireOpen | undefined,
    messages: readonly Message[],
  ): void {
    const envelope = snapshotEnvelope([], messages);
    const snapshot = openChatWindowedSnapshotSchema.parse(envelope.snapshot);
    act(() => {
      open?.session.emit(
        {
          ...envelope,
          epicId: ADDRESS.epicId,
          chatId: CHAT_ID,
          snapshot: {
            ...snapshot,
            chat: { ...snapshot.chat, id: CHAT_ID },
            rowCount: messages.length,
          },
        },
        null,
      );
    });
  }

  /** The app's own notifications, empty at the start of the test. */
  function watchNotifications(): () => number {
    useAppLocalNotificationsStore.getState().resetForTests();
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity(CHAT_PROFILE_USER_ID);
    onTestFinished(() => {
      useAppLocalNotificationsStore.getState().resetForTests();
    });
    return () => useAppLocalNotificationsStore.getState().orderedIds.length;
  }

  it.each([
    ["its sandbox is frozen", "SANDBOX_FROZEN", "frozen"],
    ["access to its task is lost", "EPIC_ACCESS_DENIED", "denied"],
    ["the chat is deleted", "CHAT_NOT_VISIBLE", "not visible"],
    ["its sandbox is destroyed", "UNAUTHORIZED", "Host access was revoked"],
  ])(
    "says nothing about a left sandbox chat when %s, and the return opens it afresh",
    async (_why, code, reason) => {
      const notifications = watchNotifications();
      const { result, unmount, opened } = await openSandboxChat();
      loadChat(opened[0]);
      expect(result.current?.store.getState().snapshotLoaded).toBe(true);
      unmount();
      await settle();

      act(() => {
        opened[0]?.session.emitFatalWithCode(code, reason);
      });
      await settle();
      expect.soft(notifications()).toBe(0);

      const returned = renderHook(useShownChat, { wrapper });
      await settle();
      expect(opened).toHaveLength(2);
      loadChat(opened[1]);
      expect(returned.result.current?.store.getState()).toMatchObject({
        snapshotLoaded: true,
        fatalClose: null,
      });
      expect(notifications()).toBe(0);
    },
  );

  it("says nothing about a left chat whose computer is listed as a sandbox only after it was opened, and the return opens it afresh", async () => {
    const notifications = watchNotifications();
    const opened = serveFromAMachine();
    const computer = {
      ...remoteTarget("machine-key"),
      hostId: OWNER_HOST_ID,
      label: OWNER_HOST_ID,
    };
    installHostDirectoryRows([computer]);
    onTestFinished(resetHostDirectoryRows);
    const { unmount } = renderHook(useShownChat, { wrapper });
    await waitFor(() => expect(opened).toHaveLength(1));
    firstFrame(opened[0]);
    loadChat(opened[0]);

    // Same row and key: only the sandbox facts arrive.
    const sandbox = {
      ...computer,
      sandbox: sandboxHostEntry(OWNER_HOST_ID, null).sandbox,
    };
    act(() => {
      hostEntryRef.value = sandbox;
      installHostDirectoryRows([sandbox]);
    });
    unmount();
    await settle();

    act(() => {
      opened[0]?.session.emitFatalWithCode("SANDBOX_FROZEN", "frozen");
    });
    await settle();
    expect.soft(notifications()).toBe(0);

    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(opened).toHaveLength(2);
    loadChat(opened[1]);
    expect(returned.result.current?.store.getState()).toMatchObject({
      snapshotLoaded: true,
      fatalClose: null,
    });
    expect(notifications()).toBe(0);
  });

  it.each([
    ["after it is left", false],
    ["while it is shown, and it is left then", true],
  ] as const)(
    "keeps a sandbox chat whose stream closed but will be retried %s, and a return uses it",
    async (_when, closesWhileShown) => {
      const notifications = watchNotifications();
      const { result, unmount, opened } = await openSandboxChat();
      loadChat(opened[0]);
      const left = result.current;
      const close = async (): Promise<void> => {
        act(() => {
          opened[0]?.session.emitClosed({
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "SANDBOX_FROZEN",
              reason: "not now",
              retryable: true,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
        });
        await settle();
      };
      if (closesWhileShown) await close();
      unmount();
      await settle();
      if (!closesWhileShown) await close();

      const returned = renderHook(useShownChat, { wrapper });
      await settle();
      expect(returned.result.current).toBe(left);
      expect(opened).toHaveLength(1);
      expect(notifications()).toBe(0);
    },
  );

  it("notifies once when a shown sandbox chat's stream ends for good, and opens it afresh after it is left", async () => {
    const notifications = watchNotifications();
    const { unmount, opened } = await openSandboxChat();
    loadChat(opened[0]);

    act(() => {
      opened[0]?.session.emitFatalWithCode("SANDBOX_FROZEN", "frozen");
    });
    await settle();
    expect(notifications()).toBe(1);

    unmount();
    await settle();
    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(opened).toHaveLength(2);
    loadChat(opened[1]);
    expect(returned.result.current?.store.getState()).toMatchObject({
      snapshotLoaded: true,
      fatalClose: null,
    });
    expect(notifications()).toBe(1);
  });

  it.each([
    ["after dispatch in another window", "sibling", "host_claimed", 0],
    ["after commit here", "committed", "host_claimed", 0],
    ["while the chat is open", "open", "host_claimed", 1],
    ["outside a move", "none", "host_claimed", 1],
    ["when the session was revoked", "committed", "session_revoked", 1],
    ["when another computer moves", "other", "host_claimed", 1],
  ] as const)(
    "reports only unexpected closes %s",
    async (_when, stage, reason, count) => {
      const notifications = watchNotifications();
      const opened = serveFromAMachine();
      const { result, unmount } = renderHook(useShownChat, { wrapper });
      await waitFor(() => expect(opened).toHaveLength(1));
      loadChat(opened[0]);
      const handle = result.current;
      expect(handle?.store.getState().snapshotLoaded).toBe(true);
      if (stage !== "open") {
        unmount();
        await settle();
      }
      const move: MoveActivity = {
        userId: CHAT_PROFILE_USER_ID,
        hostId: stage === "other" ? "other" : OWNER_HOST_ID,
        hostName: "Atlas",
        attemptId: crypto.randomUUID(),
        direction: "team_to_personal",
        sourceEnvironmentId: "team",
        targetEnvironmentId: "personal",
        destinationKind: "personal",
        commitGeneration: 2,
        acceptanceId: crypto.randomUUID(),
        committed: stage !== "sibling",
        stopped: false,
        lastAnswer: Date.now(),
      };
      const key = scopedPersistKey(
        "moving",
        move.userId,
        encodeURIComponent(move.hostId),
      );
      try {
        if (stage === "sibling") {
          renderHook(() => useMoveActivityBridge(move.userId));
          const newValue = JSON.stringify(move);
          window.localStorage.setItem(key, newValue);
          act(() => {
            window.dispatchEvent(
              new StorageEvent("storage", { key, newValue }),
            );
          });
        } else if (stage !== "none") act(() => beginMove(move));
        expect(opened[0].session.closed).toBe(false);
        act(() => opened[0].session.emitClosed(unauthorizedClose(reason)));
        await settle();
        expect(handle?.store.getState().fatalClose?.doorReason).toBe(reason);
        expect(notifications()).toBe(count);
      } finally {
        act(() => updateMove(move.attemptId, null));
        window.localStorage.removeItem(key);
      }
    },
  );

  it("notifies for a left chat on the person's other computer, and keeps it for the return", async () => {
    const notifications = watchNotifications();
    const opened = serveFromAMachine();
    const { result, unmount } = renderHook(useShownChat, { wrapper });
    await waitFor(() => expect(opened).toHaveLength(1));
    loadChat(opened[0]);
    const left = result.current;
    expect(left?.store.getState().snapshotLoaded).toBe(true);
    unmount();
    await settle();

    act(() => {
      opened[0]?.session.emitFatalWithCode("CHAT_NOT_VISIBLE", "not visible");
    });
    await settle();
    expect(notifications()).toBe(1);

    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(returned.result.current).toBe(left);
    expect(opened).toHaveLength(1);
    expect(notifications()).toBe(1);
  });

  it("keeps a left sandbox chat that holds an unrecorded prompt when its stream ends for good, and notifies", async () => {
    const notifications = watchNotifications();
    const { result, unmount, opened } = await openSandboxChat();
    loadChat(opened[0]);
    const left = result.current;
    act(() => {
      left?.store.setState({
        failedSendRestoration: {
          clientActionId: "action-1",
          messageId: null,
          content: { type: "doc", content: [] },
          browserAnnotations: [],
          reason: "The host did not take the message.",
          stated: true,
          displacedReason: "The host did not take the message.",
          worktreeIntent: null,
          reasonIsRemovedProfile: false,
        },
      });
    });
    unmount();
    await settle();

    act(() => {
      opened[0]?.session.emitFatalWithCode("SANDBOX_FROZEN", "frozen");
    });
    await settle();
    expect(notifications()).toBe(1);

    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(returned.result.current).toBe(left);
    expect(opened).toHaveLength(1);
    expect(
      returned.result.current?.store.getState().failedSendRestoration,
    ).not.toBeNull();
  });

  /**
   * Leaves the chat, ends its stream for good and comes back: the person is
   * told once, and the return is the same session. Answers its state.
   */
  async function endForGoodAndReturn(
    chat: {
      readonly result: { readonly current: ChatSessionStoreHandle | null };
      readonly unmount: () => void;
      readonly opened: readonly WireOpen[];
    },
    notifications: () => number,
  ): Promise<ChatSessionState | undefined> {
    const left = chat.result.current;
    chat.unmount();
    await settle();

    act(() => {
      chat.opened[0]?.session.emitFatalWithCode("SANDBOX_FROZEN", "frozen");
    });
    await settle();
    expect.soft(notifications()).toBe(1);

    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(returned.result.current).toBe(left);
    expect(chat.opened).toHaveLength(1);
    const state = returned.result.current?.store.getState();
    expect(state?.fatalClose).toMatchObject({ code: "SANDBOX_FROZEN" });
    return state;
  }

  it.each([
    ["has not answered", "pendingActions"],
    ["has acknowledged but not confirmed", "acceptedActions"],
  ] as const)(
    "keeps a left sandbox chat holding a message the host %s when its stream ends for good, and notifies",
    async (_answer, heldIn) => {
      const notifications = watchNotifications();
      const { result, unmount, opened } = await openSandboxChat();
      loadChat(opened[0]);
      const left = result.current;
      const clientActionId = sendTypedMessage(left);
      expect(opened[0]?.session.framesOfKind("send")).toHaveLength(1);
      if (heldIn === "acceptedActions") {
        act(() => {
          opened[0]?.session.emit(
            {
              kind: "actionAck",
              hasBinaryPayload: false,
              epicId: ADDRESS.epicId,
              chatId: CHAT_ID,
              clientActionId,
              action: "send",
              status: "accepted",
              reason: null,
              code: null,
              backgroundStopTaskIds: [],
            },
            null,
          );
        });
        expect(
          left?.store.getState().acceptedActions[clientActionId],
        ).toMatchObject({ confirmedByHost: false });
      }
      expect(
        left?.store.getState()[heldIn][clientActionId]?.restore,
      ).toMatchObject({ content: CONTENT });
      const state = await endForGoodAndReturn(
        { result, unmount, opened },
        notifications,
      );
      expect(state?.[heldIn][clientActionId]?.restore).toMatchObject({
        content: CONTENT,
      });
      expect(notifications()).toBe(1);
    },
  );

  it("keeps a left sandbox chat holding an unanswered edit of a sent message when its stream ends for good, and notifies", async () => {
    const notifications = watchNotifications();
    const { result, unmount, opened } = await openSandboxChat();
    loadChatHolding(opened[0], [userMessage("sent-message", 1000)]);
    const left = result.current;
    expect(left?.store.getState().messages).toMatchObject([
      { messageId: "sent-message" },
    ]);
    act(() => {
      left?.store.getState().editUserMessage({
        targetMessageId: "sent-message",
        content: sendable(CONTENT),
        sender: { type: "user", userId: CHAT_PROFILE_USER_ID },
        settings: SETTINGS,
        revertFileChanges: false,
        revertArtifacts: false,
      });
    });
    expect(opened[0]?.session.framesOfKind("editUserMessage")).toHaveLength(1);
    const pendingEdit = [{ action: "editUserMessage", restore: null }];
    expect(
      Object.values(left?.store.getState().pendingActions ?? {}),
    ).toMatchObject(pendingEdit);

    const state = await endForGoodAndReturn(
      { result, unmount, opened },
      notifications,
    );
    expect(Object.values(state?.pendingActions ?? {})).toMatchObject(
      pendingEdit,
    );
    expect(notifications()).toBe(1);
  });

  /** The chat's queue holds one prompt, paused behind a folder setup that failed. */
  function holdQueuedPromptWithFailedSetup(open: WireOpen | undefined): string {
    const row = queuedPrompt({
      messageId: "queued-message",
      content: CONTENT,
      userId: CHAT_PROFILE_USER_ID,
      status: "pending",
    });
    const scope = { epicId: ADDRESS.epicId, chatId: CHAT_ID };
    act(() => {
      for (const [timestamp, type, metadata] of [
        [1, "setup.creating", { triggeringMessageId: row.messageId }],
        [2, "setup.failed", {}],
      ] as const) {
        open?.session.emit(
          {
            ...eventAppendedEnvelope({
              eventId: type,
              type,
              timestamp,
              clientActionId: null,
              actor: null,
              message: null,
              turnId: null,
              messageId: null,
              queueItemId: null,
              approvalId: null,
              blockId: null,
              severity: "info",
              metadata: { workspacePath: "/repo", ...metadata },
            }),
            ...scope,
          },
          null,
        );
      }
      open?.session.emit(
        {
          kind: "queueChanged",
          hasBinaryPayload: false,
          ...scope,
          queue: { status: "paused", items: [row] },
        },
        null,
      );
    });
    return row.queueItemId;
  }

  it("keeps a left sandbox chat holding the prompt of an unanswered cancel of a queued message whose setup failed when its stream ends for good, and notifies", async () => {
    const notifications = watchNotifications();
    const { result, unmount, opened } = await openSandboxChat();
    loadChat(opened[0]);
    const left = result.current;
    const queueItemId = holdQueuedPromptWithFailedSetup(opened[0]);
    act(() => {
      left?.store.getState().queueCancel(queueItemId);
    });
    expect(opened[0]?.session.framesOfKind("queueCancel")).toHaveLength(1);
    const heldPrompt = [{ queueItemId, restore: { content: CONTENT } }];
    expect(
      Object.values(left?.store.getState().pendingCancelRestorations ?? {}),
    ).toMatchObject(heldPrompt);

    const state = await endForGoodAndReturn(
      { result, unmount, opened },
      notifications,
    );
    expect(Object.values(state?.pendingCancelRestorations ?? {})).toMatchObject(
      heldPrompt,
    );
    expect(notifications()).toBe(1);
  });

  it("says nothing about a left sandbox chat whose unanswered action carries no text when its stream ends for good, and the return opens it afresh", async () => {
    const notifications = watchNotifications();
    const { result, unmount, opened } = await openSandboxChat();
    loadChat(opened[0]);
    const left = result.current;
    act(() => {
      left?.store.getState().pauseQueue();
    });
    expect(
      Object.values(left?.store.getState().pendingActions ?? {}),
    ).toMatchObject([{ action: "pauseQueue", restore: null }]);
    unmount();
    await settle();

    act(() => {
      opened[0]?.session.emitFatalWithCode("SANDBOX_FROZEN", "frozen");
    });
    await settle();
    expect.soft(notifications()).toBe(0);

    const returned = renderHook(useShownChat, { wrapper });
    await settle();
    expect(returned.result.current).not.toBe(left);
    expect(opened).toHaveLength(2);
    expect(notifications()).toBe(0);
  });

  it("sends no request to a computer below the line for an unchecked expectation: the pinned open is refused first", async () => {
    const { opened } = openExpectingTile({
      ...RUNNING_AT_THE_LINE,
      ownerMinor: BELOW_THE_LINE,
    });
    await waitFor(() => expect(opened).toHaveLength(1));

    expect(opened[0]).toMatchObject({
      hostId: OWNER_HOST_ID,
      pinned: true,
      refused: true,
      params: null,
    });
    expect(opened[0]?.session.hasSentOpenRequest()).toBe(false);
  });

  it("goes unpinned, and without `expected`, to the pool once checked, and states it again when the chat is live again, keeping the expectation filed", async () => {
    const { opened } = openExpectingTile(RUNNING_AT_THE_LINE);
    await waitFor(() => expect(opened).toHaveLength(1));
    firstFrame(opened[0]);

    act(() => teamSandboxIs("away"));
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[1]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      refused: false,
    });
    expect(opened[1]?.version?.minor).toBe(BELOW_THE_LINE);
    expect(states(opened[1])).toBe("no-key");
    expect(opened[1]?.session.closed).toBe(false);
    expect(readChatOpenExpectation(ADDRESS)?.expected).toEqual(EXPECTED);
    expect(checked()).toBe(true);

    act(() => teamSandboxIs("running"));
    await waitFor(() => expect(opened).toHaveLength(3));
    expect(opened[2]).toMatchObject({
      hostId: OWNER_HOST_ID,
      pinned: false,
      refused: false,
    });
    expect(states(opened[2])).toBe("expected");
    expect(readChatOpenExpectation(ADDRESS)?.expected).toEqual(EXPECTED);
  });

  it("keeps a checked entry's token and its sibling when a closed header holding an admitted instance is revealed with no mounted proof, and the revealed instance's own session binding on a 1.49 peer then states the expectation", async () => {
    const opened = serveFromAMachine();
    const first = openAddressTile("tab-a", "inst-1");
    const held = readChatOpenExpectation(ADDRESS);
    if (held === null) throw new Error("no expectation is held");
    // A second admitted instance of the same address, in its own header: its
    // sibling's body is not mounted to be proof, so the placement holds the token only.
    const authority = chatPlacementAuthority({
      address: ADDRESS,
      token: held.token,
      ownerUserId: EXPECTED.ownerUserId,
      focusOnly: false,
      checkDestination: () => true,
    });
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId("tab-b", ADDRESS.epicId, "Task");
    const { placement } = useEpicCanvasStore
      .getState()
      .placeTileInTabFromSource(
        "tab-b",
        makeOpenableNodeRef({
          id: CHAT_ID,
          instanceId: "inst-2",
          type: "chat",
          name: "Fix the build",
          hostId: OWNER_HOST_ID,
        }),
        "direct_ui",
        {
          preview: false,
          authority: { ...authority, allows: authority.isCurrent },
        },
      );
    if (placement.kind !== "created") throw new Error("no tile was created");
    markChatOpenExpectationChecked(ADDRESS, held.token);
    expect(checked()).toBe(true);
    expect([first, placement.instanceId].sort()).toEqual(addressTiles().sort());

    // The second header closes with its canvas preserved, then is revealed.
    act(() => {
      useEpicCanvasStore.getState().closeTab("tab-b");
    });
    expect(addressTiles()).toContain(placement.instanceId);
    act(() => {
      useEpicCanvasStore.getState().setActiveTab("tab-b");
    });

    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(held.token);
    expect(checked()).toBe(true);
    expect(addressTiles().sort()).toEqual([first, placement.instanceId].sort());

    // The binding of the revealed instance itself opens its session on the
    // 1.49 peer, and that open states the expectation.
    renderHook(
      () =>
        useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, {
          enabled: true,
          instanceId: placement.instanceId,
          ownerUserId: undefined,
        }),
      { wrapper },
    );
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(states(opened[0])).toBe("expected");
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(held.token);
  });

  it("is ordinary for the session of a tile tagged with another owner that forfeited the entry: no expectation, no pin, none stated, and the session scope names none", async () => {
    const { opened } = openExpectingTile(RUNNING_AT_THE_LINE);
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toMatchObject({ pinned: true });
    const token = readChatOpenExpectation(ADDRESS)?.token;
    const scopeSegment = (): string | undefined =>
      getChatSessionRegistry()
        .peekScopeKey(ADDRESS.epicId, CHAT_ID, OWNER_HOST_ID)
        ?.split("\u0000")
        .at(-1);
    expect(scopeSegment()).toBe(token);

    // A tile of the chat tagged with another owner arrives in the task.
    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-foreign", ADDRESS.epicId, "Task");
      store.openTileInTab("tab-foreign", {
        ...makeOpenableNodeRef({
          id: CHAT_ID,
          instanceId: "inst-foreign",
          type: "chat",
          name: "Fix the build",
          hostId: OWNER_HOST_ID,
        }),
        ownerUserId: "owner-other",
      });
    });
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const foreign = renderHook(
      () => useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true),
      { wrapper },
    );

    await waitFor(() => expect(opened.length).toBeGreaterThan(1));
    expect(scopeSegment()).toBe("no-expectation");
    for (const open of opened.slice(1)) {
      expect(open).toMatchObject({ pinned: false, requested: null });
      expect(statedExpectation(open)).toBeNull();
    }
    expect(foreign.result.current?.store).toBeDefined();
  });

  it("opens an unchecked tagged tile unpinned on a 1.48 pool and omits the expectation from its first OPEN", async () => {
    const { opened } = openExpectingTile({
      ...RUNNING_AT_THE_LINE,
      instanceId: "tagged-pool-tile",
      host: "away",
    });
    await waitFor(() => expect(opened).toHaveLength(1));

    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      refused: false,
      version: { major: 1, minor: BELOW_THE_LINE },
    });
    expect(states(opened[0])).toBe("no-key");
    expect(checked()).toBe(false);
  });

  it("sends only the saved owner from a tagged member of an unchecked filing on 1.49", async () => {
    const { opened } = openExpectingTile({
      ...RUNNING_AT_THE_LINE,
      instanceId: "tagged-pool-49",
      host: "away",
      poolMinor: AT_THE_LINE,
    });
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toMatchObject({
      hostId: POOL_HOST_ID,
      pinned: false,
      version: { major: 1, minor: AT_THE_LINE },
      params: {
        expected: { ownerUserId: EXPECTED.ownerUserId, publicId: null },
      },
    });
  });

  it("keeps pinning, and checks nothing, when the first peer was below the line and the chat then goes live", async () => {
    const { opened } = openExpectingTile({
      ...RUNNING_AT_THE_LINE,
      host: "away",
    });
    await waitFor(() => expect(opened).toHaveLength(1));

    act(() => teamSandboxIs("running"));
    await waitFor(() => expect(opened).toHaveLength(2));

    expect(opened[1]).toMatchObject({
      hostId: OWNER_HOST_ID,
      pinned: true,
      refused: false,
    });
    expect(states(opened[1])).toBe("expected");
    expect(checked()).toBe(false);
  });

  describe("a checked expectation reissued because the peer's line is verified below 1.49", () => {
    /** The owner host accepted the pinned first open: the expectation is checked. */
    async function checkedTile() {
      const tile = openExpectingTile(RUNNING_AT_THE_LINE);
      await waitFor(() => expect(tile.opened).toHaveLength(1));
      firstFrame(tile.opened[0]);
      expect(checked()).toBe(true);
      return tile;
    }

    function reissue(): string {
      const entry = readChatOpenExpectation(ADDRESS);
      if (entry === null) throw new Error("no expectation is held");
      act(() => {
        reissueCheckedChatOpenExpectation(ADDRESS, entry.token);
      });
      return entry.token;
    }

    it("rebuilds the session unpinned, without `expected`, when the same peer comes back at 1.48", async () => {
      const { opened, peerMinors } = await checkedTile();
      peerMinors.set(OWNER_HOST_ID, BELOW_THE_LINE);

      const before = reissue();

      await waitFor(() => expect(opened).toHaveLength(2));
      expect(readChatOpenExpectation(ADDRESS)?.token).not.toBe(before);
      expect(opened[1]).toMatchObject({
        hostId: OWNER_HOST_ID,
        pinned: false,
        refused: false,
      });
      expect(opened[1]?.version?.minor).toBe(BELOW_THE_LINE);
      expect(states(opened[1])).toBe("no-key");
      expect(checked()).toBe(true);
      expect(readChatOpenExpectation(ADDRESS)?.expected).toEqual(EXPECTED);
    });

    it("rebuilds the session unpinned, stating `expected`, when the peer comes back at 1.49", async () => {
      const { opened } = await checkedTile();

      reissue();

      await waitFor(() => expect(opened).toHaveLength(2));
      expect(opened[1]).toMatchObject({
        hostId: OWNER_HOST_ID,
        pinned: false,
        refused: false,
      });
      expect(states(opened[1])).toBe("expected");
    });

    it("keeps the pinned session when no reissue is asked: the same token rebuilds nothing", async () => {
      const { opened } = await checkedTile();

      await act(async () => {
        await Promise.resolve();
      });

      expect(opened).toHaveLength(1);
      expect(opened[0]?.session.closed).toBe(false);
    });
  });

  describe("two tiles of one address, the second opened under the expectation the first filed", () => {
    /** What one tile of the chat wires: the peeked close, read against the expectation held. */
    function useTileOfTheAddress(
      instanceId: string,
      retire: (members: ReadonlySet<string>) => void,
    ): void {
      const addressEntry = useChatOpenExpectation(ADDRESS);
      const fatalClose = useExistingChatSessionClosure(
        ADDRESS.epicId,
        CHAT_ID,
        OWNER_HOST_ID,
        { expectation: addressEntry },
      ).fatalClose;
      useCloseRefusedAddressOpen({
        poolIdentityMismatch: false,
        tagged: false,
        address: ADDRESS,
        instanceId,
        expectation: addressEntry,
        fatalClose,
        retire,
      });
    }

    /** What the view of the header tab `tabId` passes: the members retired through the store, focus kept on that tab. */
    function retiresThroughTheStore(
      tabId: string,
    ): (members: ReadonlySet<string>) => void {
      return (members) => {
        useEpicCanvasStore
          .getState()
          .retireRefusedChatTiles(ADDRESS.epicId, members, tabId);
      };
    }

    it("share the one session, which states the expectation once, and its refusal closes both and says so once", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const { result, opened } = openExpectingTile(RUNNING_AT_THE_LINE);
      // The second tile joins: it files nothing of its own.
      const second = renderHook(
        () => useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true),
        { wrapper },
      );
      await waitFor(() => expect(opened).toHaveLength(1));
      expect(second.result.current?.store).toBe(result.current?.store);
      expect(states(opened[0])).toBe("expected");
      openAddressTile("tab-1", "inst-1");
      // The first tile's body shows the owner on the shared session's committed
      // baseline, which is what lets the second open stand beside it.
      const sharedHandle = result.current;
      if (sharedHandle === null) throw new Error("no shared session");
      act(() => {
        const { connectionEpoch } = sharedHandle.store.getState();
        sharedHandle.store.setState({
          connectionStatus: "open",
          snapshotLoaded: true,
          transcriptBaselineEpoch: connectionEpoch,
          access: {
            role: "owner",
            ownerUserId: EXPECTED.ownerUserId,
            canAct: false,
          },
        });
        useSelectionAuthorityStore.setState({
          leases: [{ hostId: OWNER_HOST_ID, status: "ready", dead: null }],
        });
      });
      renderHook(() => {
        useChatTileLiveSurface({
          epicId: ADDRESS.epicId,
          chatId: CHAT_ID,
          hostId: OWNER_HOST_ID,
          instanceId: "inst-1",
          ownerTag: undefined,
          handle: sharedHandle,
          address: CHAT_ID,
        });
      });
      openAddressTile("tab-2", "inst-2");
      const closeFirst = vi.fn(retiresThroughTheStore("tab-1"));
      const closeSecond = vi.fn(retiresThroughTheStore("tab-2"));
      // Both tiles are in one commit, as they are in the app.
      renderHook(
        () => {
          useTileOfTheAddress("inst-1", closeFirst);
          useTileOfTheAddress("inst-2", closeSecond);
        },
        { wrapper },
      );

      act(() => {
        opened[0]?.session.emitFatalWithCode(
          CHAT_EXPECTATION_MISMATCH_CODE,
          "the host refused the open",
        );
      });

      // The first observer closes every tile at the address; the entry goes
      // with the last of them, so the second observer finds nothing of its own
      // to refuse.
      expect(closeFirst).toHaveBeenCalledTimes(1);
      expect(closeSecond).not.toHaveBeenCalled();
      expect(addressTiles()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(toastError.mock.calls.map(([notice]) => notice)).toEqual([
        AGENT_NOT_IDENTIFIED_NOTICE,
      ]);
    });
  });

  describe("a chat whose open the host refused, opened again by address", () => {
    /** What a tab of the chat wires: the peeked close, read against the expectation held. */
    function tab(retire: (members: ReadonlySet<string>) => void): {
      readonly rerender: () => void;
    } {
      const view = renderHook(
        () => {
          const addressEntry = useChatOpenExpectation(ADDRESS);
          const fatalClose = useExistingChatSessionClosure(
            ADDRESS.epicId,
            CHAT_ID,
            OWNER_HOST_ID,
            { expectation: addressEntry },
          ).fatalClose;
          useCloseRefusedAddressOpen({
            poolIdentityMismatch: false,
            tagged: false,
            address: ADDRESS,
            instanceId: "inst-1",
            expectation: addressEntry,
            fatalClose,
            retire,
          });
        },
        { wrapper },
      );
      return { rerender: () => view.rerender() };
    }

    it("does not close the new open, say anything or forget its expectation on the previous open's refusal", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const { opened } = openExpectingTile(RUNNING_AT_THE_LINE);
      await waitFor(() => expect(opened).toHaveLength(1));
      openAddressTile("tab-1", "inst-1");
      act(() => {
        opened[0]?.session.emitFatalWithCode(
          CHAT_EXPECTATION_MISMATCH_CODE,
          "the host refused the open",
        );
      });
      const close = vi.fn((members: ReadonlySet<string>) => {
        useEpicCanvasStore
          .getState()
          .retireRefusedChatTiles(ADDRESS.epicId, members, "tab-1");
      });
      const view = tab(close);
      expect(close).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(addressTiles()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();

      // A new click on the same chat files a new expectation, the tab of the
      // refused open still being there.
      act(() => {
        installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
      });
      const second = readChatOpenExpectation(ADDRESS)?.token;
      view.rerender();

      expect(close).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(second).toBeDefined();
      expect(readChatOpenExpectation(ADDRESS)?.token).toBe(second);
    });

    it("keeps a new open's expectation, tile and silence when it mounts in the commit that files it, over the session the previous open's refusal left warm", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const opened = serveFromAMachine();
      const close = vi.fn((members: ReadonlySet<string>) => {
        useEpicCanvasStore
          .getState()
          .retireRefusedChatTiles(ADDRESS.epicId, members, "tab-1");
      });
      /** The chat tile's own session, held while its canvas tile is placed. */
      function TileSession(): null {
        useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, true);
        return null;
      }
      /** What the view of a tile of the chat wires, as tab-group-view does: the peeked close, then the tile. */
      function Tile(props: { readonly instanceId: string }): ReactNode {
        const addressEntry = useChatOpenExpectation(ADDRESS);
        const fatalClose = useExistingChatSessionClosure(
          ADDRESS.epicId,
          CHAT_ID,
          OWNER_HOST_ID,
          { expectation: addressEntry },
        ).fatalClose;
        useCloseRefusedAddressOpen({
          poolIdentityMismatch: false,
          tagged: false,
          address: ADDRESS,
          instanceId: props.instanceId,
          expectation: addressEntry,
          fatalClose,
          retire: close,
        });
        const placed = useEpicCanvasStore((state) =>
          Object.values(state.canvasByTabId).some(
            (canvas) =>
              canvas?.tilesByInstanceId[props.instanceId] !== undefined,
          ),
        );
        return placed ? <TileSession /> : null;
      }

      installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
      openAddressTile("tab-1", "inst-1");
      const first = render(<Tile instanceId="inst-1" />, { wrapper });
      await waitFor(() => expect(opened).toHaveLength(1));
      act(() => {
        opened[0]?.session.emitFatalWithCode(
          CHAT_EXPECTATION_MISMATCH_CODE,
          "the host refused the open",
        );
      });
      expect(close).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(addressTiles()).toEqual([]);
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();

      // One commit: the refused tile's view goes, the new open files its
      // expectation, places its tile and mounts it.
      let second: string | undefined;
      let placedSecond = "";
      act(() => {
        first.unmount();
        installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
        second = readChatOpenExpectation(ADDRESS)?.token;
        placedSecond = openAddressTile("tab-1", "inst-2");
        render(<Tile instanceId={placedSecond} />, { wrapper });
      });

      expect(second).toBeDefined();
      expect(close).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(ADDRESS)?.token).toBe(second);
      expect(addressTiles()).toEqual([placedSecond]);
    });
  });
});

/** The pool and a team sandbox `ownerHostId`, both serving at the expectation line. */
function servePool(ownerHostId: string): WireOpen[] {
  const opened: WireOpen[] = [];
  openTransportRef.fn = (servingHostId) => {
    const client = new NegotiatingChatClient(
      servingHostId,
      () => CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
      opened,
    );
    return { wsStreamClient: client, close: () => client.close() };
  };
  globalClientRef.value = buildGlobalClient();
  hostEntryRef.value = ownableTeamSandbox();
  readySessionHosts.value = new Set([ownerHostId]);
  return opened;
}

describe("the session a chat tile's binding selected, as the tab reads it", () => {
  const EPIC_ID = "epic-1";
  const CHAT_ID = "chat-own-address";
  const OWNER_HOST_ID = teamSandboxEntry.hostId;
  const TAB_ID = "tab-own-address";
  const OWNER_USER_ID = "owner-key-1";
  const INSTANCE = "inst-own-address";
  const OWN = { chatId: CHAT_ID, tileInstanceId: INSTANCE };
  const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID, hostId: OWNER_HOST_ID };
  const EXPECTED = { ownerUserId: OWNER_USER_ID, publicId: "agt-public-1" };

  afterEach(() => {
    cleanup();
    disposeAllChatSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    __resetChatOpenExpectationsForTests();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    vi.useRealTimers();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  /** The chat's tile `instanceId` open in the header tab of the task. */
  function openTile(instanceId: string): void {
    const store = useEpicCanvasStore.getState();
    if (store.tabsById[TAB_ID] === undefined) {
      store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    }
    store.openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: CHAT_ID,
        instanceId,
        type: "chat",
        name: "Fix the build",
        hostId: OWNER_HOST_ID,
      }),
    );
  }

  /** Closes the chat's tile `instanceId` as a person closing its tab does. */
  function closeTile(instanceId: string): void {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    const pane =
      canvas === undefined
        ? undefined
        : collectPanes(canvas.root).find((candidate) =>
            candidate.tabInstanceIds.includes(instanceId),
          );
    if (pane === undefined) throw new Error("the tile is on no pane");
    act(() => {
      useEpicCanvasStore.getState().closeCanvasTab(TAB_ID, pane.id, instanceId);
    });
  }

  function holdWarmSharedSession(): void {
    getChatSessionRegistry().acquire(
      {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        hostId: OWNER_HOST_ID,
        scopeKey: "warm-shared-chat",
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: OWNER_HOST_ID,
          epicId,
          chatId,
          userId: null,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            close: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
          }),
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
        }),
    );
  }

  /** The key a tab opened now would read for `instanceId`, with no binding mounted. */
  function addressRead(instanceId: string) {
    return renderHook(() => useTileSessionAddress(instanceId), {
      wrapper,
    }).result.current;
  }

  /** A team sandbox and the pool, both serving at the expectation line. */
  function servePoolAndOwner(): WireOpen[] {
    signIn();
    return servePool(OWNER_HOST_ID);
  }

  interface TileRead {
    readonly address: ChatSessionAddress | null;
    readonly fatalClose: FatalErrorDetails | null;
    readonly addressEntry: ChatOpenExpectationEntry | null;
    readonly otherInstance: ChatSessionAddress | null;
  }

  /** Whether the person is composing in the tile, which holds its host's return. */
  const composing = { value: false };

  /**
   * What a tab of the chat wires: the tile's own binding, mounted only while
   * its tile is on a canvas, and the address and close the tab reads.
   */
  function mountTile(
    instanceId: string,
    ownerUserId: string | undefined,
    ownerPoolState: ChatPeerState,
  ) {
    const result: { current: TileRead } = {
      current: {
        address: null,
        fatalClose: null,
        addressEntry: null,
        otherInstance: null,
      },
    };
    function Binding(props: { readonly state: ChatPeerState }): null {
      useChatSessionHandle(CHAT_ID, OWNER_HOST_ID, {
        enabled: true,
        instanceId,
        ownerUserId,
        ownerPoolState: props.state,
        holdOwnerReturn: composing.value,
      });
      const address = useTileSessionAddress(instanceId);
      const addressEntry = useChatOpenExpectation(ADDRESS);
      result.current = {
        address,
        // As the tab reads it: nothing while the binding has selected none.
        fatalClose: useExistingChatSessionClosure(
          EPIC_ID,
          address ?? CHAT_ID,
          address === null ? null : OWNER_HOST_ID,
          {
            expectation: addressEntry,
            ...(ownerUserId === undefined
              ? {}
              : {
                  qualification: { ownerUserId, instanceId },
                }),
          },
        ).fatalClose,
        addressEntry,
        otherInstance: useTileSessionAddress("inst-another-tile"),
      };
      return null;
    }
    function Tile(props: { readonly state: ChatPeerState }): ReactNode {
      const onCanvas = useEpicCanvasStore((state) =>
        Object.values(state.canvasByTabId).some(
          (canvas) => canvas?.tilesByInstanceId[instanceId] !== undefined,
        ),
      );
      return onCanvas ? <Binding state={props.state} /> : null;
    }
    const view = render(<Tile state={ownerPoolState} />, { wrapper });
    return {
      result,
      rerender: (props: { readonly state: ChatPeerState }): void => {
        view.rerender(<Tile state={props.state} />);
      },
      unmount: view.unmount,
    };
  }

  function fatal(open: WireOpen | undefined, code: string): void {
    if (open === undefined) throw new Error("the peer was never opened");
    act(() => {
      open.session.emitFatalWithCode(code, code);
    });
  }

  const on = (opened: WireOpen[], hostId: string): WireOpen | undefined =>
    opened.find((open) => open.hostId === hostId);

  it.each([
    { peer: "ready", code: "CHAT_NOT_VISIBLE", answer: "missing" },
    { peer: "ready", code: "INCOMPATIBLE", answer: "unknown" },
    { peer: "ready", code: "EPIC_ACCESS_DENIED", answer: "unknown" },
    { peer: "offline", code: "CHAT_NOT_VISIBLE", answer: "unknown" },
  ] as const)(
    "reports the owner read for a substituted copy ($peer, $code)",
    async ({ peer, code, answer }) => {
      const opened = servePoolAndOwner();
      openTile(INSTANCE);
      mountTile(INSTANCE, OWNER_USER_ID, peer);
      const hostId = peer === "ready" ? OWNER_HOST_ID : POOL_HOST_ID;
      await waitFor(() => expect(on(opened, hostId)).toBeDefined());
      const { result } = renderHook(
        () => {
          const address = useTileSessionAddress(INSTANCE);
          return useExistingChatSessionClosure(
            EPIC_ID,
            address ?? CHAT_ID,
            address === null ? null : OWNER_HOST_ID,
            {
              expectation: useChatOpenExpectation(ADDRESS),
              qualification: {
                ownerUserId: OWNER_USER_ID,
                instanceId: INSTANCE,
              },
            },
          );
        },
        { wrapper },
      );
      expect(result.current.ownerRead).toBe(
        peer === "ready" ? "pending" : "unknown",
      );
      fatal(on(opened, hostId), code);
      expect(result.current.fatalClose?.code).toBe(code);
      expect(result.current.ownerRead).toBe(answer);
    },
  );

  it("is the tile's own key while the pool serves it", async () => {
    const opened = servePoolAndOwner();
    openTile(INSTANCE);
    const tagged = mountTile(INSTANCE, OWNER_USER_ID, "offline");
    await waitFor(() => expect(on(opened, POOL_HOST_ID)).toBeDefined());

    await waitFor(() => expect(tagged.result.current.address).toEqual(OWN));
  });

  it("is never another tile's key: a different instance of the chat reads the shared key", async () => {
    const opened = servePoolAndOwner();
    openTile(INSTANCE);
    const { result } = mountTile(INSTANCE, OWNER_USER_ID, "offline");
    await waitFor(() => expect(on(opened, POOL_HOST_ID)).toBeDefined());

    expect(result.current.address).toEqual(OWN);
    expect(result.current.otherInstance).toBeNull();
  });

  it("tracks only a chat tile that remains on a canvas", async () => {
    const opened = servePoolAndOwner();
    const ownTile = renderHook(() => useChatHasOpenTile(EPIC_ID, CHAT_ID), {
      wrapper,
    });
    const otherChat = renderHook(
      () => useChatHasOpenTile(EPIC_ID, "another-chat"),
      { wrapper },
    );
    const otherEpic = renderHook(
      () => useChatHasOpenTile("another-epic", CHAT_ID),
      { wrapper },
    );
    expect(ownTile.result.current).toBe(false);
    expect(otherChat.result.current).toBe(false);
    expect(otherEpic.result.current).toBe(false);

    holdWarmSharedSession();
    openTile(INSTANCE);
    const tile = mountTile(INSTANCE, OWNER_USER_ID, "offline");
    await waitFor(() => {
      expect(on(opened, POOL_HOST_ID)).toBeDefined();
      expect(tile.result.current.address).toEqual(OWN);
      expect(ownTile.result.current).toBe(true);
      expect(otherChat.result.current).toBe(false);
      expect(otherEpic.result.current).toBe(false);
    });

    tile.unmount();
    expect(ownTile.result.current).toBe(true);
    closeTile(INSTANCE);
    await waitFor(() => expect(ownTile.result.current).toBe(false));
    expect(
      getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, OWNER_HOST_ID),
    ).not.toBeNull();
    expect(otherChat.result.current).toBe(false);
    expect(otherEpic.result.current).toBe(false);

    ownTile.unmount();
    otherChat.unmount();
    otherEpic.unmount();
  });

  it("keeps the pool address when the returning owner refuses the store before proving its transcript", async () => {
    const opened = servePoolAndOwner();
    openTile(INSTANCE);
    const { result, rerender } = mountTile(INSTANCE, OWNER_USER_ID, "offline");
    await waitFor(() => expect(on(opened, POOL_HOST_ID)).toBeDefined());
    fatal(on(opened, POOL_HOST_ID), "CHAT_INDEX_UNAVAILABLE");
    expect(result.current.address).toEqual(OWN);
    expect(result.current.fatalClose?.code).toBe("CHAT_INDEX_UNAVAILABLE");

    // The owner comes up and refuses the store. Its close cannot prove a
    // transcript, so the tab still reads its pool binding and copy evidence.
    rerender({ state: "ready" });
    await waitFor(() => expect(on(opened, OWNER_HOST_ID)).toBeDefined());
    fatal(on(opened, OWNER_HOST_ID), "HOST_OLDER_THAN_DATA");

    expect(result.current.address).toEqual(OWN);
    expect(result.current.fatalClose?.code).toBe("CHAT_INDEX_UNAVAILABLE");
    expect(
      getChatSessionRegistry()
        .peek(EPIC_ID, CHAT_ID, OWNER_HOST_ID)
        ?.store.getState().fatalClose?.code,
    ).toBe("HOST_OLDER_THAN_DATA");
  });

  describe("a chat its running host cannot open now", () => {
    /** The tile on its running host, whose session says why it cannot open the chat. */
    async function refusedTile(code: string, ownerUserId: string | undefined) {
      composing.value = false;
      const opened = servePoolAndOwner();
      openTile(INSTANCE);
      const tile = mountTile(INSTANCE, ownerUserId, "ready");
      await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));
      const host = on(opened, OWNER_HOST_ID);
      if (host === undefined) throw new Error("the host was never asked");
      const refuse = () =>
        act(async () => {
          host.session.emitRetriedRefusal(code);
          await Promise.resolve();
        });
      await refuse();
      return { opened, tile, host, refuse };
    }

    const hostSession = () =>
      getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, OWNER_HOST_ID);

    it.each(["CHAT_OPEN_FAILED", "CHAT_EVICTED_UNREACHABLE"])(
      "is read from the pool after %s, while the host's session goes on asking",
      async (code) => {
        const { opened, tile, host, refuse } = await refusedTile(
          code,
          OWNER_USER_ID,
        );
        await waitFor(() => expect(tile.result.current.address).toEqual(OWN));
        const asking = hostSession();

        await refuse();

        expect(tile.result.current.address).toEqual(OWN);
        expect(on(opened, POOL_HOST_ID)?.session.closed).toBe(false);
        expect(host.session.closed).toBe(false);
        expect(asking).not.toBeNull();
        expect(hostSession()).toBe(asking);
      },
    );

    it.each(["SESSION_NOT_READY", "SESSION_CLOSED"])(
      "stays with the host after %s",
      async (code) => {
        const { opened, tile } = await refusedTile(code, OWNER_USER_ID);

        expect(tile.result.current.address).toBe(CHAT_ID);
        expect(on(opened, POOL_HOST_ID)).toBeUndefined();
      },
    );

    it("goes back to the host once the host sends the chat", async () => {
      const { tile } = await refusedTile("CHAT_OPEN_FAILED", OWNER_USER_ID);
      await waitFor(() => expect(tile.result.current.address).toEqual(OWN));

      act(() => {
        hostSession()?.store.setState((state) => ({
          connectionStatus: "open",
          snapshotLoaded: true,
          transcriptBaselineEpoch: state.connectionEpoch,
          access: { role: "owner", ownerUserId: OWNER_USER_ID, canAct: true },
        }));
      });

      await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));
    });

    it("goes back to the host's session when the cloud refuses the copy, and stays there on the next failed attempt", async () => {
      const { opened, tile, host, refuse } = await refusedTile(
        "CHAT_OPEN_FAILED",
        OWNER_USER_ID,
      );
      await waitFor(() => expect(on(opened, POOL_HOST_ID)).toBeDefined());

      fatal(on(opened, POOL_HOST_ID), "CHAT_INDEX_UNAVAILABLE");
      await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));
      await refuse();

      expect(tile.result.current.address).toBe(CHAT_ID);
      expect(host.session.closed).toBe(false);
      expect(opened.map((open) => open.hostId)).toEqual([
        OWNER_HOST_ID,
        POOL_HOST_ID,
      ]);
    });

    const mountAgain = () => mountTile(INSTANCE, OWNER_USER_ID, "ready");

    /** The host's newest session is closed for good. */
    const closeForGood = (opened: WireOpen[]) =>
      fatal(
        opened.findLast((open) => open.hostId === OWNER_HOST_ID),
        "CHAT_STORE_UNUSABLE",
      );

    it.each([
      {
        order: "before the tile is mounted again",
        closesBefore: true,
      },
      { order: "after the tile is mounted again", closesBefore: false },
    ])(
      "is on the host's session when it closes for good $order",
      async ({ closesBefore }) => {
        const { opened, tile } = await refusedTile(
          "CHAT_OPEN_FAILED",
          OWNER_USER_ID,
        );
        await waitFor(() => expect(tile.result.current.address).toEqual(OWN));
        if (closesBefore) {
          closeForGood(opened);
          await waitFor(() =>
            expect(tile.result.current.address).toBe(CHAT_ID),
          );
        }
        tile.unmount();

        const again = mountAgain();
        if (!closesBefore) closeForGood(opened);

        await waitFor(() => expect(again.result.current.address).toBe(CHAT_ID));
      },
    );

    it("stays on the copy while the person composes, though the host sends the chat, and goes to the host after", async () => {
      const { tile } = await refusedTile("CHAT_OPEN_FAILED", OWNER_USER_ID);
      await waitFor(() => expect(tile.result.current.address).toEqual(OWN));
      composing.value = true;
      tile.rerender({ state: "ready" });

      await act(async () => {
        hostSession()?.store.setState((state) => ({
          connectionStatus: "open",
          snapshotLoaded: true,
          transcriptBaselineEpoch: state.connectionEpoch,
          access: { role: "owner", ownerUserId: OWNER_USER_ID, canAct: true },
        }));
        await Promise.resolve();
      });
      expect(tile.result.current.address).toEqual(OWN);

      composing.value = false;
      tile.rerender({ state: "ready" });
      await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));
    });

    it.each(["offline", "dropped"] as const)(
      "starts on the pool again when mounted again after its host was %s",
      async (state) => {
        composing.value = false;
        servePoolAndOwner();
        openTile(INSTANCE);
        const tile = mountTile(INSTANCE, OWNER_USER_ID, state);
        await waitFor(() => expect(tile.result.current.address).toEqual(OWN));
        tile.unmount();

        const again = mountAgain();

        await waitFor(() => expect(again.result.current.address).toEqual(OWN));
      },
    );

    it.each([
      { history: "had shown from it", shownFirst: true },
      { history: "had never shown from it", shownFirst: false },
    ])(
      "stays with the host through a reconnect after its final close, for a chat the tile $history",
      async ({ shownFirst }) => {
        composing.value = false;
        const opened = servePoolAndOwner();
        openTile(INSTANCE);
        const tile = mountTile(INSTANCE, OWNER_USER_ID, "ready");
        await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));
        if (shownFirst) {
          act(() => {
            hostSession()?.store.setState((state) => ({
              connectionStatus: "open",
              snapshotLoaded: true,
              transcriptBaselineEpoch: state.connectionEpoch,
              access: {
                role: "owner",
                ownerUserId: OWNER_USER_ID,
                canAct: true,
              },
            }));
          });
          // Another owner rebuilds the session under the mounted tile, and the
          // new one has to ask anew.
          hostEntryRef.value = {
            ...ownableTeamSandbox(),
            owner: { kind: "team", id: "another-team", name: "Another team" },
          };
          tile.rerender({ state: "ready" });
          await waitFor(() =>
            expect(
              opened.filter((open) => open.hostId === OWNER_HOST_ID),
            ).toHaveLength(2),
          );
          expect(hostSession()?.store.getState().snapshotLoaded).toBe(false);
        }
        await act(async () => {
          opened
            .findLast((open) => open.hostId === OWNER_HOST_ID)
            ?.session.emitRetriedRefusal("CHAT_OPEN_FAILED");
          await Promise.resolve();
        });
        await waitFor(() => expect(tile.result.current.address).toEqual(OWN));
        closeForGood(opened);
        await waitFor(() => expect(tile.result.current.address).toBe(CHAT_ID));

        tile.rerender({ state: "connecting" });
        expect(tile.result.current.address).toBe(CHAT_ID);
        tile.rerender({ state: "ready" });
        expect(tile.result.current.address).toBe(CHAT_ID);
      },
    );

    it("leaves the copy at once on a final close while the host list is held, and stays with the host once ready", async () => {
      const { opened, tile } = await refusedTile(
        "CHAT_OPEN_FAILED",
        OWNER_USER_ID,
      );
      await waitFor(() => expect(tile.result.current.address).toEqual(OWN));

      tile.rerender({ state: "holding" });
      expect(tile.result.current.address).toEqual(OWN);

      closeForGood(opened);
      expect(tile.result.current.address).toBe(CHAT_ID);

      tile.rerender({ state: "ready" });
      await settle();
      expect(tile.result.current.address).toBe(CHAT_ID);
    });

    it("stays with the host in a tile that knows no owner of the chat", async () => {
      const { opened, tile } = await refusedTile("CHAT_OPEN_FAILED", undefined);

      expect(tile.result.current.address).toBe(CHAT_ID);
      expect(on(opened, POOL_HOST_ID)).toBeUndefined();
    });
  });

  describe("a pool-selected tile's refusal", () => {
    it("is read under the tile's own key, and retires the tile and its record", async () => {
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => {
        toastError.mockRestore();
      });
      const opened = servePoolAndOwner();
      openFiledChatTile({
        address: ADDRESS,
        expected: EXPECTED,
        tabId: TAB_ID,
        instanceId: INSTANCE,
        hostId: OWNER_HOST_ID,
      });
      const view = mountTile(INSTANCE, OWNER_USER_ID, "offline");
      const retire = (members: ReadonlySet<string>): void => {
        useEpicCanvasStore
          .getState()
          .retireRefusedChatTiles(EPIC_ID, members, TAB_ID);
      };
      renderHook(
        () => {
          const entry = useChatOpenExpectation(ADDRESS);
          const address = useTileSessionAddress(INSTANCE);
          useCloseRefusedAddressOpen({
            poolIdentityMismatch: false,
            tagged: false,
            address: ADDRESS,
            instanceId: INSTANCE,
            expectation: entry,
            fatalClose: useExistingChatSessionClosure(
              EPIC_ID,
              address ?? CHAT_ID,
              address === null ? null : OWNER_HOST_ID,
              {
                expectation: entry,
                qualification: {
                  ownerUserId: OWNER_USER_ID,
                  instanceId: INSTANCE,
                },
              },
            ).fatalClose,
            retire,
          });
        },
        { wrapper },
      );
      await waitFor(() => expect(on(opened, POOL_HOST_ID)).toBeDefined());
      expect(view.result.current.address).toEqual(OWN);

      fatal(on(opened, POOL_HOST_ID), CHAT_EXPECTATION_MISMATCH_CODE);

      await waitFor(() =>
        expect(toastError.mock.calls.map(([notice]) => notice)).toEqual([
          AGENT_NOT_IDENTIFIED_NOTICE,
        ]),
      );
      expect(
        Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
          (canvas) => Object.keys(canvas?.tilesByInstanceId ?? {}),
        ),
      ).toEqual([]);
      expect(addressRead(INSTANCE)).toBeNull();
    });
  });

  it("ignores a warm probe that replaces the selected pool slot under the same expectation", async () => {
    const opened = servePoolAndOwner();
    openFiledChatTile({
      address: ADDRESS,
      expected: EXPECTED,
      tabId: TAB_ID,
      instanceId: INSTANCE,
      hostId: OWNER_HOST_ID,
    });
    const view = mountTile(INSTANCE, OWNER_USER_ID, "offline");
    await waitFor(() => expect(view.result.current.address).toEqual(OWN));
    expect(on(opened, POOL_HOST_ID)).toBeDefined();
    const registry = getChatSessionRegistry();
    const selected = registry.peek(EPIC_ID, OWN, OWNER_HOST_ID);
    const entry = view.result.current.addressEntry;
    expect(selected).not.toBeNull();
    if (entry === null) throw new Error("missing selected expectation");
    view.unmount();

    const probeEvents: { closed: (() => void) | null } = { closed: null };
    const factory: ChatStreamClientFactory = (_epicId, _chatId, callbacks) => {
      probeEvents.closed = () =>
        callbacks.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "CHAT_INDEX_UNAVAILABLE",
              reason: "probe could not read the index",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        );
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => false,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    };
    const read = renderHook(
      () => {
        const address = useTileSessionAddress(INSTANCE);
        return useExistingChatSessionClosure(
          EPIC_ID,
          address ?? CHAT_ID,
          address === null ? null : OWNER_HOST_ID,
          {
            expectation: useChatOpenExpectation(ADDRESS),
            qualification: { ownerUserId: OWNER_USER_ID, instanceId: INSTANCE },
          },
        );
      },
      { wrapper },
    );

    act(() => {
      const probe = registry.acquire(
        {
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          tileInstanceId: INSTANCE,
          hostId: OWNER_HOST_ID,
          scopeKey: `probe\u0000${entry.token}`,
        },
        () =>
          createChatSessionStore({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            hostId: OWNER_HOST_ID,
            servingHostId: POOL_HOST_ID,
            userId: CHAT_PROFILE_USER_ID,
            backgroundRecovery: true,
            poolRead: { expectedOwnerUserId: OWNER_USER_ID },
            environment: CHAT_STORE_TEST_ENVIRONMENT,
            streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
            streamClientFactory: factory,
            onAuthError: null,
            onProviderAuthError: null,
            wakeTransport: null,
          }),
      );
      expect(probe.sessionGeneration).not.toBe(selected?.sessionGeneration);
      if (probeEvents.closed === null) throw new Error("probe never acquired");
      probeEvents.closed();
      probe.store.setState({ poolChatIdentityMismatch: true });
      expect(probe.store.getState().fatalClose?.code).toBe(
        "CHAT_INDEX_UNAVAILABLE",
      );
      registry.releaseHandle(EPIC_ID, OWN, OWNER_HOST_ID, probe);
    });

    expect(
      registry.peek(EPIC_ID, OWN, OWNER_HOST_ID)?.store.getState().fatalClose
        ?.code,
    ).toBe("CHAT_INDEX_UNAVAILABLE");
    expect(read.result.current).toEqual({
      ownerRead: "unknown",
      fatalClose: null,
      poolIdentityMismatch: false,
    });
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(entry.token);
  });

  describe("the record is bounded", () => {
    async function pooledTile(instanceId: string) {
      const view = mountTile(instanceId, OWNER_USER_ID, "offline");
      await waitFor(() =>
        expect(view.result.current.address).toEqual({
          chatId: CHAT_ID,
          tileInstanceId: instanceId,
        }),
      );
      return view;
    }

    it("is gone when the tile is closed", async () => {
      servePoolAndOwner();
      openTile(INSTANCE);
      const { unmount } = await pooledTile(INSTANCE);
      unmount();
      expect(addressRead(INSTANCE)).toEqual(OWN);

      closeTile(INSTANCE);

      expect(addressRead(INSTANCE)).toBeNull();
    });

    it("is gone when the task parks, while the tile stays on its canvas", async () => {
      servePoolAndOwner();
      // Visible while the tile opens, so the hidden window is armed below.
      setEpicSurfaceVisibility(EPIC_ID, "view-a", true);
      openTile(INSTANCE);
      __syncEpicParkingOpenTabsForTests();
      const { unmount } = await pooledTile(INSTANCE);
      unmount();
      // A task holding a live session does not park.
      disposeAllChatSessions();
      expect(addressRead(INSTANCE)).toEqual(OWN);

      vi.useFakeTimers();
      act(() => {
        setEpicSurfaceVisibility(EPIC_ID, "view-a", false);
        vi.advanceTimersByTime(PARK_HIDDEN_EPIC_AFTER_MS);
      });

      expect(isEpicParked(EPIC_ID)).toBe(true);
      expect(
        useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
          INSTANCE
        ],
      ).toBeDefined();
      expect(addressRead(INSTANCE)).toBeNull();
    });

    it("holds nothing for a tile closed after any number of opens", async () => {
      servePoolAndOwner();
      const instances = Array.from(
        { length: 5 },
        (_unused, cycle) => `inst-cycle-${cycle}`,
      );
      for (const instanceId of instances) {
        openTile(instanceId);
        const { unmount } = await pooledTile(instanceId);
        unmount();
        closeTile(instanceId);
      }

      expect(instances.map(addressRead)).toEqual(instances.map(() => null));
    });

    it("is not read for an instance id restored after it was closed, until its new binding records", async () => {
      servePoolAndOwner();
      openTile(INSTANCE);
      const first = await pooledTile(INSTANCE);
      first.unmount();

      closeTile(INSTANCE);
      openTile(INSTANCE);
      expect(addressRead(INSTANCE)).toBeNull();

      const restored = await pooledTile(INSTANCE);
      expect(restored.result.current.address).toEqual(OWN);
    });
  });
});

describe("the registry watches the canvas for its tile session record from the first record", () => {
  const EPIC_ID = "epic-1";
  /** One chat per tile, so no two tiles contend for one pooled session. */
  const chatOf = (instanceId: string): string => `chat-of-${instanceId}`;
  const OWNER_HOST_ID = teamSandboxEntry.hostId;
  const TAB_ID = "tab-canvas-watch";
  const OWNER_USER_ID = "owner-key-watch";

  /** A registry module and the canvas store it imported, both evaluated anew. */
  interface FreshRegistry {
    readonly registry: typeof import("@/lib/registries/chat-session-registry");
    readonly canvas: typeof useEpicCanvasStore;
  }

  afterEach(() => {
    cleanup();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    readySessionHosts.value = new Set();
    __resetChatOpenExpectationsForTests();
    useAuthStore.setState({ profile: null, status: "signed-out" });
  });

  /**
   * The registry as a window evaluates it for the first time: its record and
   * its watch of the canvas start empty, and the canvas store is the one it
   * imported.
   */
  async function freshRegistry(): Promise<FreshRegistry> {
    vi.resetModules();
    const registry = await import("@/lib/registries/chat-session-registry");
    const { useEpicCanvasStore: canvas } =
      await import("@/stores/epics/canvas/store");
    const { useAuthStore: freshAuth } =
      await import("@/stores/auth/auth-store");
    onTestFinished(() => {
      registry.disposeAllChatSessions();
    });
    signInTo(freshAuth);
    return { registry, canvas };
  }

  function openTile(fresh: FreshRegistry, instanceId: string): void {
    const store = fresh.canvas.getState();
    if (store.tabsById[TAB_ID] === undefined) {
      store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    }
    store.openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: chatOf(instanceId),
        instanceId,
        type: "chat",
        name: "Fix the build",
        hostId: OWNER_HOST_ID,
      }),
    );
  }

  function closeTile(fresh: FreshRegistry, instanceId: string): void {
    const canvas = fresh.canvas.getState().canvasByTabId[TAB_ID];
    const pane =
      canvas === undefined
        ? undefined
        : collectPanes(canvas.root).find((candidate) =>
            candidate.tabInstanceIds.includes(instanceId),
          );
    if (pane === undefined) throw new Error("the tile is on no pane");
    act(() => {
      fresh.canvas.getState().closeCanvasTab(TAB_ID, pane.id, instanceId);
    });
  }

  /** A chat tile whose binding mounts while its tile is on a canvas. */
  function mountTile(fresh: FreshRegistry, instanceId: string, chatId: string) {
    const { useChatSessionHandle } = fresh.registry;
    const useFreshCanvas = fresh.canvas;
    function Binding(): null {
      useChatSessionHandle(chatId, OWNER_HOST_ID, {
        enabled: true,
        instanceId,
        ownerUserId: OWNER_USER_ID,
        ownerPoolState: "offline",
      });
      return null;
    }
    function Tile(): ReactNode {
      const onCanvas = useFreshCanvas((state) =>
        Object.values(state.canvasByTabId).some(
          (canvas) => canvas?.tilesByInstanceId[instanceId] !== undefined,
        ),
      );
      return onCanvas ? <Binding /> : null;
    }
    return render(<Tile />, { wrapper });
  }

  function watchAddress(fresh: FreshRegistry, instanceId: string) {
    const { useTileSessionAddress: useFreshAddress } = fresh.registry;
    return renderHook(() => useFreshAddress(instanceId), { wrapper }).result;
  }

  const ownAddress = (instanceId: string) => ({
    chatId: chatOf(instanceId),
    tileInstanceId: instanceId,
  });

  it("drops the very first record when its tile leaves the canvas straight after it is stored", async () => {
    const fresh = await freshRegistry();
    servePool(OWNER_HOST_ID);
    openTile(fresh, "inst-first");
    const address = watchAddress(fresh, "inst-first");
    mountTile(fresh, "inst-first", chatOf("inst-first"));
    await waitFor(() =>
      expect(address.current).toEqual(ownAddress("inst-first")),
    );

    closeTile(fresh, "inst-first");

    expect(address.current).toBeNull();
  });

  it("subscribes to the canvas once, however many sessions are recorded and however often one instance records again", async () => {
    const fresh = await freshRegistry();
    servePool(OWNER_HOST_ID);
    // Spied after the import: only what recording subscribes is counted.
    const subscribe = vi.spyOn(fresh.canvas, "subscribe");
    const instances = ["inst-watch-a", "inst-watch-b", "inst-watch-c"];
    const addresses = instances.map((id) => watchAddress(fresh, id));
    for (const id of instances) openTile(fresh, id);

    const mounted = instances.map((id) => mountTile(fresh, id, chatOf(id)));
    await waitFor(() =>
      expect(addresses.map((address) => address.current)).toEqual(
        instances.map(ownAddress),
      ),
    );
    // The same instance records again when its binding mounts anew.
    mounted[0]?.unmount();
    const remountedChat = chatOf("inst-watch-remounted");
    mountTile(fresh, "inst-watch-a", remountedChat);
    await waitFor(() =>
      expect(addresses[0]?.current).toEqual({
        chatId: remountedChat,
        tileInstanceId: "inst-watch-a",
      }),
    );

    expect(subscribe).toHaveBeenCalledTimes(1);
    for (const id of instances) closeTile(fresh, id);
    expect(addresses.map((address) => address.current)).toEqual(
      instances.map(() => null),
    );
  });
});
