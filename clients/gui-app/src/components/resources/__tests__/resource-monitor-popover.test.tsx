/**
 * Proves that the resource-monitor popover's owner-open flow commits through
 * the nested-focus opener boundary instead of raw canvas store mutations
 * paired with a stale-search `navigateToTabIntent` call. See the decision
 * artifact "Nested Focus Opener Boundary".
 *
 * The resource monitor is a global surface: the owner it opens can live in
 * the currently active tab, a DIFFERENT open tab, or not be open at all -
 * unlike same-route openers (chat markdown links, sidebar rows), it must
 * decide whether to reuse `useEpicNestedFocusNavigation` in place or perform
 * a cross-route top-level navigation carrying a store-prepared focus target.
 * `useEpicNestedFocusNavigation` is mocked with a spy that still invokes the
 * `prepare` callback (mirrors `epic-sidebar-nested-focus-boundary.test.tsx`),
 * so each assertion checks both that the right boundary path was taken AND
 * that the underlying `prepare*FocusTarget` store action ran with the right
 * arguments. The canvas store mock deliberately omits the raw
 * `openTileInTab` / `setActiveTilePane` / `setActiveTileTab` actions, so a
 * regression back to calling them directly throws instead of silently
 * passing.
 */
import { Profiler } from "react";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { __visibleIntervalWakeupsForTests } from "@/lib/dom/visible-interval";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  forgetUnrestorableTileInstances,
  markTileInstancesUnrestorable,
} from "@/lib/canvas/unrestorable-tile-instances";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type {
  HostTreeResourceSnapshotWireV15,
  OtherResourceSnapshotWireV15,
  OwnerResourceSnapshotWireV15,
  ResourceProcessSnapshotWireV15,
} from "@traycer/protocol/host/resources/subscribe";
import type {
  ResourcesProjectionPayload,
  ResourcesStreamCallbacks,
} from "@traycer-clients/shared/host-transport/resources-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { StatusBarResourceSegment } from "@/components/layout/status-bar/status-bar-resource-segment";
import { ResourceMonitorPopover } from "@/components/resources/resource-monitor-popover";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  StreamRuntimeContext,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicResourcesLease } from "@/hooks/resources/use-epic-resources-lease";
import type { BarReadingForm } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { __setResourcesStreamClientFactoryForTests } from "@/providers/resources-stream-factory-override";
import {
  resourcesRegistry,
  type GlobalResourceProjection,
} from "@/stores/resources/resources-registry";
import { useResourceMonitorStore } from "@/stores/resources/resource-monitor-store";
import { useTitleBarDragStore } from "@/stores/layout/title-bar-drag-store";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { emptyPlainTerminalCollection } from "@/lib/terminals/plain-terminal-authority";
import type {
  DesktopProcessMetric,
  DesktopProcessMetricsSnapshot,
} from "@/lib/resources/desktop-app-resource-usage";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { setMobileApp } from "@/lib/mobile-app";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const DYNAMIC_ACTION_ROUTER: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

const streamVersionMock = vi.hoisted(() => ({
  version: null as { readonly major: number; readonly minor: number } | null,
}));

const activeHostMock = vi.hoisted(() => ({ hostId: null as string | null }));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostMock.hostId,
}));

// Partial, not wholesale: the popover re-provides the real
// `StreamRuntimeContext` to re-target its stream at the picked host, so a
// factory that dropped that export would leave `.Provider` undefined at render.
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/stream-runtime-context")>();
  return {
    ...actual,
    useStreamMethodSupport: () => null,
    useStreamMethodSchemaVersion: () => streamVersionMock.version,
  };
});

// The scope's own hooks (both host lists, the runner host)
// are not this suite's subject - it mocks at the scope boundary, exactly as the
// Settings panel suites and the usage popover's do.
const hostScopeMock = vi.hoisted(() => ({
  scope: null as HostScope | null,
  hasExplicitPick: false,
  streamBinding: null as StreamRuntimeBinding | null,
}));

vi.mock("@/hooks/host-scope/use-watch-host-scope", () => ({
  useWatchHostScope: () => ({
    scope: hostScopeMock.scope ?? SINGLE_HOST_SCOPE,
    hasExplicitPick: hostScopeMock.hasExplicitPick,
  }),
}));

// Dialing a transient stream transport needs the auth service and the host
// directory, neither of which this pure-render harness mounts. The binding's
// only job HERE is whether a pick resolved to its own client.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => hostScopeMock.streamBinding,
}));

// The picker's two collaborators outside this suite's subject: the Settings
// jump (a router the harness has no route tree for) and the registry liveness
// poll (a TanStack query with no QueryClientProvider mounted).
const systemTabModalMock = vi.hoisted(() => ({
  openSettings: vi.fn(),
  openHistory: vi.fn(),
  close: vi.fn(),
  setSection: vi.fn(),
}));

vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-system-tab-modal")>();
  return { ...actual, useSystemTabModalActions: () => systemTabModalMock };
});

vi.mock("@/hooks/auth/use-registered-hosts-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/auth/use-registered-hosts-query")
    >();
  return { ...actual, useRegisteredHostsPollLiveness: () => undefined };
});

type MockEpicIntentInput = Readonly<Record<string, unknown>>;
type MockEpicIntent = MockEpicIntentInput & { readonly kind: "epic" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const routerMock = vi.hoisted(() => ({
  navigate: vi.fn(),
  pathname: "/epics/epic-1/tab-1",
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => routerMock.navigate,
  useRouterState: (opts: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => opts.select({ location: { pathname: routerMock.pathname } }),
}));

const navigateNestedMock = vi.hoisted(() =>
  vi.fn((_epicId: string, _tabId: string, prepare: () => unknown) => prepare()),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => navigateNestedMock,
}));

const historyNavAvailableMock = vi.hoisted(() => ({ enabled: true }));

const liveArtifactTitleMock = vi.hoisted(() => ({
  title: null as string | null,
}));

interface LiveAgentMockEntry {
  readonly kind: "chat" | "terminal-agent";
  readonly title: string | null;
  readonly hostId: string | null;
  readonly titleKind: ChatTitleKind;
}

const liveAgentsMock = vi.hoisted(() => {
  const byAgentId: Record<string, LiveAgentMockEntry> = {};
  return { byAgentId };
});

vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicLiveArtifactTitle: (
    _epicId: string,
    artifactId: string | null,
  ) => (artifactId === "chat-1" ? liveArtifactTitleMock.title : null),
  useRegisteredEpicLiveAgents: (
    refs: readonly {
      readonly epicId: string;
      readonly agentId: string | null;
    }[],
  ) =>
    refs.map((ref) => {
      if (
        ref.agentId !== null &&
        Object.hasOwn(liveAgentsMock.byAgentId, ref.agentId)
      ) {
        return liveAgentsMock.byAgentId[ref.agentId];
      }
      // `null` stands for "this window has no live projection for the epic",
      // the state the canvas-record path exists to cover. An EMPTY title is a
      // live agent that is merely untitled, and the real hook normalizes that
      // to `title: null` - not to an absent agent.
      if (ref.agentId === "chat-1" && liveArtifactTitleMock.title !== null) {
        return {
          kind: "chat" as const,
          title:
            liveArtifactTitleMock.title === ""
              ? null
              : liveArtifactTitleMock.title,
          hostId: null,
          titleKind: "chat" as const,
        };
      }
      return null;
    }),
}));

vi.mock("@/lib/history-navigation/use-history-nav-available", () => ({
  useHistoryNavAvailable: () => historyNavAvailableMock.enabled,
}));

// The kill mutation reaches into the host-runtime + query providers, which this
// pure-render harness does not mount. Stub it so the popover renders the kill
// affordances without that wiring; `resourcesKillMock.mutate` captures calls.
const resourcesKillMock = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/hooks/resources/use-resources-kill-mutation", () => ({
  useResourcesKill: () => ({
    mutate: resourcesKillMock.mutate,
    isPending: false,
  }),
}));

// Same reason as the kill stub: a terminal / terminal-agent row drives
// `terminal.kill` through its own host. `stopTerminalOwnerMock.mutate` captures
// the stops, and the pair with `resourcesKillMock` is what lets a case assert
// WHICH route a row took.
const stopTerminalOwnerMock = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/hooks/resources/use-stop-terminal-owner-mutation", () => ({
  useStopTerminalOwner: () => ({
    mutate: stopTerminalOwnerMock.mutate,
    isPending: false,
  }),
}));

// Same reason as the kill stub: a shell row drives `managedCommand.stop`,
// whose hook resolves a per-host client through providers this harness does
// not mount. `managedCommandStopMock.mutate` captures the stops.
const managedCommandStopMock = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStop: () => ({
      mutate: managedCommandStopMock.mutate,
      isPending: false,
    }),
  }),
);

// Overrides the projection a host-picker test needs to name a host the real
// registry flow cannot produce on demand (a stale/in-flight attribution).
// `null` (the default) falls through to the REAL hook, so every suite that
// does not touch this mock keeps exercising the real registry exactly as
// before - only a test that sets `globalResourceProjectionMock.projection`
// substitutes it.
const globalResourceProjectionMock = vi.hoisted(() => ({
  projection: null as GlobalResourceProjection | null,
}));
vi.mock("@/stores/resources/resources-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/resources/resources-registry")
    >();
  return {
    ...actual,
    useGlobalResourceProjection: () => {
      const real = actual.useGlobalResourceProjection();
      return globalResourceProjectionMock.projection ?? real;
    },
  };
});

// Same fall-through pattern as the projection override above: `null` defers
// to the real hook (driven by the mocked `streamVersionMock` /
// `useStreamMethodSupport`), a test only overrides it to force the
// too-old-host notice on demand.
const globalResourcesUnsupportedMock = vi.hoisted(() => ({
  unsupported: null as boolean | null,
}));
vi.mock(
  "@/hooks/resources/use-global-resources-unsupported",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/resources/use-global-resources-unsupported")
      >();
    return {
      ...actual,
      // Call first, THEN let the mock win — never `mock ?? real()`. `??`
      // short-circuits, so the real hook (three inner hooks now) would go
      // uncalled whenever an override is set; a test that flips `unsupported`
      // on a mounted tree then changes the hook count and React throws
      // "Rendered fewer hooks than expected". Same shape as the projection
      // override above.
      useGlobalResourcesUnsupported: (claimedHostId: string | null) => {
        const real = actual.useGlobalResourcesUnsupported(claimedHostId);
        return globalResourcesUnsupportedMock.unsupported ?? real;
      },
    };
  },
);

const tabNavigationMock = vi.hoisted(() => ({
  resourceEpicTabIntent: vi.fn(
    (input: MockEpicIntentInput): MockEpicIntent => ({
      kind: "epic",
      ...input,
    }),
  ),
  activateTabIntent: vi.fn(),
}));

vi.mock("@/lib/tab-navigation", () => tabNavigationMock);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [
      {
        epic: {
          light: {
            id: "epic-2",
            title: "Background Task",
          },
        },
      },
    ],
  }),
}));

const canvasMock = vi.hoisted(() => {
  const prepareOpenTileInTabFocusTarget = vi.fn();
  const prepareOpenTileInTabFocusTargetFromSource = vi.fn();
  const prepareOpenTilePreviewInTabFocusTargetFromSource = vi.fn();
  const prepareOpenTileInBackgroundTabFocusTargetFromSource = vi.fn();
  const prepareOpenTileInPaneFocusTargetFromSource = vi.fn();
  const prepareSetActiveTileTabFocusTarget = vi.fn();
  const trackOpenedCanvasTile = vi.fn();
  const resolveTargetTabForEpic = vi.fn(() => "tab-2");
  const closedTilePayloadsByTabId: Record<
    string,
    | Record<
        string,
        { node: Record<string, unknown>; pendingCreate: boolean } | undefined
      >
    | undefined
  > = {};
  const state = {
    openTabOrder: ["tab-1", "tab-2"],
    tabsById: {
      "tab-1": { tabId: "tab-1", epicId: "epic-1", name: "Resource Task" },
      "tab-2": { tabId: "tab-2", epicId: "epic-1", name: "Resource Task" },
      "tab-closed": {
        tabId: "tab-closed",
        epicId: "epic-2",
        name: "Background Task",
      },
    },
    canvasByTabId: {
      "tab-1": {
        root: {
          kind: "pane",
          id: "pane-1",
          tabInstanceIds: ["tile-term-1"],
          activeTabId: "tile-term-1",
          previewTabId: null,
          activationHistory: ["tile-term-1"],
        },
        activePaneId: "pane-1",
        tilesByInstanceId: {
          "tile-term-1": {
            id: "term-1",
            instanceId: "tile-term-1",
            type: "terminal",
            name: "Terminal Alpha",
            titleSource: "manual",
            hostId: "host-1",
            cwd: "/work",
          },
        } as Record<string, Record<string, unknown>>,
        sizesByGroupId: {},
      },
      "tab-2": {
        root: {
          kind: "pane",
          id: "pane-2",
          tabInstanceIds: ["tile-term-2"],
          activeTabId: "tile-term-2",
          previewTabId: null,
          activationHistory: ["tile-term-2"],
        },
        activePaneId: "pane-2",
        tilesByInstanceId: {
          "tile-term-2": {
            id: "term-2",
            instanceId: "tile-term-2",
            type: "terminal",
            name: "Terminal Beta",
            titleSource: "manual",
            hostId: "host-1",
            cwd: "/work",
          },
        },
        sizesByGroupId: {},
      },
      "tab-closed": {
        root: {
          kind: "pane",
          id: "pane-closed",
          tabInstanceIds: ["tile-term-closed"],
          activeTabId: "tile-term-closed",
          previewTabId: null,
          activationHistory: ["tile-term-closed"],
        },
        activePaneId: "pane-closed",
        tilesByInstanceId: {
          "tile-term-closed": {
            id: "term-closed",
            instanceId: "tile-term-closed",
            type: "terminal",
            name: "Background Terminal",
            titleSource: "manual",
            hostId: "host-1",
            cwd: "/work/background",
          },
        },
        sizesByGroupId: {},
      },
    },
    closedTilePayloadsByTabId,
    artifactTreeByEpicId: {
      "epic-1": [
        {
          id: "chat-1",
          parentId: null,
          name: "Agent Chat",
          type: "chat",
          hostId: "host-1",
        },
      ],
    },
    prepareOpenTileInTabFocusTarget,
    prepareOpenTileInTabFocusTargetFromSource,
    prepareOpenTilePreviewInTabFocusTargetFromSource,
    prepareOpenTileInBackgroundTabFocusTargetFromSource,
    prepareOpenTileInPaneFocusTargetFromSource,
    prepareSetActiveTileTabFocusTarget,
    resolveTargetTabForEpic,
  };
  return {
    state,
    prepareOpenTileInTabFocusTarget,
    prepareOpenTileInTabFocusTargetFromSource,
    prepareOpenTilePreviewInTabFocusTargetFromSource,
    prepareOpenTileInBackgroundTabFocusTargetFromSource,
    prepareOpenTileInPaneFocusTargetFromSource,
    prepareSetActiveTileTabFocusTarget,
    trackOpenedCanvasTile,
    resolveTargetTabForEpic,
  };
});

vi.mock("@/stores/epics/canvas/store", () => {
  const useEpicCanvasStore = Object.assign(
    (selector: (state: typeof canvasMock.state) => unknown) =>
      selector(canvasMock.state),
    {
      getState: () => canvasMock.state,
    },
  );
  return {
    useEpicCanvasStore,
    trackOpenedCanvasTile: canvasMock.trackOpenedCanvasTile,
  };
});

function resourceProcess(
  over: Partial<ResourceProcessSnapshotWireV15>,
): ResourceProcessSnapshotWireV15 {
  return {
    pid: 10,
    parentPid: null,
    rootPid: 10,
    name: "traycer-host",
    command: "traycer-host",
    cpuPercent: 1,
    rssBytes: 20 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
    descriptor: null,
    ...over,
  };
}

type AppSnapshot = NonNullable<ResourcesProjectionPayload["app"]>;

function app(): AppSnapshot {
  return {
    sampledAt: 1_000,
    hostTotalMemoryBytes: 2 * 1024 * 1024 * 1024,
    hostCpuCount: 16,
    process: resourceProcess({}),
    processCount: 1,
    cpuPercent: 1,
    rssBytes: 20 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
  };
}

/**
 * The host's processor count and nothing else: no host process, no memory
 * total, no sampled usage. For projections that exist to give CPU a
 * denominator without adding a number of their own to any total.
 */
function appCountOnly(hostCpuCount: number | undefined): AppSnapshot {
  return {
    sampledAt: 1_000,
    hostTotalMemoryBytes: 0,
    hostCpuCount,
    process: null,
    processCount: 0,
    cpuPercent: 0,
    rssBytes: 0,
    pssBytes: null,
    privateBytes: null,
  };
}

function owner(
  over: Partial<OwnerResourceSnapshotWireV15>,
): OwnerResourceSnapshotWireV15 {
  return {
    owner: {
      kind: "terminal",
      hostId: "host-1",
      epicId: "epic-1",
      ownerId: "term-1",
    },
    sampledAt: 1_000,
    rootPids: [100],
    harnessId: null,
    managedCommand: null,
    activeProcessName: "node",
    processCount: 2,
    cpuPercent: 12,
    rssBytes: 100 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
    processes: [
      resourceProcess({
        pid: 100,
        rootPid: 100,
        name: "zsh",
        command: "/bin/zsh",
        cpuPercent: 2,
        rssBytes: 40 * 1024 * 1024,
      }),
      resourceProcess({
        pid: 101,
        parentPid: 100,
        rootPid: 100,
        name: "node",
        command: "node dev-server.js",
        cpuPercent: 10,
        rssBytes: 60 * 1024 * 1024,
      }),
      resourceProcess({
        pid: 102,
        parentPid: 101,
        rootPid: 100,
        name: "sh",
        command: "/bin/sh",
        cpuPercent: 0,
        rssBytes: 2 * 1024 * 1024,
      }),
      resourceProcess({
        pid: 103,
        parentPid: 102,
        rootPid: 100,
        name: "make",
        command: "make",
        cpuPercent: 1,
        rssBytes: 4 * 1024 * 1024,
      }),
    ],
    ...over,
  };
}

function hostTree(
  over: Partial<HostTreeResourceSnapshotWireV15>,
): HostTreeResourceSnapshotWireV15 {
  return {
    sampledAt: 1_000,
    processCount: 4,
    cpuPercent: 10,
    rssBytes: 400 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
    ...over,
  };
}

function other(
  over: Partial<OtherResourceSnapshotWireV15>,
): OtherResourceSnapshotWireV15 {
  return {
    sampledAt: 1_000,
    rootPids: [500],
    processCount: 2,
    cpuPercent: 5,
    rssBytes: 50 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
    processes: [
      resourceProcess({
        pid: 500,
        rootPid: 500,
        name: "worker",
        command: "worker",
        cpuPercent: 1,
        rssBytes: 10 * 1024 * 1024,
      }),
      resourceProcess({
        pid: 501,
        parentPid: 500,
        rootPid: 500,
        name: "child",
        command: "child",
        cpuPercent: 4,
        rssBytes: 40 * 1024 * 1024,
      }),
    ],
    ...over,
  };
}

function projection(
  over: Partial<ResourcesProjectionPayload>,
): ResourcesProjectionPayload {
  return {
    epicId: "epic-1",
    sampledAt: 1_000,
    app: null,
    owners: [],
    epic: null,
    epics: [],
    hostTree: undefined,
    other: undefined,
    restricted: undefined,
    ...over,
  };
}

const SINGLE_HOST_SCOPE: HostScope = hostScopeFixture({});

/**
 * The window every launch passes through: an ambient stream already connected
 * and naming its host, before the host LISTS have answered. `isFollowing`
 * requires a resolved host, so `isViewingActive` is false here even though
 * nobody picked anything - the exact pairing that makes it useless as a
 * "is this an explicit pick" test.
 */
const COLD_START_SCOPE: HostScope = hostScopeFixture({
  host: null,
  hostId: null,
  hostLabel: "No host",
  isViewingActive: false,
  activeHostId: null,
  activeHost: null,
  status: "connecting",
});

/** Two hosts, watching the one that is NOT active - the picker's whole point. */
function watchingSecondHostScope(overrides: Partial<HostScope>): HostScope {
  const active = hostScopeOptionFixture({ hostId: "host-a" });
  const watched = hostScopeOptionFixture({
    hostId: "host-b",
    name: "host-b",
    isActive: false,
    isLocalMachine: false,
  });
  return hostScopeFixture({
    hosts: [active, watched],
    host: watched,
    hostId: "host-b",
    hostLabel: "host-b",
    activeHostId: "host-a",
    activeHost: active,
    isViewingActive: false,
    status: "ready",
    ...overrides,
  });
}

/**
 * The real context hooks read this transport's identity. The fixture
 * supplies deliveries through `__setResourcesStreamClientFactoryForTests`.
 */
function fakeScopedStreamBinding(): StreamRuntimeBinding {
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe: () => {
      throw new Error("not exercised by this test");
    },
    subscribeWithParamsProvider: () => {
      throw new Error("not exercised by this test");
    },
    close: () => undefined,
    isClosed: () => false,
    // Never-ready is the honest answer for a fake that carries no session.
    isReady: () => false,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: "fake-scoped-stream-client",
  };
  return { wsStreamClient: client, hostId: "host-b", retain: null };
}

/**
 * A `GlobalResourceProjection` fixture for the host-attribution suites below —
 * mirrors the shape `resources-registry` itself produces (one owner surfaced
 * both at the top level and inside its epic's `entries` row), naming
 * whichever host the test wants the reading to claim.
 */
function ownerRowsProjection(hostId: string | null): GlobalResourceProjection {
  const ownerSnapshot = owner({});
  return {
    hostId,
    sampledAt: 1_000,
    app: app(),
    hostTree: null,
    other: null,
    restricted: null,
    owners: [ownerSnapshot],
    entries: [
      {
        epicId: "epic-1",
        sampledAt: 1_000,
        app: app(),
        hostTree: null,
        other: null,
        restricted: null,
        owners: [ownerSnapshot],
        epic: null,
      },
    ],
  };
}

// Same pattern as `diagnostics-test-support.ts`'s `GlobalWithRunnerHost`: a
// narrow, fully-typed view of the one slot `getDesktopDiagnosticsBridge`
// reads, so installing it needs no `as any` / `as unknown`.
interface TestDesktopDiagnosticsBridge {
  readonly getMetrics: () => Promise<DesktopProcessMetricsSnapshot>;
}
interface GlobalWithDesktopRunnerHost {
  runnerHost:
    | {
        readonly platform: {
          readonly diagnostics: TestDesktopDiagnosticsBridge;
        };
      }
    | undefined;
}
const globalWithDesktopRunnerHost = globalThis as typeof globalThis &
  GlobalWithDesktopRunnerHost;

function installDesktopMetricsBridge(
  getMetrics: () => Promise<DesktopProcessMetricsSnapshot>,
): void {
  globalWithDesktopRunnerHost.runnerHost = {
    platform: { diagnostics: { getMetrics } },
  };
}

function desktopMetric(
  over: Partial<DesktopProcessMetric>,
): DesktopProcessMetric {
  return {
    pid: 1,
    type: "Browser",
    cpu: { cpuSharePercent: 2 },
    memory: { workingSetSize: 1024 },
    ...over,
  };
}

/** Holds one epic's stream lease, as a chip or the pane's fallback would. */
function EpicLease(props: { readonly epicId: string }): null {
  useEpicResourcesLease(props.epicId, true);
  return null;
}

/**
 * `emit()` speaks for the host: each call reaches the newest stream, and a
 * global stream opened later - a header panel opening, which is when its
 * stream opens - is first sent everything said so far, as a host sends a
 * fresh subscriber its current state.
 */
function installStubFactory(): { emit: () => ResourcesStreamCallbacks } {
  let captured: ResourcesStreamCallbacks | null = null;
  const said: Array<(callbacks: ResourcesStreamCallbacks) => void> = [];
  __setResourcesStreamClientFactoryForTests((scope, callbacks) => {
    captured = callbacks;
    if (scope.kind === "global") {
      for (const replay of said) replay(callbacks);
    }
    return {
      close: () => undefined,
      setDemand: () => undefined,
      refreshNames: () => undefined,
    };
  });
  const say = (message: (callbacks: ResourcesStreamCallbacks) => void) => {
    if (captured === null) throw new Error("stream callbacks not wired");
    said.push(message);
    message(captured);
  };
  const host: ResourcesStreamCallbacks = {
    onSnapshot: (payload) => say((callbacks) => callbacks.onSnapshot(payload)),
    onUpdate: (payload) => say((callbacks) => callbacks.onUpdate(payload)),
    onConnectionStatus: (status, reason) =>
      say((callbacks) => callbacks.onConnectionStatus(status, reason)),
    onScopeSupport: (support) =>
      say((callbacks) => callbacks.onScopeSupport(support)),
  };
  return { emit: () => host };
}

async function dismissResourcesFromOutside(): Promise<void> {
  fireEvent.pointerDown(document.body, {
    button: 0,
    pointerType: "mouse",
  });
  fireEvent.mouseDown(document.body, { button: 0 });
  fireEvent.pointerUp(document.body, {
    button: 0,
    pointerType: "mouse",
  });
  fireEvent.click(document.body);
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Resources" })).toBeNull();
  });
}

function renderPopover(): void {
  render(
    <TooltipProvider>
      <EpicLease epicId="epic-1" />
      <ResourceMonitorPopover
        trigger="header-button"
        form="glyph"
        claimsOpenAction
      />
    </TooltipProvider>,
  );
}

afterEach(() => {
  cleanup();
  setMobileApp(false);
  resourcesKillMock.mutate.mockClear();
  stopTerminalOwnerMock.mutate.mockClear();
  managedCommandStopMock.mutate.mockClear();
  Reflect.deleteProperty(globalThis, "runnerHost");
  routerMock.navigate.mockReset();
  routerMock.pathname = "/epics/epic-1/tab-1";
  navigateNestedMock.mockClear();
  historyNavAvailableMock.enabled = true;
  liveArtifactTitleMock.title = null;
  liveAgentsMock.byAgentId = {};
  const tab1Canvas = canvasMock.state.canvasByTabId["tab-1"];
  tab1Canvas.root.tabInstanceIds = ["tile-term-1"];
  tab1Canvas.root.activeTabId = "tile-term-1";
  tab1Canvas.root.activationHistory = ["tile-term-1"];
  tab1Canvas.tilesByInstanceId = {
    "tile-term-1": {
      id: "term-1",
      instanceId: "tile-term-1",
      type: "terminal",
      name: "Terminal Alpha",
      titleSource: "manual",
      hostId: "host-1",
      cwd: "/work",
    },
  };
  canvasMock.state.artifactTreeByEpicId["epic-1"][0] = {
    ...canvasMock.state.artifactTreeByEpicId["epic-1"][0],
    name: "Agent Chat",
  };
  for (const key of Object.keys(canvasMock.state.closedTilePayloadsByTabId)) {
    Reflect.deleteProperty(canvasMock.state.closedTilePayloadsByTabId, key);
  }
  tabNavigationMock.resourceEpicTabIntent.mockClear();
  tabNavigationMock.activateTabIntent.mockClear();
  canvasMock.prepareOpenTileInTabFocusTarget.mockReset();
  canvasMock.prepareOpenTileInTabFocusTargetFromSource.mockReset();
  canvasMock.prepareOpenTilePreviewInTabFocusTargetFromSource.mockReset();
  canvasMock.prepareOpenTileInBackgroundTabFocusTargetFromSource.mockReset();
  canvasMock.prepareOpenTileInPaneFocusTargetFromSource.mockReset();
  canvasMock.prepareSetActiveTileTabFocusTarget.mockReset();
  canvasMock.trackOpenedCanvasTile.mockReset();
  canvasMock.resolveTargetTabForEpic.mockReset();
  canvasMock.resolveTargetTabForEpic.mockReturnValue("tab-2");
  __setResourcesStreamClientFactoryForTests(null);
  streamVersionMock.version = null;
  activeHostMock.hostId = null;
  hostScopeMock.scope = null;
  hostScopeMock.hasExplicitPick = false;
  hostScopeMock.streamBinding = null;
  globalResourceProjectionMock.projection = null;
  globalResourcesUnsupportedMock.unsupported = null;
  resourcesRegistry.disposeAll();
  useTitleBarDragStore.setState({ suppressors: new Set() });
  // The sort pick is persisted, so it outlives a test that changed it - reset
  // it the way every other shared store here is reset.
  useResourceMonitorStore.getState().setSortOption("tab");
  queryClient.clear();
});

describe("ResourceMonitorPopover", () => {
  it("opens through the Resource Monitor keybinding action", () => {
    installStubFactory();
    renderPopover();

    expect(
      screen.queryByRole("searchbox", { name: "Search resources" }),
    ).toBeNull();
    act(() => {
      expect(dispatchAction("app.resources.open", DYNAMIC_ACTION_ROUTER)).toBe(
        true,
      );
    });
    expect(
      screen.getByRole("searchbox", { name: "Search resources" }),
    ).not.toBeNull();
  });

  it("registers no handler for that action when it is not the claimant", () => {
    // One slot, several possible mounts, and an unregister that clears only
    // its own handler - so a mount that is not the owner must register
    // NOTHING rather than register and hope to lose the race. Registering
    // would displace the owner's handler and then, on unmount, delete the slot
    // and leave the owner chordless with no way to re-arm.
    installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction={false}
        />
      </TooltipProvider>,
    );

    act(() => {
      expect(dispatchAction("app.resources.open", DYNAMIC_ACTION_ROUTER)).toBe(
        false,
      );
    });
    expect(
      screen.queryByRole("searchbox", { name: "Search resources" }),
    ).toBeNull();

    // And the panel is still reachable the way that mount's own user reaches
    // it - standing down costs the chord, never the surface.
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(
      screen.getByRole("searchbox", { name: "Search resources" }),
    ).not.toBeNull();
  });

  it("focuses resource search when the popover opens", () => {
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(document.activeElement).toBe(
      screen.getByRole("searchbox", { name: "Search resources" }),
    );
  });

  it("shows the current Resource Monitor shortcut in its tooltip", async () => {
    installStubFactory();
    renderPopover();

    fireEvent.focus(screen.getByRole("button", { name: "Resources" }));

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      `Resources (${formatChordForDisplay("shift+escape")})`,
    );
  });

  it("defaults to tab order when the popover opens", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const sortTrigger = screen.getByRole("button", {
      name: "Sort resource rows",
    });
    expect(sortTrigger.textContent).toContain("Tab order");

    fireEvent.pointerDown(sortTrigger, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    expect(
      screen
        .getByRole("menuitemradio", { name: "Tab order" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps the chosen sort option after the popover is closed and reopened", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Memory" }));

    // Closing unmounts the panel - the pick has to survive that, not the panel.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("searchbox", { name: "Search resources" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(
      screen.getByRole("button", { name: "Sort resource rows" }).textContent,
    ).toContain("Memory");
  });

  it("filters tasks and owners with case-insensitive free text", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({}),
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-closed",
              },
              rootPids: [200],
              activeProcessName: "bun",
              processes: [
                resourceProcess({
                  pid: 200,
                  rootPid: 200,
                  name: "bun",
                  command: "bun run build",
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const search = screen.getByRole("searchbox", { name: "Search resources" });
    fireEvent.change(search, { target: { value: "Resource Alpha" } });

    expect(screen.getByText("Resource Task")).not.toBeNull();
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    expect(screen.queryByText("Background Task")).toBeNull();

    fireEvent.change(search, { target: { value: "BACKGROUND" } });

    expect(screen.getByText("Background Task")).not.toBeNull();
    expect(screen.getByText("Background Terminal")).not.toBeNull();
    expect(screen.queryByText("Resource Task")).toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();

    // The visible owner is a `terminal` row, so its top-level action is now
    // STOP, not kill - see `ownerSnapshotActionTarget`.
    stopTerminalOwnerMock.mutate.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop 1 selected" }));
    expect(stopTerminalOwnerMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      sessionId: "term-closed",
    });
    expect(resourcesKillMock.mutate).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear resource search" }),
    );
    expect(document.activeElement).toBe(search);
    expect(screen.getByText("Resource Task")).not.toBeNull();
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
  });

  it("retains the search query after an outside click closes the popover", async () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "Alpha" } },
    );
    expect(await screen.findByText("Terminal Alpha")).not.toBeNull();

    await dismissResourcesFromOutside();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", {
        name: "Search resources",
      }).value,
    ).toBe("Alpha");
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
  });

  it("retains the search query after opening a matching resource", async () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "Alpha" } },
    );
    fireEvent.click(await screen.findByText("Terminal Alpha"));

    expect(screen.queryByRole("dialog", { name: "Resources" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", {
        name: "Search resources",
      }).value,
    ).toBe("Alpha");
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
  });

  it("reveals matching nested processes and reports an empty search", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const search = screen.getByRole("searchbox", { name: "Search resources" });

    fireEvent.change(search, { target: { value: "DEV-SERVER" } });
    expect(screen.getByText("node dev-server.js")).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Process tree expanded by search" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.change(search, { target: { value: "103" } });
    expect(screen.getByText("make")).not.toBeNull();
    expect(
      screen
        .getByRole("button", {
          name: "Sub-processes of node dev-server.js expanded by search",
        })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.change(search, { target: { value: "not-a-resource" } });
    expect(
      screen.getByText("No resources match “not-a-resource”."),
    ).not.toBeNull();
    expect(screen.queryByText("Resource Task")).toBeNull();
  });

  it("reveals an owner structural root when only that process matches", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "/bin/zsh" } },
    );

    expect(screen.getByText("/bin/zsh")).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Process tree expanded by search" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("matches tokens across a process ancestor and its descendant", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "zsh dev-server" } },
    );

    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    expect(screen.getByText("node dev-server.js")).not.toBeNull();
  });

  it("does not retain an owner when tokens only match separate processes", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              processes: [
                resourceProcess({
                  pid: 100,
                  rootPid: 100,
                  name: "zsh",
                  command: "/bin/zsh",
                }),
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "node",
                  command: "node dev-server.js",
                }),
                resourceProcess({
                  pid: 102,
                  parentPid: 100,
                  rootPid: 100,
                  name: "make",
                  command: "make",
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "dev-server make" } },
    );

    expect(
      screen.getByText("No resources match “dev-server make”."),
    ).not.toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();
  });

  it("preserves root and descendant matches across separate roots", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              rootPids: [100, 200],
              processes: [
                resourceProcess({
                  pid: 100,
                  rootPid: 100,
                  name: "shared-shell",
                  command: "/bin/shared-shell",
                }),
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "node",
                  command: "node unrelated.js",
                }),
                resourceProcess({
                  pid: 200,
                  rootPid: 200,
                  name: "zsh",
                  command: "/bin/zsh",
                }),
                resourceProcess({
                  pid: 201,
                  parentPid: 200,
                  rootPid: 200,
                  name: "worker",
                  command: "shared worker",
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "shared" } },
    );

    expect(screen.getByText("/bin/shared-shell")).not.toBeNull();
    expect(screen.getByText("shared worker")).not.toBeNull();
  });

  it("matches across the host header and process metadata", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ app: app() }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "Host traycer-host" } },
    );

    expect(screen.getByText("Traycer Host")).not.toBeNull();
  });

  it("reveals matching descendants beneath a matching process", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              activeProcessName: "python",
              processes: [
                resourceProcess({
                  pid: 100,
                  rootPid: 100,
                  name: "zsh",
                  command: "/bin/zsh",
                }),
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "node",
                  command: "node parent.js",
                }),
                resourceProcess({
                  pid: 102,
                  parentPid: 101,
                  rootPid: 100,
                  name: "node",
                  command: "node child.js",
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "node" } },
    );

    expect(screen.getByText("node parent.js")).not.toBeNull();
    expect(screen.getByText("node child.js")).not.toBeNull();
  });

  it("uses the live chat title when the persisted owner name is untitled", async () => {
    liveArtifactTitleMock.title = "Generated chat title";
    canvasMock.state.artifactTreeByEpicId["epic-1"][0] = {
      ...canvasMock.state.artifactTreeByEpicId["epic-1"][0],
      name: "Untitled chat",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-1",
              },
              harnessId: null,
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      {
        target: { value: "Generated" },
      },
    );

    expect(await screen.findByText("Generated chat title")).not.toBeNull();
    expect(screen.queryByText("Untitled chat")).toBeNull();
  });

  it("clears selected targets when a search hides them", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    // The first checkbox is the OWNER row's, and the owner is `terminal` (the
    // `owner()` fixture's default kind), so selecting it selects a STOP
    // target, not a kill one - see `ownerSnapshotActionTarget`.
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    expect(
      screen.getByRole("button", { name: "Stop 1 selected" }),
    ).not.toBeNull();

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      {
        target: { value: "not-a-resource" },
      },
    );

    // A fully empty selection defaults to the KILL copy regardless of what
    // was selected before - `selectionActionCopy(0, 0)` takes the
    // `stopCount === 0` branch.
    const killZero = screen.getByRole("button", { name: "Kill 0 selected" });
    expect(killZero.hasAttribute("disabled")).toBe(true);
  });

  it("prunes a selected owner when a live snapshot stops matching", () => {
    const stub = installStubFactory();
    const processes = [
      resourceProcess({
        pid: 100,
        rootPid: 100,
        name: "zsh",
        command: "/bin/zsh",
      }),
    ];
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({ activeProcessName: "unique-match", processes })],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "unique-match" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    // The owner row's checkbox - a `terminal` owner, so this is a STOP
    // target (see the previous test's note).
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    expect(
      screen.getByRole("button", { name: "Stop 1 selected" }),
    ).not.toBeNull();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({ activeProcessName: "renamed", processes })],
        }),
      );
    });

    expect(screen.queryByText("Terminal Alpha")).toBeNull();
    // Pruned to an empty selection defaults to the KILL copy - same as above.
    const killZero = screen.getByRole("button", { name: "Kill 0 selected" });
    expect(killZero.hasAttribute("disabled")).toBe(true);

    act(() => {
      stub.emit().onUpdate(
        projection({
          owners: [owner({ activeProcessName: "unique-match", processes })],
        }),
      );
    });

    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Kill 0 selected" }),
    ).not.toBeNull();
  });

  it("prunes a selected process root when search stops rendering it", () => {
    const stub = installStubFactory();
    const processes = [
      resourceProcess({
        pid: 100,
        parentPid: 1,
        rootPid: 100,
        name: "needle-root",
        command: "needle-root",
      }),
      resourceProcess({
        pid: 101,
        parentPid: 100,
        rootPid: 100,
        name: "needle-child",
        command: "needle-child",
      }),
    ];
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({ activeProcessName: null, processes })],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "needle" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select needle-root" }),
    );
    expect(
      screen.getByRole("button", { name: "Kill 1 selected" }),
    ).not.toBeNull();

    act(() => {
      stub.emit().onUpdate(
        projection({
          owners: [
            owner({
              activeProcessName: null,
              processes: [
                { ...processes[0], name: "plain-root", command: "plain-root" },
                processes[1],
              ],
            }),
          ],
        }),
      );
    });

    expect(screen.queryByText("plain-root")).toBeNull();
    expect(screen.getByText("needle-child")).not.toBeNull();
    const killZero = screen.getByRole("button", { name: "Kill 0 selected" });
    expect(killZero.hasAttribute("disabled")).toBe(true);
  });

  it("uses the persisted Agent title when the live title is empty", async () => {
    liveArtifactTitleMock.title = "";
    canvasMock.state.artifactTreeByEpicId["epic-1"][0] = {
      ...canvasMock.state.artifactTreeByEpicId["epic-1"][0],
      name: "Persisted Agent title",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-1",
              },
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(await screen.findByText("Persisted Agent title")).not.toBeNull();
  });

  it("offers a kill affordance on an owner row", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-1",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    // The per-row "Kill" text button is present (revealed on hover) and arms an
    // inline Confirm/Cancel pair rather than opening a modal.
    resourcesKillMock.mutate.mockClear();
    const killButton = screen.getByRole("button", { name: /^Kill / });
    fireEvent.click(killButton);
    expect(
      screen.getByRole("button", { name: /^Keep .* running$/ }),
    ).not.toBeNull();

    // Confirming fires the kill mutation with the owner's host + root pids.
    fireEvent.click(screen.getByRole("button", { name: /^Confirm kill / }));
    expect(resourcesKillMock.mutate).toHaveBeenCalledTimes(1);
    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      pids: [100],
    });
  });

  it("cycles search results, opens with Enter, and confirms a kill with a distinct key", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    const search = screen.getByRole("searchbox", { name: "Search resources" });
    const ownerRow = screen.getByRole<HTMLButtonElement>("button", {
      name: /^Terminal Alpha/,
    });

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(ownerRow);

    // Delete arms but does not run; Escape dismisses the inline switch.
    // Verb is "stop", not "kill" - the owner is `terminal` (the `owner()`
    // fixture's default kind), which routes to `terminal.kill`.
    stopTerminalOwnerMock.mutate.mockClear();
    fireEvent.keyDown(ownerRow, { key: "Delete" });
    const firstConfirm = screen.getByRole("button", {
      name: "Confirm stop Terminal Alpha",
    });
    expect(document.activeElement).toBe(firstConfirm);
    expect(stopTerminalOwnerMock.mutate).not.toHaveBeenCalled();
    fireEvent.keyDown(firstConfirm, { key: "Escape" });
    expect(
      screen.queryByRole("button", { name: "Confirm stop Terminal Alpha" }),
    ).toBeNull();

    // Backspace uses the same arm path; Enter is the separate confirmation.
    fireEvent.keyDown(ownerRow, { key: "Backspace" });
    const secondConfirm = screen.getByRole("button", {
      name: "Confirm stop Terminal Alpha",
    });
    fireEvent.keyDown(secondConfirm, { key: "Enter" });
    expect(stopTerminalOwnerMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      sessionId: "term-1",
    });
    expect(resourcesKillMock.mutate).not.toHaveBeenCalled();

    // The panel stays open after the action; Enter on the selected result
    // follows its owner and closes the popover.
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(ownerRow, { key: "Enter" });
    expect(navigateNestedMock).toHaveBeenCalled();
  });

  it("returns focus to Stop after Escape cancels its confirmation", async () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    const stop = screen.getByRole("button", { name: "Stop Terminal Alpha" });
    stop.focus();
    fireEvent.click(stop);
    const confirm = screen.getByRole("button", {
      name: "Confirm stop Terminal Alpha",
    });
    fireEvent.keyDown(confirm, { key: "Escape" });
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Stop Terminal Alpha" }),
    );
    expect(stopTerminalOwnerMock.mutate).not.toHaveBeenCalled();
  });

  it("sorts by the live chat title after it changes", () => {
    liveArtifactTitleMock.title = "Alpha";
    const canvas = canvasMock.state.canvasByTabId["tab-1"];
    canvas.root.tabInstanceIds.push("tile-chat");
    canvas.tilesByInstanceId["tile-chat"] = {
      id: "chat-1",
      instanceId: "tile-chat",
      name: "Alpha",
      type: "chat",
      hostId: "host-1",
    };
    const stub = installStubFactory();
    renderPopover();
    const owners = [
      owner({
        owner: {
          kind: "chat",
          hostId: "host-1",
          epicId: "epic-1",
          ownerId: "chat-1",
        },
        harnessId: null,
        activeProcessName: null,
      }),
      owner({}),
    ];
    act(() => stub.emit().onSnapshot(projection({ owners })));
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));

    expect(
      screen
        .getByText("Alpha")
        .compareDocumentPosition(screen.getByText("Terminal Alpha")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    liveArtifactTitleMock.title = "Zulu";
    act(() => stub.emit().onUpdate(projection({ owners })));

    expect(
      screen
        .getByText("Terminal Alpha")
        .compareDocumentPosition(screen.getByText("Zulu")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("enters multi-select mode and reveals row checkboxes", () => {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-1",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);

    // Selecting the owner and confirming the bulk action fires one grouped
    // kill for its host + root pids.
    resourcesKillMock.mutate.mockClear();
    fireEvent.click(checkboxes[0]);
    fireEvent.click(screen.getByRole("button", { name: "Kill 1 selected" }));
    expect(resourcesKillMock.mutate).toHaveBeenCalledTimes(1);
    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      pids: [100],
    });
  });

  it("prunes the selection count when a selected process exits on its own", () => {
    const stub = installStubFactory();
    renderPopover();
    const chatOwner = owner({
      owner: {
        kind: "chat" as const,
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "chat-1",
      },
      harnessId: "claude",
      activeProcessName: null,
    });
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [chatOwner] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    const killOne = screen.getByRole("button", { name: "Kill 1 selected" });
    expect(killOne.hasAttribute("disabled")).toBe(false);

    // The selected owner's tree exits on its own -> it drops out of the next
    // frame, and the armed count must fall back to zero (button disabled).
    act(() => {
      stub.emit().onUpdate(projection({ owners: [] }));
    });
    const killZero = screen.getByRole("button", { name: "Kill 0 selected" });
    expect(killZero.hasAttribute("disabled")).toBe(true);
  });

  it("counts a nested tracked root once in owner tree totals", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: appCountOnly(16),
          owners: [
            owner({
              processes: [
                // PTY root: parent (the host) is outside this list.
                resourceProcess({
                  pid: 100,
                  parentPid: 1,
                  rootPid: 100,
                  name: "zsh",
                  command: "/bin/zsh",
                  cpuPercent: 3,
                  rssBytes: 10 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "node",
                  command: "node agent.js",
                  cpuPercent: 5,
                  rssBytes: 20 * 1024 * 1024,
                }),
                // Second tracked root that is an OS descendant of the first
                // tree: must be counted exactly once (as a child), never as
                // an additional root.
                resourceProcess({
                  pid: 102,
                  parentPid: 101,
                  rootPid: 102,
                  name: "claude",
                  command: "claude --chat",
                  cpuPercent: 9,
                  rssBytes: 30 * 1024 * 1024,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // 3 + 5 + 9 single-counted, shown by exactly two elements: the task
    // header and the owner row. A double-count regression in either
    // projection drops the count below 2 and surfaces 26 / 16 = 1.6% instead.
    expect(screen.getAllByText("1.1%")).toHaveLength(2);
    expect(screen.queryByText("1.6%")).toBeNull();
  });

  it("updates an auto-titled terminal owner from each resource frame", () => {
    canvasMock.state.canvasByTabId["tab-1"].tilesByInstanceId["tile-term-1"] = {
      ...canvasMock.state.canvasByTabId["tab-1"].tilesByInstanceId[
        "tile-term-1"
      ],
      titleSource: "default",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({ activeProcessName: "first-command" })],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.getByText("first-command")).not.toBeNull();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({ activeProcessName: "second-command" })],
        }),
      );
    });

    expect(screen.queryByText("Terminal Alpha")).toBeNull();
    expect(screen.getByText("second-command")).not.toBeNull();
  });

  it("uses the host-tree aggregate plus desktop usage for the headline", async () => {
    const stub = installStubFactory();
    Reflect.set(globalThis, "runnerHost", {
      platform: {
        diagnostics: {
          getMetrics: vi.fn().mockResolvedValue({
            appMetrics: [
              {
                pid: 10,
                type: "Browser",
                cpu: { cpuSharePercent: 1.5 },
                memory: { workingSetSize: 100 * 1024 },
              },
            ],
          }),
        },
      },
    });
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({}),
          owners: [owner({ cpuPercent: 99, rssBytes: 900 * 1024 * 1024 })],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // 10 per-core host points are 0.625% of the machine; Electron contributes
    // its native 1.5% machine share directly.
    expect(await screen.findByText("2.1%")).not.toBeNull();
    expect(screen.getByText("500 MB")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "24",
    );
  });

  it("shows raw RAM share while clamping only the progress indicator", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({ rssBytes: 3 * 1024 * 1024 * 1024 }),
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.getByText("150%")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    );
  });

  it("opens the memory explanation from keyboard focus", async () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub
        .emit()
        .onSnapshot(projection({ app: app(), hostTree: hostTree({}) }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const trigger = screen
      .getByText("Resident memory (RSS)")
      .closest('[data-slot="tooltip-trigger"]');
    if (!(trigger instanceof HTMLElement)) {
      throw new Error("Expected memory detail tooltip trigger");
    }
    expect(trigger.tabIndex).toBe(0);
    fireEvent.focus(trigger);
    expect(await screen.findByText(/shared pages divided/)).not.toBeNull();
  });

  it("shows unavailable host memory explicitly instead of manufacturing zero", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({
            rssBytes: null,
            pssBytes: null,
            privateBytes: null,
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // The dash is `aria-hidden` decoration; these are the words assistive
    // tech is actually handed. `aria-label` on the bare span cannot supply
    // them - naming is prohibited on the generic role.
    expect(
      screen.getByText("Resident memory (RSS): unavailable"),
    ).not.toBeNull();
    expect(screen.getByText("RAM share: unavailable")).not.toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("0 B")).toBeNull();
  });

  it("uses PSS for the label, headline, RAM share, rows and sort when the whole scope has it", () => {
    const stub = installStubFactory();
    renderPopover();

    // Every reading in the displayed scope carries a PSS value, so the panel
    // is entitled to the proportional view - and once it takes it, the label,
    // the total, the share and the ordering must all be on that same metric.
    const MiB = 1024 * 1024;
    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: {
            ...app(),
            pssBytes: 8 * MiB,
            privateBytes: 6 * MiB,
            process: resourceProcess({
              pssBytes: 8 * MiB,
              privateBytes: 6 * MiB,
            }),
          },
          hostTree: hostTree({
            rssBytes: 1_024 * MiB,
            pssBytes: 512 * MiB,
            privateBytes: 256 * MiB,
          }),
          owners: [
            owner({
              pssBytes: 60 * MiB,
              privateBytes: 40 * MiB,
              processes: [
                resourceProcess({
                  pid: 100,
                  rootPid: 100,
                  name: "zsh",
                  command: "/bin/zsh",
                  cpuPercent: 0,
                  rssBytes: 1 * MiB,
                  pssBytes: 1 * MiB,
                  privateBytes: 1 * MiB,
                }),
                // RSS says alpha is the heavier row; PSS says beta is. The
                // order that appears is the proof of which metric sorted.
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "alpha",
                  command: "alpha",
                  cpuPercent: 1,
                  rssBytes: 300 * MiB,
                  pssBytes: 20 * MiB,
                  privateBytes: 10 * MiB,
                }),
                resourceProcess({
                  pid: 102,
                  parentPid: 100,
                  rootPid: 100,
                  name: "beta",
                  command: "beta",
                  cpuPercent: 2,
                  rssBytes: 100 * MiB,
                  pssBytes: 90 * MiB,
                  privateBytes: 50 * MiB,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Proportional memory (PSS)")).not.toBeNull();
    // The host tree's PSS, not its 1 GB resident set.
    expect(screen.getByText("512 MB")).not.toBeNull();
    expect(screen.queryByText("1.0 GB")).toBeNull();
    // 512 MiB of the 2 GiB fixture total, computed from the same metric.
    expect(screen.getByText("25%")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "25",
    );

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Memory" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    // Rows carry the PSS reading too, never the resident one beside it.
    expect(screen.getByText("90.0 MB")).not.toBeNull();
    expect(screen.queryByText("300 MB")).toBeNull();
    const beta = screen.getByText("beta");
    const alpha = screen.getByText("alpha");
    expect(
      beta.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("renders restricted usage as an aggregate-only row", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({}),
          restricted: {
            sampledAt: 1_000,
            processCount: 2,
            cpuPercent: 3,
            rssBytes: null,
            pssBytes: null,
            privateBytes: null,
          },
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.getByText("Restricted")).not.toBeNull();
    expect(screen.getByText("2 processes")).not.toBeNull();
    expect(screen.getAllByText("Memory unavailable")).not.toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Restricted/ })).toBeNull();
  });

  it("renders Other as a non-navigable, expandable process-root section", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub
        .emit()
        .onSnapshot(
          projection({ app: app(), hostTree: hostTree({}), other: other({}) }),
        );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // Collapsed by default: only the section header with aggregate totals.
    expect(screen.getByText("Other")).not.toBeNull();
    expect(screen.queryByText("worker (1 sub-process)")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand other processes" }),
    );
    expect(screen.getByText("worker (1 sub-process)")).not.toBeNull();
    expect(screen.queryByText("child")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand sub-processes of worker" }),
    );
    expect(screen.getByText("child")).not.toBeNull();

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      {
        target: { value: "Other child" },
      },
    );
    expect(
      screen
        .getByRole("button", { name: "Other processes expanded by search" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps a rendered Other root selectable when only its child matches", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub
        .emit()
        .onSnapshot(
          projection({ app: app(), hostTree: hostTree({}), other: other({}) }),
        );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "child" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Select worker" }));
    fireEvent.click(screen.getByRole("button", { name: "Kill 1 selected" }));

    // The panel derives the default kill target from its own scope.
    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-a",
      pids: [500],
    });
  });

  it("shows compact basename labels for Other roots until expanded", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({}),
          other: other({
            processes: [
              resourceProcess({
                pid: 500,
                rootPid: 500,
                name: "/Users/dev/.traycer/host/dev/providers/opencode/opencode",
                command:
                  "/Users/dev/.traycer/host/dev/providers/opencode/opencode serve",
                cpuPercent: 1,
                rssBytes: 10 * 1024 * 1024,
              }),
              resourceProcess({
                pid: 501,
                parentPid: 500,
                rootPid: 500,
                name: "node",
                command: "node worker.js",
                cpuPercent: 4,
                rssBytes: 40 * 1024 * 1024,
              }),
            ],
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand other processes" }),
    );
    // Collapsed root shows the executable basename, not the install path.
    expect(screen.getByText("opencode (1 sub-process)")).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Expand sub-processes of /Users/dev/.traycer/host/dev/providers/opencode/opencode serve",
      }),
    );
    // Expanded root reveals the full command for inspection.
    expect(
      screen.getByText(
        "/Users/dev/.traycer/host/dev/providers/opencode/opencode serve",
      ),
    ).not.toBeNull();
  });

  it("keeps the legacy headline and hides Other on resources.subscribe@1.1", () => {
    streamVersionMock.version = { major: 1, minor: 1 };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          hostTree: hostTree({ cpuPercent: 50 }),
          other: other({}),
          owners: [owner({ cpuPercent: 2, rssBytes: 100 * 1024 * 1024 })],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.getByText("0.19%")).not.toBeNull();
    expect(screen.queryByText("Other")).toBeNull();
  });

  it("shows global app resources and task process trees", async () => {
    const stub = installStubFactory();
    const getDesktopMetrics = vi.fn().mockResolvedValue({
      appMetrics: [
        {
          pid: 10,
          type: "Browser",
          cpu: { cpuSharePercent: 0.5 },
          memory: { workingSetSize: 100 * 1024 },
        },
        {
          pid: 11,
          type: "Tab",
          cpu: { cpuSharePercent: 0.25 },
          memory: { workingSetSize: 200 * 1024 },
        },
      ],
    });
    Reflect.set(globalThis, "runnerHost", {
      platform: {
        diagnostics: {
          getMetrics: getDesktopMetrics,
        },
      },
    });

    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          owners: [
            owner({}),
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-closed",
              },
              harnessId: null,
              activeProcessName: "bun",
              cpuPercent: 4,
              rssBytes: 50 * 1024 * 1024,
              // Distinct pids from the first owner: a host never reuses a pid
              // across owners, so per-node expansion must not collide.
              rootPids: [200],
              processes: [
                resourceProcess({
                  pid: 200,
                  rootPid: 200,
                  name: "zsh",
                  command: "/bin/zsh",
                  rssBytes: 40 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 201,
                  parentPid: 200,
                  rootPid: 200,
                  name: "node",
                  command: "node dev-server.js",
                  rssBytes: 60 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 202,
                  parentPid: 201,
                  rootPid: 200,
                  name: "sh",
                  command: "/bin/sh",
                  rssBytes: 2 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 203,
                  parentPid: 202,
                  rootPid: 200,
                  name: "make",
                  command: "make",
                  rssBytes: 4 * 1024 * 1024,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Resources")).not.toBeNull();
    expect(await screen.findByText("Traycer Desktop")).not.toBeNull();
    expect(screen.getByText("Renderer")).not.toBeNull();
    expect(getDesktopMetrics).toHaveBeenCalled();
    expect(screen.getByText("Traycer Host")).not.toBeNull();
    expect(screen.getByText("Resource Task")).not.toBeNull();
    expect(screen.getByText("Background Task")).not.toBeNull();
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    // Owner trees start collapsed, so their inclusive values are visible on the
    // owner rows while no individual process is rendered yet.
    expect(
      screen.queryByText("node dev-server.js (2 sub-processes)"),
    ).toBeNull();
    expect(screen.queryByText("/bin/sh")).toBeNull();
    expect(screen.queryByText("make")).toBeNull();
    expect(screen.queryByText(/terminal processes/)).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: "Expand process tree" })[0],
    );
    expect(
      screen.getByText("node dev-server.js (2 sub-processes)"),
    ).not.toBeNull();
    expect(screen.queryByText("/bin/sh")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Expand sub-processes of node dev-server.js",
      }),
    );
    expect(screen.getByText("/bin/sh (1 sub-process)")).not.toBeNull();
    expect(screen.queryByText("make")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Expand sub-processes of /bin/sh",
      }),
    );
    expect(screen.getByText("make")).not.toBeNull();
  });

  it("swaps tree values for self values without double-counting visible rows", async () => {
    const stub = installStubFactory();
    render(
      <TooltipProvider delayDuration={0}>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: appCountOnly(16),
          owners: [
            owner({
              cpuPercent: 13,
              rssBytes: 106 * 1024 * 1024,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    const ownerRow = screen.getByText("Terminal Alpha").closest("button");
    if (ownerRow === null) throw new Error("Expected owner row button");
    expect(ownerRow.textContent).toContain("0.81%");
    expect(ownerRow.textContent).toContain("106 MB");
    expect(
      screen.queryByText("node dev-server.js (2 sub-processes)"),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );
    expect(ownerRow.textContent).toContain("0.13%");
    expect(ownerRow.textContent).toContain("40.0 MB");
    const nodeRow = screen
      .getByText("node dev-server.js (2 sub-processes)")
      .closest("button");
    if (nodeRow === null) throw new Error("Expected node row button");
    expect(nodeRow.textContent).toContain("0.69%");
    expect(nodeRow.textContent).toContain("66.0 MB");

    const metrics = ownerRow.querySelector('[data-slot="tooltip-trigger"]');
    if (metrics === null)
      throw new Error("Expected owner metric tooltip trigger");
    fireEvent.pointerMove(metrics);
    expect(
      await screen.findAllByText(
        /Self: 0\.13% CPU \(0\.0 of 16 cores\) · 40\.0 MB memory/,
      ),
    ).not.toHaveLength(0);
    expect(
      await screen.findAllByText(
        /Tree: 0\.81% CPU \(0\.1 of 16 cores\) · 106 MB memory/,
      ),
    ).not.toHaveLength(0);

    fireEvent.click(nodeRow);
    expect(nodeRow.textContent).toContain("0.63%");
    expect(nodeRow.textContent).toContain("60.0 MB");
    const shellRow = screen
      .getByText("/bin/sh (1 sub-process)")
      .closest("button");
    if (shellRow === null) throw new Error("Expected shell row button");
    expect(shellRow.textContent).toContain("0.06%");
    expect(shellRow.textContent).toContain("6.0 MB");
  });

  it("commits an already-open owner in the CURRENT tab through the same-route boundary", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [owner({})],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Terminal Alpha"));

    // Same-route: must reuse the boundary hook, not a top-level navigation.
    expect(navigateNestedMock).toHaveBeenCalledWith(
      "epic-1",
      "tab-1",
      expect.any(Function),
      "user",
    );
    expect(canvasMock.prepareSetActiveTileTabFocusTarget).toHaveBeenCalledWith(
      "tab-1",
      "pane-1",
      "tile-term-1",
    );
    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
  });

  it("commits an already-open owner in ANOTHER tab through a single cross-route navigation", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.prepareSetActiveTileTabFocusTarget.mockReturnValue({
      paneId: "pane-2",
      tileInstanceId: "tile-term-2",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "term-2",
              },
              harnessId: null,
              activeProcessName: "vim",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Terminal Beta"));

    // Cross-route: the current-route boundary must NOT be used - the owner's
    // tab (tab-2) differs from the active route (tab-1).
    expect(navigateNestedMock).not.toHaveBeenCalled();
    expect(
      canvasMock.prepareSetActiveTileTabFocusTarget,
    ).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "epic-1",
        tabId: "tab-2",
        preparation: {
          kind: "activate-tile",
          paneId: "pane-2",
          tileTabId: "tile-term-2",
        },
        includeNestedFocus: true,
      }),
    );
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledTimes(1);
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledWith(
      routerMock.navigate,
      expect.objectContaining({ tabId: "tab-2" }),
      undefined,
    );
  });

  it("reopens a closed task and focuses its preserved terminal", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.prepareSetActiveTileTabFocusTarget.mockReturnValue({
      paneId: "pane-closed",
      tileInstanceId: "tile-term-closed",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-closed",
              },
              harnessId: null,
              activeProcessName: "make",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Background Terminal"));

    expect(
      canvasMock.prepareSetActiveTileTabFocusTarget,
    ).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "epic-2",
        tabId: "tab-closed",
        preparation: {
          kind: "activate-tile",
          paneId: "pane-closed",
          tileTabId: "tile-term-closed",
        },
      }),
    );
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledWith(
      routerMock.navigate,
      expect.objectContaining({ tabId: "tab-closed" }),
      undefined,
    );
  });

  it("reopens a CLOSED terminal tile from its preserved payload via cross-route navigation", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.state.closedTilePayloadsByTabId["tab-closed"] = {
      "tile-term-bg": {
        node: {
          id: "term-bg",
          instanceId: "tile-term-bg",
          type: "terminal",
          name: "Background Build",
          titleSource: "manual",
          hostId: "host-1",
          cwd: "/work/background",
        },
        pendingCreate: false,
      },
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-bg",
              },
              harnessId: null,
              activeProcessName: "make",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // The row label comes from the preserved ref's manual title, not the
    // running process name. Assert the row button is ENABLED before clicking:
    // a disabled row is the exact regression this covers, and it would
    // otherwise show up only indirectly as a missing navigation call.
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Background Build/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    expect(navigateNestedMock).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        epicId: "epic-2",
        tabId: "tab-closed",
        preparation: {
          kind: "open-tile",
          node: {
            id: "term-bg",
            instanceId: "tile-term-bg",
            type: "terminal",
            name: "Background Build",
            titleSource: "manual",
            hostId: "host-1",
            cwd: "/work/background",
          },
          // A tile the human kept once already: reopening it is a return.
          gesture: "explicit",
        },
      }),
    );
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledWith(
      routerMock.navigate,
      expect.objectContaining({ tabId: "tab-closed" }),
      undefined,
    );
  });

  describe("a closed chat tile's preserved payload", () => {
    const CLOSED_CHAT = {
      id: "chat-closed",
      instanceId: "tile-chat-closed",
      type: "chat" as const,
      name: "Closed chat",
      hostId: "host-1",
    };

    /** The popover open on the chat owner's row, its closed tile preserved. */
    async function renderClosedChatOwnerRow(): Promise<HTMLButtonElement> {
      routerMock.pathname = "/epics/epic-1/tab-1";
      canvasMock.state.closedTilePayloadsByTabId["tab-closed"] = {
        [CLOSED_CHAT.instanceId]: { node: CLOSED_CHAT, pendingCreate: false },
      };
      const stub = installStubFactory();
      renderPopover();
      act(() => {
        stub.emit().onSnapshot(
          projection({
            owners: [
              owner({
                owner: {
                  kind: "chat",
                  hostId: "host-1",
                  epicId: "epic-2",
                  ownerId: CLOSED_CHAT.id,
                },
                harnessId: null,
                activeProcessName: null,
              }),
            ],
          }),
        );
      });
      fireEvent.click(screen.getByRole("button", { name: "Resources" }));
      const rows = await screen.findAllByRole<HTMLButtonElement>("button", {
        name: /Closed chat|Agent Chat/,
      });
      const row = rows.find(
        (candidate) =>
          candidate.dataset.resourceNavigationKey ===
          "epic-2\u001fchat\u001fchat-closed",
      );
      if (row === undefined) throw new Error("the chat owner has no row");
      return row;
    }

    /** The resource row of the chat owner, clicked, with its closed tile preserved. */
    async function clickClosedChatOwner(): Promise<void> {
      fireEvent.click(await renderClosedChatOwnerRow());
    }

    function openedTile(): { tabId: unknown; instanceId: unknown } {
      expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledTimes(1);
      const input = tabNavigationMock.resourceEpicTabIntent.mock.calls[0]?.[0];
      if (!isRecord(input) || !isRecord(input.preparation)) {
        throw new Error("expected a resource intent with a preparation");
      }
      const node = input.preparation.node;
      if (!isRecord(node)) throw new Error("expected a tile to open");
      return { tabId: input.tabId, instanceId: node.instanceId };
    }

    it("reopens that instance in its tab when it is restorable", async () => {
      await clickClosedChatOwner();

      expect(openedTile()).toEqual({
        tabId: "tab-closed",
        instanceId: CLOSED_CHAT.instanceId,
      });
    });

    it("opens nothing from a row drawn before the instance was retired: the click reads the payload as the store holds it then", async () => {
      const row = await renderClosedChatOwnerRow();
      // The retirement runs after the row was committed and before it is
      // clicked: the mark is set, the prune removes the payload, the mark is
      // forgotten. The row still holds the tile it was drawn with, and
      // nothing rerenders it.
      markTileInstancesUnrestorable([CLOSED_CHAT.instanceId]);
      Reflect.deleteProperty(
        canvasMock.state.closedTilePayloadsByTabId["tab-closed"] ?? {},
        CLOSED_CHAT.instanceId,
      );
      forgetUnrestorableTileInstances([CLOSED_CHAT.instanceId]);

      fireEvent.click(row);

      expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
      expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
      expect(
        canvasMock.prepareOpenTileInTabFocusTargetFromSource,
      ).not.toHaveBeenCalled();
      expect(navigateNestedMock).not.toHaveBeenCalled();
    });

    it("opens nothing when that instance has been ruled unrestorable and its payload is still held: the row's tile is not enough", async () => {
      markTileInstancesUnrestorable([CLOSED_CHAT.instanceId]);
      onTestFinished(() => {
        forgetUnrestorableTileInstances([CLOSED_CHAT.instanceId]);
      });

      await clickClosedChatOwner();

      expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
      expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
    });
  });

  it("cannot reopen a resource owner after terminal invalidation prunes its closed payload", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    // The canvas store is mocked here, so the real invalidation fanout cannot
    // reach it. Terminal invalidation having already pruned the tile's closed
    // payload is the precondition under test - stated directly rather than
    // written and then deleted, which read as pruning but was a no-op pair.
    canvasMock.state.closedTilePayloadsByTabId["tab-closed"] = {};
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-tombstoned",
              },
              harnessId: null,
              activeProcessName: "make",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.queryByText("Tombstoned Build")).toBeNull();
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^make/,
    });
    expect(row.disabled).toBe(true);
    fireEvent.click(row);
    expect(navigateNestedMock).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
  });

  it("cannot reopen a closed terminal while a retained Query tombstone is still present", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.state.closedTilePayloadsByTabId["tab-closed"] = {
      "tile-term-tombstoned": {
        node: {
          id: "term-tombstoned",
          instanceId: "tile-term-tombstoned",
          type: "terminal",
          name: "Tombstoned Build",
          titleSource: "manual",
          hostId: "host-1",
          cwd: "/work/background",
        },
        pendingCreate: false,
      },
    };
    queryClient.setQueryData(
      hostQueryKeys.plainTerminals("host-1", {
        kind: "epic",
        epicId: "epic-2",
      }),
      {
        ...emptyPlainTerminalCollection(),
        deletedRevisionByIdentity: {
          [JSON.stringify(["host-1", "term-tombstoned"])]: 2,
        },
        projectionSequence: 1,
      },
    );
    expect(
      canvasMock.state.closedTilePayloadsByTabId["tab-closed"][
        "tile-term-tombstoned"
      ],
    ).toBeDefined();
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-tombstoned",
              },
              harnessId: null,
              activeProcessName: "make",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.queryByText("Tombstoned Build")).toBeNull();
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^make/,
    });
    expect(row.disabled).toBe(true);
    fireEvent.click(row);
    expect(navigateNestedMock).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
    // Disabled row: the click handler never runs, so no open-tile plan is
    // ever resolved and none of the `prepare*FromSource` actions fire.
    expect(
      canvasMock.prepareOpenTileInTabFocusTargetFromSource,
    ).not.toHaveBeenCalled();
  });

  // A tombstone that lands while the panel is open lives only in the Query
  // cache; a stale canvas index left the closed-tile row clickable, so the
  // click did nothing.
  it("disables a closed terminal's row when its tombstone arrives while the panel is open", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.state.closedTilePayloadsByTabId["tab-closed"] = {
      "tile-term-tombstoned": {
        node: {
          id: "term-tombstoned",
          instanceId: "tile-term-tombstoned",
          type: "terminal",
          name: "Tombstoned Build",
          titleSource: "manual",
          hostId: "host-1",
          cwd: "/work/background",
        },
        pendingCreate: false,
      },
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-2",
                ownerId: "term-tombstoned",
              },
              harnessId: null,
              activeProcessName: "make",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const reopenable = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Tombstoned Build/,
    });
    expect(reopenable.disabled).toBe(false);

    act(() => {
      queryClient.setQueryData(
        hostQueryKeys.plainTerminals("host-1", {
          kind: "epic",
          epicId: "epic-2",
        }),
        {
          ...emptyPlainTerminalCollection(),
          deletedRevisionByIdentity: {
            [JSON.stringify(["host-1", "term-tombstoned"])]: 2,
          },
          projectionSequence: 1,
        },
      );
    });

    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^make/,
    });
    expect(row.disabled).toBe(true);
  });

  it("reopens a closed terminal tile of the CURRENT tab through the same-route boundary", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.state.closedTilePayloadsByTabId["tab-1"] = {
      "tile-term-gone": {
        node: {
          id: "term-gone",
          instanceId: "tile-term-gone",
          type: "terminal",
          name: "Terminal Gamma",
          titleSource: "manual",
          hostId: "host-1",
          cwd: "/work",
        },
        pendingCreate: false,
      },
    };
    // Non-empty canvas (tab-1 already hosts pane-1): `resolveTileOpen`'s
    // default-tab-placement path lands on that pane via `anchorPaneId`, so
    // the executor dispatches `prepareOpenTileInPaneFocusTargetFromSource`
    // rather than the (now empty-canvas-only) tab-level opener.
    canvasMock.prepareOpenTileInPaneFocusTargetFromSource.mockReturnValue({
      paneId: "pane-1",
      tileInstanceId: "tile-term-gone",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "term-gone",
              },
              harnessId: null,
              activeProcessName: "node",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Terminal Gamma/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    expect(navigateNestedMock).toHaveBeenCalledWith(
      "epic-1",
      "tab-1",
      expect.any(Function),
      "user",
    );
    expect(
      canvasMock.prepareOpenTileInPaneFocusTargetFromSource,
    ).toHaveBeenCalledWith(
      "tab-1",
      "pane-1",
      {
        id: "term-gone",
        instanceId: "tile-term-gone",
        type: "terminal",
        name: "Terminal Gamma",
        titleSource: "manual",
        hostId: "host-1",
        cwd: "/work",
      },
      { mode: "permanent", index: null, source: "direct_ui" },
    );
    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
  });

  it("prefers a live tile over a stale preserved payload for the same owner", async () => {
    // Reachable state: a tile is closed (payload captured) and the same
    // terminal is later reopened. Eviction only happens in
    // `restoreClosedTilePreview` (keyed on that exact instanceId) and
    // `discardClosedTilePayload`, so the stale payload outlives the reopen.
    // The live tile MUST win - reopening would otherwise add a duplicate tile
    // instead of focusing the one already on the canvas.
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.state.closedTilePayloadsByTabId["tab-1"] = {
      "tile-term-1-stale": {
        node: {
          id: "term-1",
          instanceId: "tile-term-1-stale",
          type: "terminal",
          name: "Stale Alpha",
          titleSource: "manual",
          hostId: "host-1",
          cwd: "/work",
        },
        pendingCreate: false,
      },
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    // Label comes from the LIVE tile's ref, not the stale payload's name.
    expect(screen.queryByText("Stale Alpha")).toBeNull();
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Terminal Alpha/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    // activate-tile against the live tile - NOT open-tile from the payload.
    expect(canvasMock.prepareSetActiveTileTabFocusTarget).toHaveBeenCalledWith(
      "tab-1",
      "pane-1",
      "tile-term-1",
    );
    // `activate-tile` preparation, not `open-tile`: this never reaches
    // `openTileWithNavigation`, so no `prepare*FromSource` action fires.
    expect(
      canvasMock.prepareOpenTileInTabFocusTargetFromSource,
    ).not.toHaveBeenCalled();
  });

  it("commits a not-yet-open owner through prepareOpenTileInTabFocusTargetFromSource + cross-route navigation", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    canvasMock.resolveTargetTabForEpic.mockReturnValue("tab-2");
    canvasMock.prepareOpenTileInTabFocusTargetFromSource.mockReturnValue({
      paneId: "pane-2",
      tileInstanceId: "instance-new",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-1",
              },
              harnessId: null,
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Agent Chat"));

    expect(canvasMock.resolveTargetTabForEpic).not.toHaveBeenCalled();
    // Cross-route: the real `tab-navigation.ts` (which would eventually call
    // `openTileWithNavigation`) is mocked out entirely here, so no local
    // store action ever runs.
    expect(
      canvasMock.prepareOpenTileInTabFocusTargetFromSource,
    ).not.toHaveBeenCalled();
    expect(navigateNestedMock).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledTimes(1);
    const input = tabNavigationMock.resourceEpicTabIntent.mock.calls[0]?.[0];
    expect(isRecord(input)).toBe(true);
    if (!isRecord(input)) throw new Error("expected resource intent input");
    expect(input.epicId).toBe("epic-1");
    expect(input.tabId).toBeNull();
    expect(isRecord(input.preparation)).toBe(true);
    if (!isRecord(input.preparation)) {
      throw new Error("expected resource preparation");
    }
    expect(input.preparation.kind).toBe("open-tile");
    expect(isRecord(input.preparation.node)).toBe(true);
    if (!isRecord(input.preparation.node)) {
      throw new Error("expected resource tile node");
    }
    expect(input.preparation.node.id).toBe("chat-1");
    expect(input.preparation.node.type).toBe("chat");
    expect(input.preparation.node.hostId).toBe("host-1");
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("opens an untitled live-only worker of this host as Untitled worker, in its row and in the tile it opens, not a blank tile", async () => {
    // `useEpicTabDisplayTitle` projects an untitled agent's live title as
    // `null` and lands on the tile's own `name`, so an unnamed record has to
    // carry the render-tier fallback itself or the tab strip renders blank.
    routerMock.pathname = "/epics/epic-1/tab-1";
    liveAgentsMock.byAgentId["chat-untitled"] = {
      kind: "chat",
      title: null,
      hostId: "host-1",
      titleKind: "agent",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-untitled",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Untitled worker/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    const input = tabNavigationMock.resourceEpicTabIntent.mock.calls[0]?.[0];
    if (!isRecord(input)) throw new Error("expected resource intent input");
    if (!isRecord(input.preparation)) {
      throw new Error("expected resource preparation");
    }
    if (!isRecord(input.preparation.node)) {
      throw new Error("expected resource tile node");
    }
    expect(input.preparation.node.name).toBe("Untitled worker");
  });

  it("links an agent row that only the live epic projection knows (no tile, no canvas record)", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    liveAgentsMock.byAgentId["chat-live"] = {
      kind: "chat",
      title: "Live Agent",
      hostId: null,
      titleKind: "chat",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-live",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Live Agent/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledTimes(1);
    const input = tabNavigationMock.resourceEpicTabIntent.mock.calls[0]?.[0];
    expect(isRecord(input)).toBe(true);
    if (!isRecord(input)) throw new Error("expected resource intent input");
    expect(input.epicId).toBe("epic-1");
    expect(input.tabId).toBeNull();
    expect(isRecord(input.preparation)).toBe(true);
    if (!isRecord(input.preparation)) {
      throw new Error("expected resource preparation");
    }
    expect(input.preparation.kind).toBe("open-tile");
    expect(isRecord(input.preparation.node)).toBe(true);
    if (!isRecord(input.preparation.node)) {
      throw new Error("expected resource tile node");
    }
    expect(input.preparation.node.id).toBe("chat-live");
    expect(input.preparation.node.type).toBe("chat");
    expect(input.preparation.node.name).toBe("Live Agent");
    // Falls back to the wire owner's host: the live chat's own hostId is null.
    expect(input.preparation.node.hostId).toBe("host-1");
  });

  it("ignores a live agent whose projection names a different host than the process, and names it by no kind, Untitled agent not Untitled worker", async () => {
    // An epic's projection spans hosts and agent ids are host-minted, so a
    // same-id entry from another host must not enable this row - opening it
    // would bind the tile to a machine the process is not running on.
    routerMock.pathname = "/epics/epic-1/tab-1";
    liveAgentsMock.byAgentId["chat-live"] = {
      kind: "chat",
      title: "Live Agent",
      hostId: "host-other",
      titleKind: "agent",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-live",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(screen.queryByText("Live Agent")).toBeNull();
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Untitled agent/,
    });
    expect(row.disabled).toBe(true);
    fireEvent.click(row);

    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
    expect(navigateNestedMock).not.toHaveBeenCalled();
  });

  it("links a live agent whose projection host matches the process host", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    liveAgentsMock.byAgentId["chat-live"] = {
      kind: "chat",
      title: "Live Agent",
      hostId: "host-1",
      titleKind: "chat",
    };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-live",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Live Agent/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    const input = tabNavigationMock.resourceEpicTabIntent.mock.calls[0]?.[0];
    if (!isRecord(input)) throw new Error("expected resource intent input");
    if (!isRecord(input.preparation)) {
      throw new Error("expected resource preparation");
    }
    if (!isRecord(input.preparation.node)) {
      throw new Error("expected resource tile node");
    }
    expect(input.preparation.node.hostId).toBe("host-1");
  });

  it("cannot open an agent row when the epic is not mounted in this window (no live projection, no tile, no canvas record)", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "chat",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "chat-live",
              },
              harnessId: "claude",
              activeProcessName: null,
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Untitled agent/,
    });
    expect(row.disabled).toBe(true);
    fireEvent.click(row);

    expect(tabNavigationMock.resourceEpicTabIntent).not.toHaveBeenCalled();
    expect(tabNavigationMock.activateTabIntent).not.toHaveBeenCalled();
    expect(navigateNestedMock).not.toHaveBeenCalled();
  });

  it("does not carry a prepared nested focus target on browser builds (no persistent history)", async () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    historyNavAvailableMock.enabled = false;
    canvasMock.prepareSetActiveTileTabFocusTarget.mockReturnValue({
      paneId: "pane-2",
      tileInstanceId: "tile-term-2",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "term-2",
              },
              harnessId: null,
              activeProcessName: "vim",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Terminal Beta"));

    // Preparation is deferred to the controller; browser builds omit only the
    // nested route-search projection.
    expect(
      canvasMock.prepareSetActiveTileTabFocusTarget,
    ).not.toHaveBeenCalled();
    expect(tabNavigationMock.resourceEpicTabIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: "tab-2",
        includeNestedFocus: false,
      }),
    );
  });

  it("sorts sibling process rows by aggregated subtree usage", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              processes: [
                resourceProcess({
                  pid: 100,
                  rootPid: 100,
                  name: "zsh",
                  command: "/bin/zsh",
                  cpuPercent: 0,
                  rssBytes: 1 * 1024 * 1024,
                }),
                // Wire order puts the light sibling first; the heavy-subtree
                // sibling must still bubble above it under the memory sort.
                resourceProcess({
                  pid: 101,
                  parentPid: 100,
                  rootPid: 100,
                  name: "alpha",
                  command: "alpha",
                  cpuPercent: 8,
                  rssBytes: 10 * 1024 * 1024,
                }),
                // Small on its own, but carries a heavy grandchild: subtree
                // totals (21% / 205 MB) dominate alpha's (8% / 10 MB).
                resourceProcess({
                  pid: 102,
                  parentPid: 100,
                  rootPid: 100,
                  name: "beta",
                  command: "beta",
                  cpuPercent: 1,
                  rssBytes: 5 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 103,
                  parentPid: 102,
                  rootPid: 100,
                  name: "gamma",
                  command: "gamma",
                  cpuPercent: 20,
                  rssBytes: 200 * 1024 * 1024,
                }),
                resourceProcess({
                  pid: 104,
                  parentPid: 100,
                  rootPid: 100,
                  name: "unavailable",
                  command: "unavailable",
                  cpuPercent: 30,
                  rssBytes: null,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Memory" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    const expectBefore = (firstText: string, secondText: string) => {
      const first = screen.getByText(firstText);
      const second = screen.getByText(secondText);
      expect(
        first.compareDocumentPosition(second) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    };

    // Memory sort: beta's 205 MB subtree outranks alpha's 10 MB.
    expectBefore("beta (1 sub-process)", "alpha");
    expectBefore("alpha", "unavailable");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expectBefore("alpha", "beta (1 sub-process)");

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Tab order" }));
    // Tab order has no process meaning: fall back to the host's wire order.
    expectBefore("alpha", "beta (1 sub-process)");
  });

  it("uses bounded Chromium labels for display, search, name sort, accessibility, and safe fallback", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              rootPids: [99],
              processCount: 6,
              processes: [
                resourceProcess({
                  pid: 99,
                  rootPid: 99,
                  name: "owner-root",
                  command: "owner-root",
                }),
                resourceProcess({
                  pid: 100,
                  parentPid: 99,
                  rootPid: 99,
                  name: "chrome",
                  command: "renderer-command-should-not-win",
                  descriptor: {
                    family: "chromium",
                    runtime: "sessions",
                    role: "browser",
                  },
                }),
                resourceProcess({
                  pid: 103,
                  parentPid: 99,
                  rootPid: 99,
                  name: "chrome",
                  command: "renderer-command-should-not-win",
                  descriptor: {
                    family: "chromium",
                    runtime: "sessions",
                    role: "renderer",
                  },
                }),
                resourceProcess({
                  pid: 101,
                  parentPid: 99,
                  rootPid: 99,
                  name: "chrome",
                  command: "second-renderer-command-should-not-win",
                  descriptor: {
                    family: "chromium",
                    runtime: "sessions",
                    role: "renderer",
                  },
                }),
                resourceProcess({
                  pid: 104,
                  parentPid: 101,
                  rootPid: 99,
                  name: "chrome",
                  command: "renderer-child-command-should-not-win",
                  descriptor: {
                    family: "chromium",
                    runtime: "sessions",
                    role: "utility",
                  },
                }),
                resourceProcess({
                  pid: 102,
                  parentPid: 99,
                  rootPid: 99,
                  name: "worker",
                  command: "/opt/provider/worker --serve",
                  descriptor: null,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    // A descriptor wins over both executable name and command, while a row
    // without one retains the bounded command fallback.
    expect(screen.getByText("Browser sessions")).not.toBeNull();
    expect(screen.getByText("Browser page")).not.toBeNull();
    expect(screen.getByText("Browser page (1 sub-process)")).not.toBeNull();
    expect(screen.getByText("/opt/provider/worker --serve")).not.toBeNull();
    expect(screen.queryByText("renderer-command-should-not-win")).toBeNull();

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "Browser page" } },
    );
    expect(screen.getAllByText(/Browser page/)).toHaveLength(2);

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      { target: { value: "" } },
    );
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    const sessions = screen.getByText("Browser sessions");
    const pages = screen.getAllByText(/Browser page/);
    expect(
      pages[0]?.compareDocumentPosition(sessions) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      pages[0]?.compareDocumentPosition(pages[1] as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    expect(
      screen.getByRole("button", {
        name: "Expand sub-processes of Browser page, PID 101",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Kill Browser page, PID 101" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Kill Browser page, PID 103" }),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    expect(
      screen.getByRole("button", {
        name: "Select Browser sessions, PID 100",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Select Browser page, PID 101" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Select Browser page, PID 103" }),
    ).not.toBeNull();
  });

  it("sorts the desktop process groups by the selected option", async () => {
    const stub = installStubFactory();
    Reflect.set(globalThis, "runnerHost", {
      platform: {
        diagnostics: {
          getMetrics: vi.fn().mockResolvedValue({
            appMetrics: [
              {
                pid: 10,
                type: "Browser",
                cpu: { cpuSharePercent: 0.5 },
                memory: { workingSetSize: 100 * 1024 },
              },
              {
                pid: 11,
                type: "Tab",
                cpu: { cpuSharePercent: 2 },
                memory: { workingSetSize: 300 * 1024 },
              },
              {
                pid: 12,
                type: "GPU",
                cpu: { cpuSharePercent: 1 },
                memory: { workingSetSize: 200 * 1024 },
              },
            ],
          }),
        },
      },
    });
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const renderer = await screen.findByText("Renderer");
    const main = screen.getByText("Main");

    // Tab order has no process-group meaning, so the fixed Main-first order is
    // kept when the popover opens.
    expect(
      main.compareDocumentPosition(renderer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Memory" }));
    expect(
      screen
        .getByText("Renderer")
        .compareDocumentPosition(screen.getByText("Main")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(
      screen
        .getByText("Main")
        .compareDocumentPosition(screen.getByText("Renderer")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      {
        target: { value: "TRAYCER MAIN" },
      },
    );
    expect(screen.getByText("Main")).not.toBeNull();
    expect(screen.queryByText("Renderer")).toBeNull();

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search resources" }),
      {
        target: { value: "traycer other" },
      },
    );
    expect(screen.getByText("Other")).not.toBeNull();
    expect(screen.queryByText("Main")).toBeNull();
  });

  it("pins an expanded owner row beneath its sticky section header", () => {
    const stub = installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    // Layout engines, not jsdom, validate scroll positioning; this verifies the
    // structural sticky container and its measured section-header offset.
    const ownerRow = screen.getByText("Terminal Alpha").closest(".sticky");
    expect(ownerRow).not.toBeNull();
    expect(ownerRow?.className).toContain("bg-popover");
    expect(ownerRow?.getAttribute("style")).toContain("top: 0px");
  });

  it("shows idle terminals even when they have no subprocesses", () => {
    const stub = installStubFactory();

    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: appCountOnly(16),
          owners: [
            owner({}),
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "term-idle",
              },
              rootPids: [900],
              harnessId: null,
              activeProcessName: "idle-shell",
              processCount: 1,
              cpuPercent: 77,
              rssBytes: 900 * 1024 * 1024,
              // A bare shell with nothing running under it is still a terminal
              // session and must remain visible in the compact default view.
              processes: [
                resourceProcess({
                  pid: 900,
                  parentPid: null,
                  rootPid: 900,
                  name: "zsh",
                  command: "/usr/bin/idle-zsh",
                  cpuPercent: 0,
                  rssBytes: 4 * 1024 * 1024,
                }),
              ],
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    expect(screen.getByText("idle-shell")).not.toBeNull();
    expect(screen.queryByText("/usr/bin/idle-zsh")).toBeNull();
    expect(screen.getAllByText("5.6%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1000 MB").length).toBeGreaterThan(0);
  });

  it("keeps the resources panel open when clicking inside it to dismiss the sort menu", async () => {
    const stub = installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          owners: [owner({})],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(await screen.findByText("Traycer Host")).not.toBeNull();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      },
    );
    expect(screen.getByRole("menuitemradio", { name: "CPU" })).not.toBeNull();

    fireEvent.pointerDown(screen.getByText("Traycer Host"), {
      button: 0,
      pointerType: "mouse",
    });
    fireEvent.mouseDown(screen.getByText("Traycer Host"), { button: 0 });
    fireEvent.pointerUp(screen.getByText("Traycer Host"), {
      button: 0,
      pointerType: "mouse",
    });
    fireEvent.click(screen.getByText("Traycer Host"));

    expect(screen.queryByRole("menuitemradio", { name: "CPU" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Resources" })).not.toBeNull();
    expect(screen.getByText("Traycer Host")).not.toBeNull();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      },
    );
    expect(screen.getByRole("menuitemradio", { name: "CPU" })).not.toBeNull();

    await dismissResourcesFromOutside();
    expect(screen.queryByRole("menuitemradio", { name: "CPU" })).toBeNull();
  });

  it("keeps the resources panel open when selecting a sort option", async () => {
    const stub = installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          owners: [owner({})],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(await screen.findByText("Traycer Host")).not.toBeNull();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort resource rows" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" },
    );
    const cpuItem = screen.getByRole("menuitemradio", { name: "CPU" });

    // Choosing a sort option closes the menu but must leave the Resources
    // dialog (and its tray content) intact, and apply the selected sort.
    fireEvent.click(cpuItem);

    expect(screen.queryByRole("menuitemradio", { name: "CPU" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Resources" })).not.toBeNull();
    expect(screen.getByText("Traycer Host")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Sort resource rows" }).textContent,
    ).toContain("CPU");
  });

  it("stays open when focus moves to newly loaded content outside the panel", async () => {
    const stub = installStubFactory();
    const outside = document.createElement("input");
    document.body.appendChild(outside);

    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(
        projection({
          app: app(),
          owners: [owner({})],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    expect(await screen.findByText("Traycer Host")).not.toBeNull();

    // A task finishing load autofocuses its content: focus lands on an element
    // outside the popover, which Radix reports as a focus-outside dismissal.
    act(() => {
      outside.focus();
      fireEvent.focusIn(outside);
    });

    expect(screen.getByRole("dialog", { name: "Resources" })).not.toBeNull();
    expect(screen.getByText("Traycer Host")).not.toBeNull();

    outside.remove();
  });

  // A managed command reads as the shell it is, never as the
  // umbrella term, and its noun follows the monitor flag the same way the
  // chat's Shells list names the very same shell.
  function managedCommandOwner(
    monitoring: boolean,
    description: string,
  ): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "managed-command",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "cmd-1",
      },
      activeProcessName: "node",
      managedCommand: {
        commandId: "cmd-1",
        monitoring,
        description,
        createdByAgentId: "chat-1",
      },
    });
  }

  /**
   * A shell renders behind its creator's chevron, and `chat-1` has no owner row
   * of its own in these projections - so the one collapsed row standing above
   * the shell is its Synthetic Agent Row.
   */
  function openPopoverAndExpandCreator(): void {
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Expand process tree" })[0],
    );
  }

  it("names a monitoring owner row Monitor, by its description", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [managedCommandOwner(true, "deploy watcher")],
        }),
      );
    });

    openPopoverAndExpandCreator();
    expect(screen.getByText("Monitor · deploy watcher")).not.toBeNull();
  });

  it("names a quiet owner row by the noun a shell that isn't watching gets", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [managedCommandOwner(false, "run migrations")],
        }),
      );
    });

    openPopoverAndExpandCreator();
    expect(screen.getByText("Shell · run migrations")).not.toBeNull();
  });

  it("spends the managed-command subtitle on what is running, not the noun again", () => {
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [managedCommandOwner(true, "deploy watcher")],
        }),
      );
    });

    openPopoverAndExpandCreator();
    expect(screen.getByText("node")).not.toBeNull();
  });
});

describe("ResourceMonitorPopover · CPU as a share of the machine", () => {
  function openWith(over: Partial<ResourcesProjectionPayload>): void {
    const stub = installStubFactory();
    render(
      <TooltipProvider delayDuration={0}>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );
    act(() => {
      stub.emit().onSnapshot(projection(over));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
  }

  /** A shell with a child, so its row can expand to a Self and a Tree line. */
  function ownerWithChild(cpuPercent: number): OwnerResourceSnapshotWireV15 {
    return owner({
      cpuPercent,
      processCount: 2,
      processes: [
        resourceProcess({
          pid: 100,
          rootPid: 100,
          name: "zsh",
          command: "/bin/zsh",
          cpuPercent,
          rssBytes: 40 * 1024 * 1024,
        }),
        resourceProcess({
          pid: 101,
          parentPid: 100,
          rootPid: 100,
          name: "sleep",
          command: "sleep 60",
          cpuPercent: 0,
          rssBytes: 1024 * 1024,
        }),
      ],
    });
  }

  /** The headline CPU block's hover: the one place its detail is carried. */
  async function headlineCpuTooltip(): Promise<string> {
    const label = screen
      .getAllByText("CPU")
      .find((node) => node.parentElement?.getAttribute("tabindex") === "0");
    if (label === undefined || label.parentElement === null) {
      throw new Error("Expected the headline CPU block");
    }
    fireEvent.focus(label.parentElement);
    const tooltip = (await screen.findByRole("tooltip")).textContent;
    return tooltip;
  }

  function ownerRowButton(): HTMLElement {
    const row = screen.getByText("Terminal Alpha").closest("button");
    if (row === null) throw new Error("Expected owner row button");
    return row;
  }

  it("reads one busy core as 6.3% in the headline, names the cores on hover, and leaves the RAM share alone", async () => {
    openWith({
      app: app(),
      hostTree: hostTree({ cpuPercent: 100, rssBytes: 512 * 1024 * 1024 }),
    });

    expect(screen.getByText("6.3%")).not.toBeNull();
    expect(await headlineCpuTooltip()).toContain("1.0 of 16 cores");
    // 512 MiB of the fixture's 2 GiB, the same way it was before CPU moved.
    expect(screen.getByText("25%")).not.toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "25",
    );
  });

  it("keeps the RAM share's own precision beside a CPU share with the finer tier", () => {
    // 20 MiB of the fixture's 2 GiB is 0.977%: the RAM share keeps one decimal
    // ("1.0%"), where the CPU formatter's sub-1% tier would print "0.98%".
    openWith({
      app: app(),
      hostTree: hostTree({ cpuPercent: 100, rssBytes: 20 * 1024 * 1024 }),
    });

    expect(screen.getByText("6.3%")).not.toBeNull();
    expect(screen.getByText("1.0%")).not.toBeNull();
    expect(screen.queryByText("0.98%")).toBeNull();
  });

  it("prints a 0.05-core process row as 0.31% of 16 processors, and its Self and Tree lines name the cores", async () => {
    openWith({ app: appCountOnly(16), owners: [ownerWithChild(5)] });

    expect(ownerRowButton().textContent).toContain("0.31%");
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );
    expect(ownerRowButton().textContent).toContain("0.31%");

    const metrics = ownerRowButton().querySelector(
      '[data-slot="tooltip-trigger"]',
    );
    if (metrics === null) throw new Error("Expected owner metric tooltip");
    fireEvent.pointerMove(metrics);
    expect(
      await screen.findAllByText(
        /Self: 0\.31% CPU \(0\.1 of 16 cores\) · 40\.0 MB memory/,
      ),
    ).not.toHaveLength(0);
    expect(
      await screen.findAllByText(/Tree: 0\.31% CPU \(0\.1 of 16 cores\)/),
    ).not.toHaveLength(0);
  });

  it("names the cores behind a row's share on hover", async () => {
    openWith({ app: appCountOnly(16), owners: [ownerWithChild(100)] });

    const cell = within(ownerRowButton()).getByText("6.3%");
    fireEvent.pointerMove(cell);

    // One tooltip, the row's Self and Tree lines: the CPU cell does not open
    // a second, cores-only tooltip of its own on top of it.
    const tooltips = await screen.findAllByRole("tooltip");
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0]?.textContent).toMatch(
      /Self: 6\.3% CPU \(1\.0 of 16 cores\)/,
    );
    expect(tooltips[0]?.textContent).toMatch(
      /Tree: 6\.3% CPU \(1\.0 of 16 cores\)/,
    );
  });

  it("names the cores behind the share on a row with no children to expand", async () => {
    // A single-process row has no Self and Tree tooltip: its CPU cell carries
    // the cores figure itself.
    openWith({
      app: appCountOnly(16),
      owners: [
        owner({
          cpuPercent: 100,
          processCount: 1,
          processes: [
            resourceProcess({
              pid: 100,
              rootPid: 100,
              name: "zsh",
              command: "/bin/zsh",
              cpuPercent: 100,
              rssBytes: 40 * 1024 * 1024,
            }),
          ],
        }),
      ],
    });

    fireEvent.pointerMove(within(ownerRowButton()).getByText("6.3%"));

    expect(await screen.findAllByText(/1\.0 of 16 cores/)).not.toHaveLength(0);
  });

  it("adds Electron's native desktop share to the host share", async () => {
    installDesktopMetricsBridge(() =>
      Promise.resolve({
        appMetrics: [
          desktopMetric({
            type: "Browser",
            cpu: { cpuSharePercent: 6.25 },
          }),
        ],
      }),
    );
    openWith({
      app: appCountOnly(16),
      hostTree: hostTree({ cpuPercent: 100, rssBytes: 512 * 1024 * 1024 }),
      owners: [ownerWithChild(100)],
    });

    expect(await screen.findByText("Traycer Desktop")).not.toBeNull();
    // Host 100 per-core points are 6.25%; Electron's native 6.25% share adds
    // directly, while the detail converts it back to one core for the label.
    expect(screen.getByText("13%")).not.toBeNull();
    expect(await headlineCpuTooltip()).toContain("2.0 of 16 cores");
    const desktopHeader =
      screen.getByText("Traycer Desktop").parentElement?.parentElement;
    const desktopMain = screen.getByText("Main").parentElement?.parentElement;
    if (desktopHeader === null || desktopHeader === undefined) {
      throw new Error("Expected the desktop heading row");
    }
    if (desktopMain === null || desktopMain === undefined) {
      throw new Error("Expected the desktop Main row");
    }
    // Both desktop rows retain Electron's native share; the host row is
    // independently divided by its 16 processors.
    expect(desktopHeader.textContent).toContain("6.3%");
    expect(desktopMain.textContent).toContain("6.3%");
    expect(ownerRowButton().textContent).toContain("6.3%");
  });

  describe("a host that sends no processor count", () => {
    const NO_COUNT_SENTENCE =
      "This host doesn't report how many processors it has, so there is no total to take a CPU share of.";

    it("shows a dash and says why in the headline, with the other readings intact", async () => {
      openWith({
        app: { ...app(), hostCpuCount: undefined },
        hostTree: hostTree({ cpuPercent: 100, rssBytes: 512 * 1024 * 1024 }),
      });

      expect(await headlineCpuTooltip()).toContain(NO_COUNT_SENTENCE);
      expect(screen.queryByText("100%")).toBeNull();
      expect(screen.queryByText("6.3%")).toBeNull();
      // The RAM share does not depend on the count.
      expect(screen.getByText("25%")).not.toBeNull();
    });

    it("shows a dash on a process row instead of the per-core figure", () => {
      openWith({
        app: appCountOnly(undefined),
        owners: [ownerWithChild(100)],
      });

      const row = ownerRowButton();
      expect(row.textContent).toContain("—");
      expect(row.textContent).not.toContain("100");
      expect(row.textContent).not.toContain("%");
    });

    it("explains the missing host count in a parent row's CPU tooltip", async () => {
      openWith({
        app: appCountOnly(undefined),
        owners: [ownerWithChild(100)],
      });

      const cpuDash = within(ownerRowButton()).getByText("—");
      fireEvent.pointerMove(cpuDash);

      const tooltips = await screen.findAllByRole("tooltip");
      expect(tooltips).toHaveLength(1);
      const tooltip = tooltips[0]?.textContent ?? "";
      expect(tooltip).toContain(NO_COUNT_SENTENCE);
      expect(tooltip).toMatch(/Self: —\s+CPU/);
      expect(tooltip).toMatch(/Tree: —\s+CPU/);
    });

    it("keeps Electron's native share visible when the host count is missing", async () => {
      installDesktopMetricsBridge(() =>
        Promise.resolve({
          appMetrics: [desktopMetric({ cpu: { cpuSharePercent: 6.25 } })],
        }),
      );
      openWith({
        app: { ...app(), hostCpuCount: undefined },
        hostTree: hostTree({ cpuPercent: 100 }),
        owners: [ownerWithChild(100)],
      });

      await screen.findByText("Traycer Desktop");
      const headlineLabel = screen
        .getAllByText("CPU")
        .find((node) => node.parentElement?.getAttribute("tabindex") === "0");
      if (
        headlineLabel?.parentElement === null ||
        headlineLabel === undefined
      ) {
        throw new Error("Expected the headline CPU block");
      }
      fireEvent.focus(headlineLabel.parentElement);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        NO_COUNT_SENTENCE,
      );
      expect(screen.queryByText("100%")).toBeNull();
      const hostRow = ownerRowButton();
      expect(hostRow.textContent).toContain("—");
      expect(hostRow.textContent).not.toContain("%");
      fireEvent.blur(headlineLabel.parentElement);

      const desktopHeader =
        screen.getByText("Traycer Desktop").parentElement?.parentElement;
      if (desktopHeader === null || desktopHeader === undefined) {
        throw new Error("Expected the desktop heading row");
      }
      const desktopCpu = within(desktopHeader).getByText("6.3%");
      expect(desktopHeader.textContent).toContain("6.3%");

      fireEvent.pointerMove(desktopCpu);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "Core count unavailable.",
      );
    });
  });
});

/**
 * Shells nest under their creator (the agent whose tool call made
 * them), uniformly for a chat whose program is still running and for one whose
 * is not - the latter gets a Synthetic Agent Row standing in for it. What these
 * pin is the panel's arithmetic invariant across the new level ("collapsed =
 * whole subtree, expanded = self only, visible lines sum to the truth"), the
 * flat fallback for a creator this client cannot name, and the shell row's
 * click now reaching its Output Window instead of dying.
 *
 * `chat-1` is the canvas mock's only agent node, named "Agent Chat".
 */
describe("ResourceMonitorPopover · shells nested under their creator", () => {
  const MiB = 1024 * 1024;

  function chatOwner(): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "chat",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "chat-1",
      },
      harnessId: "claude",
      activeProcessName: "claude",
      rootPids: [200],
      processCount: 1,
      cpuPercent: 4,
      rssBytes: 20 * MiB,
      processes: [
        resourceProcess({
          pid: 200,
          rootPid: 200,
          name: "claude",
          command: "claude",
          cpuPercent: 4,
          rssBytes: 20 * MiB,
        }),
      ],
    });
  }

  function shellOwner(args: {
    readonly commandId: string;
    readonly createdByAgentId: string;
    readonly description: string;
    readonly pid: number;
    readonly cpuPercent: number;
    readonly rssBytes: number;
  }): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "managed-command",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: args.commandId,
      },
      harnessId: null,
      activeProcessName: "bash",
      rootPids: [args.pid],
      processCount: 1,
      cpuPercent: args.cpuPercent,
      rssBytes: args.rssBytes,
      processes: [
        resourceProcess({
          pid: args.pid,
          rootPid: args.pid,
          name: "bash",
          command: "bash deploy.sh",
          cpuPercent: args.cpuPercent,
          rssBytes: args.rssBytes,
        }),
      ],
      managedCommand: {
        commandId: args.commandId,
        monitoring: true,
        description: args.description,
        createdByAgentId: args.createdByAgentId,
      },
    });
  }

  function deployWatcher(
    createdByAgentId: string,
  ): OwnerResourceSnapshotWireV15 {
    return shellOwner({
      commandId: "cmd-1",
      createdByAgentId,
      description: "deploy watcher",
      pid: 300,
      cpuPercent: 6,
      rssBytes: 30 * MiB,
    });
  }

  function emitOwners(owners: readonly OwnerResourceSnapshotWireV15[]): {
    readonly emit: () => ResourcesStreamCallbacks;
  } {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      // One processor: a share equals the per-core number the owners carry, so
      // these grouping assertions stay about sums, not about the division.
      stub
        .emit()
        .onSnapshot(projection({ app: appCountOnly(1), owners: [...owners] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    return stub;
  }

  function rowButton(label: string): HTMLElement {
    const row = screen.getByText(label).closest("button");
    if (row === null) throw new Error(`Expected a row button for ${label}`);
    return row;
  }

  it("tucks a running chat's shell behind that chat's own chevron", () => {
    emitOwners([chatOwner(), deployWatcher("chat-1")]);

    // Collapsed: the chat states the whole subtree it now covers - its own
    // process plus the shell's - and the shell has no line of its own.
    const chatRow = rowButton("Agent Chat");
    expect(chatRow.textContent).toContain("10%");
    expect(chatRow.textContent).toContain("50.0 MB");
    expect(screen.queryByText("Monitor · deploy watcher")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    // Expanded: the chat drops to its own usage and the shell carries its own.
    expect(rowButton("Agent Chat").textContent).toContain("4.0%");
    expect(rowButton("Agent Chat").textContent).toContain("20.0 MB");
    const shellRow = rowButton("Monitor · deploy watcher");
    expect(shellRow.textContent).toContain("6.0%");
    expect(shellRow.textContent).toContain("30.0 MB");
  });

  it("stands a Synthetic Agent Row in for a creator whose program is not running", () => {
    emitOwners([deployWatcher("chat-1")]);

    // The agent is named and reports its shells' combined usage, but owns no
    // process - so there is nothing to kill on it.
    const syntheticRow = rowButton("Agent Chat");
    expect(syntheticRow.textContent).toContain("6.0%");
    expect(syntheticRow.textContent).toContain("30.0 MB");
    expect(
      screen.queryByRole("button", { name: "Kill Agent Chat" }),
    ).toBeNull();
    expect(screen.queryByText("Monitor · deploy watcher")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    // Expanded it reports nothing of its own; every number on screen is the
    // shell's.
    const expanded = rowButton("Agent Chat");
    expect(expanded.textContent).not.toContain("%");
    expect(rowButton("Monitor · deploy watcher").textContent).toContain("6.0%");
  });

  it("offers no action - stop or kill - on a Synthetic Agent Row", () => {
    // `rootPids: []` on the synthetic row: `ownerSnapshotActionTarget` checks
    // that BEFORE the terminal-kind branch, so a Synthetic Agent Row standing
    // in for a `chat` owner never returns a Stop target either - there is no
    // session for `terminal.kill` to end.
    emitOwners([deployWatcher("chat-1")]);
    expect(
      screen.queryByRole("button", { name: "Kill Agent Chat" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Stop Agent Chat" }),
    ).toBeNull();
  });

  it("drops the Synthetic Agent Row once its last shell exits", () => {
    const stub = emitOwners([deployWatcher("chat-1")]);
    expect(screen.getByText("Agent Chat")).not.toBeNull();

    act(() => {
      stub.emit().onUpdate(projection({ owners: [] }));
    });

    expect(screen.queryByText("Agent Chat")).toBeNull();
  });

  it("offers no kill checkbox on a Synthetic Agent Row in selection mode", () => {
    emitOwners([deployWatcher("chat-1")]);
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );

    expect(
      screen.queryByRole("checkbox", { name: "Select Agent Chat" }),
    ).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Select Monitor · deploy watcher" }),
    ).not.toBeNull();
  });

  it("leaves a shell flat at the task level when its creator cannot be named", () => {
    emitOwners([deployWatcher("chat-gone")]);

    expect(rowButton("Monitor · deploy watcher").textContent).toContain("6.0%");
    expect(screen.queryByText("Agent Chat")).toBeNull();
  });

  it("reveals a nested shell that the search matches", () => {
    emitOwners([deployWatcher("chat-1")]);
    expect(screen.queryByText("Monitor · deploy watcher")).toBeNull();

    fireEvent.change(screen.getByLabelText("Search resources"), {
      target: { value: "deploy" },
    });

    expect(screen.getByText("Monitor · deploy watcher")).not.toBeNull();
  });

  it("opens the shell's Output Window when its row is clicked", () => {
    routerMock.pathname = "/epics/epic-1/tab-1";
    emitOwners([deployWatcher("chat-1")]);
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    fireEvent.click(rowButton("Monitor · deploy watcher"));

    const intent = tabNavigationMock.resourceEpicTabIntent.mock.calls[0][0];
    expect(intent.epicId).toBe("epic-1");
    expect(intent.tabId).toBeNull();
    const preparation = intent.preparation;
    if (!isRecord(preparation)) throw new Error("Expected a preparation");
    expect(preparation.kind).toBe("open-tile");
    // The tile is a pure pointer: the command id IS its content id, which is
    // what makes a second click focus the window instead of opening another.
    const node = preparation.node;
    if (!isRecord(node)) throw new Error("Expected an open-tile node");
    expect(node.id).toBe("cmd-1");
    expect(node.type).toBe("managed-command-output");
    expect(node.hostId).toBe("host-1");
    expect(tabNavigationMock.activateTabIntent).toHaveBeenCalledTimes(1);
  });

  it("tucks a TUI agent's shell behind that agent's row the same way", () => {
    // The nesting rule is uniform across creator kinds: a shell made by an
    // agent running in a terminal tab folds under that agent, not just chats.
    emitOwners([
      owner({
        owner: {
          kind: "terminal-agent",
          hostId: "host-1",
          epicId: "epic-1",
          ownerId: "tui-1",
        },
        harnessId: "codex",
        activeProcessName: "codex",
        rootPids: [400],
        processCount: 1,
        cpuPercent: 2,
        rssBytes: 10 * MiB,
        processes: [
          resourceProcess({
            pid: 400,
            rootPid: 400,
            name: "codex",
            command: "codex",
            cpuPercent: 2,
            rssBytes: 10 * MiB,
          }),
        ],
      }),
      shellOwner({
        commandId: "cmd-2",
        createdByAgentId: "tui-1",
        description: "test loop",
        pid: 401,
        cpuPercent: 3,
        rssBytes: 5 * MiB,
      }),
    ]);

    const agentRow = rowButton("Agent (Terminal)");
    expect(agentRow.textContent).toContain("5.0%");
    expect(agentRow.textContent).toContain("15.0 MB");
    expect(screen.queryByText("Monitor · test loop")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    expect(rowButton("Monitor · test loop").textContent).toContain("3.0%");
  });

  it("lets Select all reap only rows on screen, never collapsed shells", () => {
    emitOwners([chatOwner(), deployWatcher("chat-1")]);

    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    // The shell is tucked behind the collapsed chat: killing it from here
    // would reap a process the user never saw a row for. Selecting the one
    // visible row must also satisfy the toggle, not leave it stuck.
    expect(
      screen.getByRole("button", { name: "Kill 1 selected" }),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Deselect all" })).not.toBeNull();

    // Expanded, the shell is on screen and Select all reaches it.
    fireEvent.click(screen.getByRole("button", { name: "Cancel selection" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    // One chat and one shell: two rows, two different verbs. "item", not
    // "shell": a terminal owner stops too now, so the stop half of a mixed
    // selection is not always a shell.
    expect(
      screen.getByRole("button", { name: "Stop 1 item, kill 1 process" }),
    ).not.toBeNull();
  });
});

/**
 * A shell is SUPERVISED, so the monitor must not signal it the way it signals
 * an ordinary process tree: `resources.kill` would land as `exited (signal
 * SIGTERM)`, which reads as a crash, lights the chat's attention badge, and
 * gets the agent to start the shell the human just asked it to stop. The shell
 * row therefore carries the supervisor's Stop - the same button the Shells
 * surfaces use - while everything underneath it keeps the raw kill, because
 * killing one pid out of a shell's tree really is process-level intent.
 */
describe("ResourceMonitorPopover · stopping a shell rather than killing it", () => {
  const MiB = 1024 * 1024;

  function shellOwner(
    processes: readonly ResourceProcessSnapshotWireV15[],
  ): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "managed-command",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "cmd-1",
      },
      harnessId: null,
      activeProcessName: "bash",
      rootPids: [300],
      processCount: processes.length,
      cpuPercent: 6,
      rssBytes: 30 * MiB,
      processes: [...processes],
      managedCommand: {
        commandId: "cmd-1",
        monitoring: true,
        description: "deploy watcher",
        createdByAgentId: "chat-1",
      },
    });
  }

  function bash(): ResourceProcessSnapshotWireV15 {
    return resourceProcess({
      pid: 300,
      rootPid: 300,
      name: "bash",
      command: "bash deploy.sh",
      cpuPercent: 6,
      rssBytes: 30 * MiB,
    });
  }

  function chatOwner(): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "chat",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "chat-1",
      },
      harnessId: "claude",
      activeProcessName: "claude",
      rootPids: [200],
      processCount: 1,
      cpuPercent: 4,
      rssBytes: 20 * MiB,
      processes: [
        resourceProcess({
          pid: 200,
          rootPid: 200,
          name: "claude",
          command: "claude",
          cpuPercent: 4,
          rssBytes: 20 * MiB,
        }),
      ],
    });
  }

  function openWith(owners: readonly OwnerResourceSnapshotWireV15[]): void {
    const stub = installStubFactory();
    renderPopover();
    act(() => {
      stub.emit().onSnapshot(projection({ owners: [...owners] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
  }

  /** Reveals the shell tucked behind its creator's chevron. */
  function expandCreator(): void {
    fireEvent.click(
      screen.getAllByRole("button", { name: "Expand process tree" })[0],
    );
  }

  it("offers Stop, not Kill, on a shell row", () => {
    openWith([chatOwner(), shellOwner([bash()])]);
    expandCreator();

    expect(
      screen.queryByRole("button", { name: "Kill Monitor · deploy watcher" }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Stop Monitor · deploy watcher" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Confirm stop Monitor · deploy watcher",
      }),
    );

    expect(managedCommandStopMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      epicId: "epic-1",
      commandId: "cmd-1",
      chat: null,
    });
    expect(resourcesKillMock.mutate).not.toHaveBeenCalled();
  });

  it("keeps the raw kill on one process nested under a shell", () => {
    openWith([
      chatOwner(),
      shellOwner([
        bash(),
        resourceProcess({
          pid: 301,
          parentPid: 300,
          rootPid: 300,
          name: "npm",
          command: "npm run deploy",
          cpuPercent: 1,
          rssBytes: 4 * MiB,
        }),
      ]),
    ]);
    expandCreator();
    // The creator's chevron now reads "Collapse", so the only "Expand" left is
    // the shell's own - the process tree the raw kill has to stay reachable in.
    fireEvent.click(
      screen.getByRole("button", { name: "Expand process tree" }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Kill npm run deploy" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm kill npm run deploy" }),
    );

    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      pids: [301],
    });
    expect(managedCommandStopMock.mutate).not.toHaveBeenCalled();
  });

  function terminalAgentOwner(): OwnerResourceSnapshotWireV15 {
    return owner({
      owner: {
        kind: "terminal-agent",
        hostId: "host-1",
        epicId: "epic-1",
        ownerId: "agent-session-1",
      },
      harnessId: "claude",
      activeProcessName: "claude",
      rootPids: [400],
      processCount: 1,
      cpuPercent: 2,
      rssBytes: 10 * MiB,
      processes: [
        resourceProcess({
          pid: 400,
          rootPid: 400,
          name: "claude",
          command: "claude",
          cpuPercent: 2,
          rssBytes: 10 * MiB,
        }),
      ],
    });
  }

  it("routes a terminal-agent owner row's action through terminal.kill, not resources.kill", () => {
    // The acceptance case: `ownerSnapshotActionTarget` routes
    // BOTH terminal kinds (`terminal`, `terminal-agent`) to `stopAgent`, keyed
    // by the SESSION id (`ResourceOwnerRef.ownerId`), not the pids.
    openWith([terminalAgentOwner()]);
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop 1 selected" }));

    expect(stopTerminalOwnerMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      sessionId: "agent-session-1",
    });
    expect(resourcesKillMock.mutate).not.toHaveBeenCalled();
  });

  it("still kills a chat owner row on its pids - the route did not move for non-terminal owners", () => {
    openWith([chatOwner()]);
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Kill 1 selected" }));

    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      pids: [200],
    });
    expect(stopTerminalOwnerMock.mutate).not.toHaveBeenCalled();
  });

  it("stops the shells and kills the processes in one mixed selection", () => {
    openWith([chatOwner(), shellOwner([bash()])]);
    expandCreator();
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    fireEvent.click(
      screen.getByRole("button", { name: "Stop 1 item, kill 1 process" }),
    );

    expect(managedCommandStopMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      epicId: "epic-1",
      commandId: "cmd-1",
      chat: null,
    });
    // The shell's pids are NOT folded into the kill: the chat's are the only
    // ones signalled.
    expect(resourcesKillMock.mutate).toHaveBeenCalledTimes(1);
    expect(resourcesKillMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      pids: [200],
    });
  });

  it("names only the stop verb when the selection is shells alone", () => {
    openWith([shellOwner([bash()])]);
    expandCreator();
    fireEvent.click(
      screen.getByRole("button", { name: "Select processes to kill" }),
    );
    // The Synthetic Agent Row standing in for the chat owns no process, so the
    // shell is the only selectable row here.
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    fireEvent.click(screen.getByRole("button", { name: "Stop 1 selected" }));

    expect(managedCommandStopMock.mutate).toHaveBeenCalledWith({
      hostId: "host-1",
      epicId: "epic-1",
      commandId: "cmd-1",
      chat: null,
    });
    expect(resourcesKillMock.mutate).not.toHaveBeenCalled();
  });
});

describe("ResourceMonitorPopover · host picker", () => {
  it("keeps listed hosts available and retries a partially failed directory", () => {
    const retryLists = vi.fn();
    hostScopeMock.scope = watchingSecondHostScope({
      listsFailed: true,
      retryLists,
    });
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(screen.getByTestId("settings-host-switcher"));

    expect(
      screen.getByTestId("settings-host-switcher-option-host-a"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("settings-host-switcher-partial-failure").textContent,
    ).toContain("Some hosts may be missing");
    fireEvent.click(screen.getByTestId("settings-host-switcher-retry-lists"));
    expect(retryLists).toHaveBeenCalledOnce();
  });

  it("hides the picker when there is only one host to pick", () => {
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.queryByTestId("resource-monitor-host-picker-row")).toBeNull();
  });

  it("heads the panel with the picker once a second host exists", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.getByTestId("resource-monitor-host-picker-row"),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Settings host: host-b" }).textContent,
    ).toBe("host-b Computer");
    fireEvent.click(
      screen.getByRole("button", { name: "Settings host: host-b" }),
    );
    expect(
      screen.getByRole("option", {
        name: "the host Personal · Remote computer",
      }),
    ).not.toBeNull();
  });

  it("keeps the panel open while the picker's portalled list is used", () => {
    const setHostId = vi.fn();
    hostScopeMock.scope = watchingSecondHostScope({ setHostId });
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByTestId("settings-host-switcher-option-host-a"));

    expect(setHostId).toHaveBeenCalledWith("host-a");
    // The list portals outside this popover, so without the host-switcher
    // exemption in `onInteractOutside` the click that picks a host would also
    // dismiss the surface the pick was meant to re-scope.
    expect(
      screen.getByTestId("resource-monitor-host-picker-row"),
    ).not.toBeNull();
  });

  it("'Manage hosts…' opens the Overview on Updates, not the retired Status tab", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(screen.getByTestId("settings-host-switcher-manage"));

    expect(systemTabModalMock.openSettings).toHaveBeenCalledWith({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: null,
    });
  });

  it("routes an Other-root kill to the watched computer when another computer serves the app", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    streamVersionMock.version = { major: 1, minor: 2 };
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub
        .emit()
        .onSnapshot(
          projection({ app: app(), hostTree: hostTree({}), other: other({}) }),
        );
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Expand other processes" }),
    );
    fireEvent.click(screen.getAllByRole("button", { name: /^Kill / })[0]);
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Confirm kill / })[0],
    );

    expect(resourcesKillMock.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-b" }),
    );
  });

  it("replaces the panel with a way back when the pick cannot be reached", () => {
    const returnToActive = vi.fn();
    hostScopeMock.scope = watchingSecondHostScope({
      status: "unreachable",
      returnToActive,
    });
    hostScopeMock.hasExplicitPick = true;
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.getByTestId("resource-monitor-host-unavailable"),
    ).not.toBeNull();
    // An unreachable pick has no stream. Rows here would belong to the serving computer.
    expect(
      screen.queryByRole("searchbox", { name: "Search resources" }),
    ).toBeNull();
    // The picker survives, or the only control that could clear the pick would
    // be behind the notice the pick caused.
    expect(
      screen.getByTestId("resource-monitor-host-picker-row"),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByTestId("resource-monitor-host-return-to-active"),
    );
    expect(returnToActive).toHaveBeenCalled();
  });

  it("offers no return action for an unreachable pick when no computer serves the app", () => {
    hostScopeMock.scope = watchingSecondHostScope({
      status: "unreachable",
      activeHostId: null,
      activeHost: null,
    });
    hostScopeMock.hasExplicitPick = true;
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.getByTestId("resource-monitor-host-unavailable"),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("resource-monitor-host-return-to-active"),
    ).toBeNull();
  });

  it("holds the global stream mount out of the tree while the pick has not resolved its own client", () => {
    // Same scope as the test above - `hasExplicitPick: true`, no
    // `streamBinding`, `status: "unreachable"` - which makes
    // `streamBoundToScope` false. `GlobalResourcesStreamMount` renders
    // nothing itself; its only observable effect is acquiring the registry's
    // global entry, so that is what this proves absent. This is the safety
    // claim the status bar's own dropped `scopedToOwnHost` gate now rests on:
    // the popover staying mounted under an unresolved pick must not, by
    // itself, open a stream against a machine nobody asked about.
    hostScopeMock.scope = watchingSecondHostScope({ status: "unreachable" });
    hostScopeMock.hasExplicitPick = true;
    installStubFactory();

    renderPopover();

    expect(resourcesRegistry.getGlobal()).toBeNull();
  });

  it("refuses a stream whose snapshot is not attributed to the watched host", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    // No scoped binding: the pick has not resolved to a transport of its own,
    // so the global mount is held out of the tree entirely and whatever the
    // registry still holds belongs to another machine.
    hostScopeMock.streamBinding = null;
    const stub = installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Waiting for host-b…")).not.toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();
  });

  it("refuses a stream whose projection names a different host than the one being watched", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    // Host A served the app before the pick. Its rows still carry that attribution.
    globalResourceProjectionMock.projection = ownerRowsProjection("host-a");
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Waiting for host-b…")).not.toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();
  });

  it("renders the watched host's rows once the projection names it", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    globalResourceProjectionMock.projection = ownerRowsProjection("host-b");
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.queryByText("Waiting for host-b…")).toBeNull();
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
  });

  it("hides the picked computer's rows when following the serving computer", () => {
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    // A projection still naming the host someone just stopped watching - the
    // exact shape of the regression this scope used to be exempt from.
    globalResourceProjectionMock.projection = ownerRowsProjection("host-b");
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Waiting for resource data.")).not.toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();
  });

  it("shows the serving computer's rows once the projection stops naming another computer", () => {
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    globalResourceProjectionMock.projection = ownerRowsProjection(null);
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.queryByText("Waiting for resource data.")).toBeNull();
    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
  });

  // No pick involved: swapping the ambient host moves every render-path reader
  // to the new machine a commit before the stream transport follows, so the
  // registry still holds the OLD host's samples. Reachable with one host in the
  // list and the picker never opened.
  it("refuses the previous host's rows through an ambient host swap", () => {
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    globalResourceProjectionMock.projection =
      ownerRowsProjection("host-previous");
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Waiting for resource data.")).not.toBeNull();
    expect(screen.queryByText("Terminal Alpha")).toBeNull();
  });

  // The cold-start window: the ambient stream is up and naming its host before
  // the host LISTS answer, so the scope cannot name one yet. That proves no
  // mismatch, and there is no kill target during it either - demanding proof
  // here would blank a working monitor on every launch.
  //
  // `isViewingActive: false` is the load-bearing part of this fixture, and the
  // reason the previous version of this test proved nothing: `isFollowing`
  // requires a resolved host, so production ALWAYS pairs `host: null` with
  // `isViewingActive: false`. A cold start is therefore indistinguishable from
  // a pick by that flag alone, which is why attribution branches on
  // `hasExplicitPick` instead.
  it("still renders while the scope has not resolved its own host id yet", () => {
    hostScopeMock.scope = COLD_START_SCOPE;
    hostScopeMock.hasExplicitPick = false;
    globalResourceProjectionMock.projection = ownerRowsProjection("host-a");
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByText("Terminal Alpha")).not.toBeNull();
    expect(screen.queryByText("Waiting for No host…")).toBeNull();
  });

  // Same unresolved scope, but the ambient host cannot serve a global stream.
  // Nothing has been picked, so there is no machine to accuse of being too old.
  it("does not call an unresolved scope's host outdated during cold start", () => {
    hostScopeMock.scope = COLD_START_SCOPE;
    hostScopeMock.hasExplicitPick = false;
    globalResourcesUnsupportedMock.unsupported = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.queryByTestId("resource-monitor-host-incompatible"),
    ).toBeNull();
  });

  it("shows the Desktop section for an explicit pick of the local machine while a different host is active", async () => {
    installDesktopMetricsBridge(() =>
      Promise.resolve({ appMetrics: [desktopMetric({})] }),
    );
    const activeHost = hostScopeOptionFixture({
      hostId: "host-b",
      isLocalMachine: false,
    });
    hostScopeMock.scope = hostScopeFixture({
      host: hostScopeOptionFixture({ hostId: "host-a", isLocalMachine: true }),
      hosts: [
        activeHost,
        hostScopeOptionFixture({ hostId: "host-a", isLocalMachine: true }),
      ],
      hostId: "host-a",
      hostLabel: "host-a",
      isViewingActive: false,
      activeHostId: "host-b",
      activeHost,
      status: "ready",
    });
    hostScopeMock.hasExplicitPick = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(await screen.findByText("Traycer Desktop")).not.toBeNull();
  });

  it("hides the Desktop section when a remote computer serves the app", () => {
    installDesktopMetricsBridge(() =>
      Promise.resolve({ appMetrics: [desktopMetric({})] }),
    );
    const remoteActive = hostScopeOptionFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    hostScopeMock.scope = hostScopeFixture({
      host: remoteActive,
      hostId: "host-a",
      hostLabel: "host-a",
      isViewingActive: true,
      activeHostId: "host-a",
      activeHost: remoteActive,
      status: "following",
    });
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    // Gated on machine identity, not fetch timing - `readingShowsLocalDesktop`
    // forces `desktopApp: null` for this scope regardless of whether the
    // metrics promise above has settled yet, so this holds without an await.
    expect(screen.queryByText("Traycer Desktop")).toBeNull();
  });

  it("does not sample the shell for a closed bare-icon trigger on the local machine", () => {
    // A glyph draws nothing from the readings while closed, and the shell
    // sampler is an IPC round trip a second for the life of the header - the
    // same reason the host stream stays shut for these forms. Open, the panel
    // samples the shell itself.
    const getMetrics = vi.fn(() =>
      Promise.resolve({ appMetrics: [desktopMetric({})] }),
    );
    installDesktopMetricsBridge(getMetrics);
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    renderPopover();

    expect(getMetrics).not.toHaveBeenCalled();
  });

  it("samples the shell for a closed trigger that prints a reading on the local machine", () => {
    // The readout counts Traycer Desktop in its figure, as the panel's
    // headline does, so a form that draws it has to keep the sample live.
    const getMetrics = vi.fn(() =>
      Promise.resolve({ appMetrics: [desktopMetric({})] }),
    );
    installDesktopMetricsBridge(getMetrics);
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="readout"
          claimsOpenAction
        />
      </TooltipProvider>,
    );

    expect(getMetrics).toHaveBeenCalled();
  });

  // `isViewingActive` is `isFollowing`, which REQUIRES a resolved host, so
  // `host === null` always travels with `isViewingActive: false`. A fixture
  // pairing a null host with `isViewingActive: true` describes a state the
  // scope model cannot produce, and a test built on one proves nothing about
  // production - this asserts the reachable half instead.
  it("hides the Desktop section until a host resolves", () => {
    installDesktopMetricsBridge(() =>
      Promise.resolve({ appMetrics: [desktopMetric({})] }),
    );
    hostScopeMock.scope = hostScopeFixture({
      host: null,
      hostId: null,
      hostLabel: "No host",
      isViewingActive: false,
      activeHostId: null,
      activeHost: null,
      status: "unreachable",
    });
    hostScopeMock.hasExplicitPick = false;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.queryByText("Traycer Desktop")).toBeNull();
  });

  it("shows a terminal notice, not a spinner, for a pick too old to stream resources", () => {
    const returnToActive = vi.fn();
    hostScopeMock.scope = watchingSecondHostScope({ returnToActive });
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    globalResourcesUnsupportedMock.unsupported = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    const notice = screen.getByTestId("resource-monitor-host-incompatible");
    expect(notice.textContent).toContain("host-b");
    expect(screen.queryByText("Waiting for host-b…")).toBeNull();
    // The picker survives - it is the only control that could clear the pick,
    // same reasoning as the unreachable-host notice above.
    expect(
      screen.getByTestId("resource-monitor-host-picker-row"),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByTestId("resource-monitor-host-return-to-active"),
    );
    expect(returnToActive).toHaveBeenCalled();
  });

  it("offers no return action for an outdated pick when no computer serves the app", () => {
    hostScopeMock.scope = watchingSecondHostScope({
      activeHostId: null,
      activeHost: null,
    });
    hostScopeMock.hasExplicitPick = true;
    hostScopeMock.streamBinding = fakeScopedStreamBinding();
    installStubFactory();
    globalResourcesUnsupportedMock.unsupported = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.getByTestId("resource-monitor-host-incompatible"),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("resource-monitor-host-return-to-active"),
    ).toBeNull();
  });

  it("omits the incompatible notice when the serving computer lacks resource streaming", () => {
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    globalResourcesUnsupportedMock.unsupported = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.queryByTestId("resource-monitor-host-incompatible"),
    ).toBeNull();
  });

  // The capability verdict is read from whichever client the context serves.
  // With the pick's own binding unresolved that is the AMBIENT one, so an old
  // ambient host must not be able to convict the picked machine of being
  // outdated on evidence gathered from a different computer.
  it("does not call a picked host outdated on the ambient host's capabilities", () => {
    hostScopeMock.scope = watchingSecondHostScope({});
    hostScopeMock.hasExplicitPick = true;
    // No scoped binding yet - still dialling, or backing off after a close.
    hostScopeMock.streamBinding = null;
    globalResourcesUnsupportedMock.unsupported = true;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(
      screen.queryByTestId("resource-monitor-host-incompatible"),
    ).toBeNull();
    expect(screen.getByText("Waiting for host-b…")).not.toBeNull();
  });

  it("activates the matching live tile when two hosts share a terminal id", async () => {
    const tab1 = canvasMock.state.canvasByTabId["tab-1"];
    tab1.root.tabInstanceIds = ["tile-term-1", "tile-term-1-b"];
    tab1.tilesByInstanceId["tile-term-1-b"] = {
      id: "term-1",
      instanceId: "tile-term-1-b",
      type: "terminal",
      name: "Terminal Bravo",
      titleSource: "manual",
      hostId: "host-b",
      cwd: "/work-b",
    };
    canvasMock.prepareSetActiveTileTabFocusTarget.mockReturnValue({
      paneId: "pane-1",
      tileInstanceId: "tile-term-1-b",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-1",
                epicId: "epic-1",
                ownerId: "term-1",
              },
              activeProcessName: "alpha",
            }),
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-b",
                epicId: "epic-1",
                ownerId: "term-1",
              },
              activeProcessName: "bravo",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    fireEvent.click(await screen.findByText("Terminal Bravo"));

    expect(navigateNestedMock).toHaveBeenCalledWith(
      "epic-1",
      "tab-1",
      expect.any(Function),
      "user",
    );
    expect(canvasMock.prepareSetActiveTileTabFocusTarget).toHaveBeenCalledWith(
      "tab-1",
      "pane-1",
      "tile-term-1-b",
    );
    expect(
      canvasMock.prepareSetActiveTileTabFocusTarget,
    ).not.toHaveBeenCalledWith("tab-1", "pane-1", "tile-term-1");
  });

  it("reopens the matching closed tile when two hosts share a terminal id", async () => {
    canvasMock.state.closedTilePayloadsByTabId["tab-1"] = {
      "tile-term-shared-a": {
        node: {
          id: "term-shared",
          instanceId: "tile-term-shared-a",
          type: "terminal",
          name: "Closed Alpha",
          titleSource: "manual",
          hostId: "host-a",
          cwd: "/work-a",
        },
        pendingCreate: false,
      },
      "tile-term-shared-b": {
        node: {
          id: "term-shared",
          instanceId: "tile-term-shared-b",
          type: "terminal",
          name: "Closed Bravo",
          titleSource: "manual",
          hostId: "host-b",
          cwd: "/work-b",
        },
        pendingCreate: false,
      },
    };
    // tab-1's canvas is non-empty (afterEach resets it to pane-1 with
    // tile-term-1), so `resolveTileOpen` anchors this open on that pane.
    canvasMock.prepareOpenTileInPaneFocusTargetFromSource.mockReturnValue({
      paneId: "pane-1",
      tileInstanceId: "tile-term-shared-b",
    });
    const stub = installStubFactory();
    renderPopover();

    act(() => {
      stub.emit().onSnapshot(
        projection({
          owners: [
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-a",
                epicId: "epic-1",
                ownerId: "term-shared",
              },
              activeProcessName: "alpha",
            }),
            owner({
              owner: {
                kind: "terminal",
                hostId: "host-b",
                epicId: "epic-1",
                ownerId: "term-shared",
              },
              activeProcessName: "bravo",
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Closed Bravo/,
    });
    expect(row.disabled).toBe(false);
    fireEvent.click(row);

    expect(
      canvasMock.prepareOpenTileInPaneFocusTargetFromSource,
    ).toHaveBeenCalledWith(
      "tab-1",
      "pane-1",
      expect.objectContaining({
        id: "term-shared",
        instanceId: "tile-term-shared-b",
        hostId: "host-b",
      }),
      { mode: "permanent", index: null, source: "direct_ui" },
    );
    expect(
      canvasMock.prepareOpenTileInPaneFocusTargetFromSource,
    ).not.toHaveBeenCalledWith(
      "tab-1",
      expect.anything(),
      expect.objectContaining({ instanceId: "tile-term-shared-a" }),
      expect.anything(),
    );
  });
});

/**
 * The footer supplies its own trigger and needs the panel above it. The two
 * halves are asserted together because the pairing is the point: a custom
 * trigger that kept the header's downward panel would open off the bottom of
 * the window, which is exactly what the discriminated prop exists to prevent.
 */
function installFakeTimers() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

describe("ResourceMonitorPopover · custom trigger", () => {
  function renderWithCustomTrigger(): void {
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="custom"
          claimsOpenAction
          contentSide="top"
          triggerNode={
            <button type="button" data-testid="status-bar-trigger">
              cpu 12%
            </button>
          }
        />
      </TooltipProvider>,
    );
  }

  it("renders the caller's node instead of the header button", () => {
    installStubFactory();
    renderWithCustomTrigger();

    expect(screen.queryByTestId("resource-monitor-header-button")).toBeNull();
    expect(screen.getByTestId("status-bar-trigger")).not.toBeNull();
  });

  it("opens from that node, upward", () => {
    installStubFactory();
    renderWithCustomTrigger();

    fireEvent.click(screen.getByTestId("status-bar-trigger"));

    expect(
      screen.getByRole("searchbox", { name: "Search resources" }),
    ).not.toBeNull();
    expect(screen.getByRole("dialog").getAttribute("data-side")).toBe("top");
  });

  it("does not re-render the wrapper when a new resource sample lands", () => {
    installFakeTimers();
    const stub = installStubFactory();
    const commits = vi.fn();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <Profiler id="resource-monitor" onRender={commits}>
          <ResourceMonitorPopover
            trigger="custom"
            claimsOpenAction
            contentSide="top"
            triggerNode={
              <button type="button" data-testid="status-bar-trigger">
                cpu
              </button>
            }
          />
        </Profiler>
        {/* A reading outside the profiled wrapper: it must redraw, or the
            sample never reached the store and the silence proves nothing. */}
        <ResourceMonitorPopover
          trigger="header-button"
          form="inline"
          claimsOpenAction={false}
        />
      </TooltipProvider>,
    );
    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });
    const reading = screen.getByTestId("resource-monitor-header-button");
    const before = reading.getAttribute("aria-label");
    commits.mockClear();

    act(() => {
      stub.emit().onUpdate(
        projection({
          sampledAt: 2_000,
          app: { ...app(), sampledAt: 2_000, cpuPercent: 80 },
          owners: [owner({ sampledAt: 2_000, cpuPercent: 40 })],
        }),
      );
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(reading.getAttribute("aria-label")).not.toBe(before);
    expect(commits).not.toHaveBeenCalled();
  });

  it("leaves the header's own panel opening downward", () => {
    installStubFactory();
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));

    expect(screen.getByRole("dialog").getAttribute("data-side")).toBe("bottom");
  });
});

/**
 * `readingButtonLook`: what the header-button trigger draws in each
 * form. `glyph` stays the icon-only button every other form used to be;
 * `readout` and `inline` draw the segment's own metrics, at the strip
 * tile's width for `readout` and at their natural width for `inline` -
 * the difference `header-actions.tsx`'s desktop header relies on to make
 * room for readings rather than a bare glyph.
 */
describe("ResourceMonitorPopover · header-button forms (G6)", () => {
  afterEach(() => {
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  function renderPopoverForm(form: BarReadingForm): {
    readonly emit: () => ResourcesStreamCallbacks;
  } {
    const stub = installStubFactory();
    render(
      <TooltipProvider>
        <EpicLease epicId="epic-1" />
        <ResourceMonitorPopover
          trigger="header-button"
          form={form}
          claimsOpenAction
        />
      </TooltipProvider>,
    );
    return stub;
  }

  it("asks for current names as the pointer or the keyboard reaches the button, and samples faster only once pressed", () => {
    const asked = vi.fn();
    const demanded = vi.fn();
    __setResourcesStreamClientFactoryForTests(() => ({
      close: () => undefined,
      setDemand: demanded,
      refreshNames: asked,
    }));
    render(
      <TooltipProvider>
        <ResourceMonitorPopover
          trigger="header-button"
          form="inline"
          claimsOpenAction
        />
      </TooltipProvider>,
    );
    const button = screen.getByTestId("resource-monitor-header-button");
    expect(asked).not.toHaveBeenCalled();

    fireEvent.pointerEnter(button);
    expect(asked).toHaveBeenCalledTimes(1);
    fireEvent.focus(button);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(demanded).not.toHaveBeenCalledWith("interactive");

    fireEvent.click(button);
    expect(demanded).toHaveBeenLastCalledWith("interactive");
  });

  it.each(["closed", "after closing", "first sampled while open"])(
    "holds a same-transport replay after an empty tick until the next tick (%s)",
    (phase) => {
      const period = 5000;
      installFakeTimers();
      // Each complete monitor opens a fresh probe wrapper. Deliver the
      // replacement snapshot explicitly so it can land after the tick.
      const streams: ResourcesStreamCallbacks[] = [];
      __setResourcesStreamClientFactoryForTests((_scope, callbacks) => {
        streams.push(callbacks);
        return {
          close: () => undefined,
          setDemand: () => undefined,
          refreshNames: () => undefined,
        };
      });
      const mount = () =>
        render(
          <TooltipProvider>
            <ResourceMonitorPopover
              trigger="header-button"
              form="inline"
              claimsOpenAction={false}
            />
          </TooltipProvider>,
        );
      const show = (index: number, share: number) =>
        act(() =>
          streams[index].onSnapshot(
            projection({ app: { ...app(), cpuPercent: share * 16 } }),
          ),
        );
      const advance = (ms: number) =>
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      const names = () =>
        screen
          .getAllByTestId("resource-monitor-header-button")
          .map((node) => node.getAttribute("aria-label"));
      mount();
      const trigger = screen.getByTestId("resource-monitor-header-button");
      if (phase === "first sampled while open") fireEvent.click(trigger);
      show(0, 10);
      if (phase === "after closing") {
        fireEvent.click(trigger);
        expect(screen.getByRole("searchbox")).toBeTruthy();
        fireEvent.click(trigger);
      }
      advance(period - 1);
      mount();
      expect(streams).toHaveLength(2);
      if (phase === "first sampled while open") {
        fireEvent.click(trigger);
      } else {
        expect(names()).toEqual(
          Array(2).fill(expect.stringContaining("cpu 10%")),
        );
        advance(1);
      }
      const empty = names();
      expect(empty).toEqual(
        Array(2).fill(expect.stringContaining("cpu unavailable")),
      );
      advance(1);
      show(1, 40);
      expect(names()).toEqual(empty);
      advance(period - 2);
      expect(names()).toEqual(empty);
      advance(1);
      expect(names()).toEqual(
        Array(2).fill(expect.stringContaining("cpu 40%")),
      );
    },
  );

  it.each(["switch while open", "open under cover"])(
    "keeps a named binding's first sample consumed across an empty close (%s)",
    (entry) => {
      installFakeTimers();
      onTestFinished(() => setDesktopWindowOnScreen(true));
      const streams: ResourcesStreamCallbacks[] = [];
      __setResourcesStreamClientFactoryForTests((_scope, callbacks) => {
        streams.push(callbacks);
        return {
          close: () => undefined,
          setDemand: () => undefined,
          refreshNames: () => undefined,
        };
      });
      const ambient = { ...fakeScopedStreamBinding(), hostId: "host-a" };
      const monitor = () => (
        <StreamRuntimeContext.Provider value={ambient}>
          <TooltipProvider>
            <ResourceMonitorPopover
              trigger="header-button"
              form="inline"
              claimsOpenAction={false}
            />
          </TooltipProvider>
        </StreamRuntimeContext.Provider>
      );
      const show = (share: number) =>
        act(() =>
          streams[streams.length - 1].onSnapshot(
            projection({ app: { ...app(), cpuPercent: share * 16 } }),
          ),
        );
      const advance = (ms: number) =>
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      const readings = () =>
        screen
          .getAllByTestId("resource-monitor-header-button")
          .map((button) => ({
            name: button.getAttribute("aria-label"),
            text: button.textContent,
          }));

      if (entry === "open under cover") setDesktopWindowOnScreen(false);
      const first = render(monitor());
      const trigger = screen.getByTestId("resource-monitor-header-button");
      if (entry === "switch while open") show(15);
      fireEvent.click(trigger);
      if (entry === "switch while open") {
        expect(trigger.getAttribute("aria-label")).toContain("cpu 15%");
        hostScopeMock.scope = watchingSecondHostScope({});
        hostScopeMock.hasExplicitPick = true;
        hostScopeMock.streamBinding = fakeScopedStreamBinding();
        first.rerender(monitor());
      } else {
        act(() => setDesktopWindowOnScreen(true));
      }
      show(10);
      expect(screen.getByRole("searchbox")).toBeTruthy();
      expect(trigger.getAttribute("aria-label")).toContain("cpu 10%");

      // Reuse the named client. Only the probe wrapper changes on mount.
      const count = streams.length;
      render(monitor());
      expect(streams).toHaveLength(count + 1);
      fireEvent.click(trigger);
      expect(screen.queryByRole("dialog")).toBeNull();
      const closed = readings();
      expect(closed.map(({ name }) => name)).toEqual(
        Array(2).fill(expect.stringContaining("cpu unavailable")),
      );
      advance(1);
      show(40);
      expect(readings()).toEqual(closed);
      advance(4998);
      expect(readings()).toEqual(closed);
      advance(1);
      const updated = readings();
      expect(updated).toHaveLength(2);
      for (const { name, text } of updated) {
        expect(name).toContain("cpu 40%");
        expect(text).toContain("40%");
      }
    },
  );

  it("keeps the footer and headline equal on open and every host and desktop delivery", async () => {
    installFakeTimers();
    const desktop = Promise.withResolvers<DesktopProcessMetricsSnapshot>();
    installDesktopMetricsBridge(() => desktop.promise);
    const stub = renderPopoverForm("inline");
    render(
      <TooltipProvider>
        <StatusBarResourceSegment
          hostId={null}
          hostLabel="Local"
          hasExplicitPick={false}
          watchesThisMachine
          interactive
        />
      </TooltipProvider>,
    );
    const trigger = screen.getByTestId("resource-monitor-header-button");
    const footer = screen.getByTestId("status-bar-resource-segment");
    const show = (share: number) =>
      act(() =>
        stub
          .emit()
          .onSnapshot(
            projection({ app: { ...app(), cpuPercent: share * 16 } }),
          ),
      );
    const agree = (share: number) => {
      const cpu = within(screen.getByRole("dialog"))
        .getAllByText("CPU")
        .find(
          (node) => node.parentElement?.getAttribute("tabindex") === "0",
        )?.parentElement;
      expect(cpu?.textContent).toContain(share + "%");
      expect(footer.getAttribute("aria-label")).toContain("cpu " + share + "%");
      expect(trigger.getAttribute("aria-label")).toContain(
        "cpu " + share + "%",
      );
    };
    show(10);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    show(20);
    expect(footer.getAttribute("aria-label")).toContain("cpu 10%");
    fireEvent.click(trigger);
    agree(20);
    act(() => {
      vi.advanceTimersByTime(125);
    });
    show(30);
    agree(30);
    await act(async () => {
      desktop.resolve({
        appMetrics: [desktopMetric({ cpu: { cpuSharePercent: 5 } })],
      });
      await desktop.promise;
    });
    agree(35);
    act(() => {
      vi.advanceTimersByTime(125);
    });
    show(40);
    agree(45);
  });

  it("adds no display timer while open and resumes live readings on uncover", () => {
    installFakeTimers();
    onTestFinished(() => setDesktopWindowOnScreen(true));
    const stub = renderPopoverForm("inline");
    const trigger = screen.getByTestId("resource-monitor-header-button");
    const show = (share: number) =>
      act(() =>
        stub
          .emit()
          .onSnapshot(
            projection({ app: { ...app(), cpuPercent: share * 16 } }),
          ),
      );
    show(10);
    fireEvent.click(trigger);
    const before = __visibleIntervalWakeupsForTests();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // Only the stock desktop sampler wakes once per second.
    expect(__visibleIntervalWakeupsForTests() - before).toBe(2);
    act(() => setDesktopWindowOnScreen(false));
    show(50);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(__visibleIntervalWakeupsForTests() - before).toBe(2);
    expect(trigger.getAttribute("aria-label")).toContain("cpu 10%");
    act(() => setDesktopWindowOnScreen(true));
    expect(trigger.getAttribute("aria-label")).toContain("cpu 50%");
    show(60);
    expect(trigger.getAttribute("aria-label")).toContain("cpu 60%");
  });

  it("captures at close between deliveries and holds for five seconds from close", () => {
    installFakeTimers();
    const stub = renderPopoverForm("inline");
    const trigger = screen.getByTestId("resource-monitor-header-button");
    const show = (share: number) =>
      act(() =>
        stub
          .emit()
          .onSnapshot(
            projection({ app: { ...app(), cpuPercent: share * 16 } }),
          ),
      );
    const advance = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    const check = (share: number) =>
      expect(trigger.getAttribute("aria-label")).toContain(
        "cpu " + share + "%",
      );
    show(10);
    advance(4800);
    show(20);
    fireEvent.click(trigger);
    check(20);
    advance(350);
    show(30);
    fireEvent.click(trigger);
    expect(screen.queryByRole("searchbox")).toBeNull();
    check(30);
    show(40);
    advance(4999);
    check(30);
    advance(1);
    check(40);
  });

  it("keeps the open panel attached to its trigger across header forms", () => {
    installStubFactory();
    const view = (form: BarReadingForm) => (
      <TooltipProvider>
        <ResourceMonitorPopover
          trigger="header-button"
          form={form}
          claimsOpenAction
        />
      </TooltipProvider>
    );
    const root = render(view("strip"));
    const button = screen.getByTestId("resource-monitor-header-button");
    fireEvent.click(button);
    const panel = screen.getByRole("dialog");
    for (const form of [
      "inline",
      "rows",
      "readout",
      "tile",
      "glyph",
      "strip",
    ] as const) {
      root.rerender(view(form));
      expect(screen.getByTestId("resource-monitor-header-button")).toBe(button);
      expect(screen.getByRole("dialog")).toBe(panel);
      expect(button.getAttribute("aria-controls")).toBe(panel.id);
    }
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("defers owner grouping until open and then shows the latest owner behind an unchanged reading", () => {
    const tiles = canvasMock.state.canvasByTabId["tab-1"].tilesByInstanceId;
    tiles["tile-term-1"] = { ...tiles["tile-term-1"], titleSource: "default" };
    const stub = renderPopoverForm("inline");
    const full = vi.spyOn(resourcesRegistry, "getGlobalProjection");
    try {
      for (const activeProcessName of ["first-command", "second-command"]) {
        act(() =>
          stub.emit().onUpdate(
            projection({
              app: app(),
              owners: [owner({ activeProcessName })],
            }),
          ),
        );
      }
      const button = screen.getByRole("button", {
        name: "Resources: cpu 0.06% (0.0 of 16 cores), procs 1",
      });
      expect.soft(full).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(full).toHaveBeenCalled();
      expect(screen.getByText("second-command")).toBeDefined();
      expect(screen.queryByText("first-command")).toBeNull();
    } finally {
      full.mockRestore();
    }
  });

  it("draws the metrics the layout store shows, and its accessible name follows them", () => {
    const stub = renderPopoverForm("inline");
    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });

    // Shipped default: cpu + processes on, memory + ramShare off.
    const button = screen.getByTestId("resource-monitor-header-button");
    expect(
      within(button).getByTestId("status-bar-resource-metric-cpu"),
    ).not.toBeNull();
    expect(
      within(button).getByTestId("status-bar-resource-metric-processes"),
    ).not.toBeNull();
    expect(
      within(button).queryByTestId("status-bar-resource-metric-memory"),
    ).toBeNull();
    expect(button.getAttribute("aria-label")).toBe(
      "Resources: cpu 0.06% (0.0 of 16 cores), procs 1",
    );

    // The Metrics checkboxes (the resource monitor's fine-tune row) are the
    // one place that list is picked - swap cpu for memory and confirm both
    // the readings drawn and the name that reads them out follow.
    act(() => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        cpu: false,
        memory: true,
      });
    });

    expect(
      within(button).queryByTestId("status-bar-resource-metric-cpu"),
    ).toBeNull();
    expect(
      within(button).getByTestId("status-bar-resource-metric-memory"),
    ).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe(
      "Resources: mem 20.0 MB, procs 1",
    );
  });

  it("redraws the header button's reading on the next display tick", () => {
    installFakeTimers();
    const stub = renderPopoverForm("inline");
    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });
    const button = screen.getByTestId("resource-monitor-header-button");
    const before = button.getAttribute("aria-label");

    act(() => {
      stub.emit().onUpdate(
        projection({
          sampledAt: 2_000,
          app: { ...app(), sampledAt: 2_000, cpuPercent: 160 },
          owners: [owner({})],
        }),
      );
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(button.getAttribute("aria-label")).not.toBe(before);
    expect(button.getAttribute("aria-label")).toContain("cpu 10");
  });

  it("is not w-full in the header's own form, unlike the strip's readout", () => {
    renderPopoverForm("inline");
    const inlineButton = screen.getByTestId("resource-monitor-header-button");
    expect(inlineButton.className).not.toMatch(/\bw-full\b/);
    cleanup();

    renderPopoverForm("readout");
    const readoutButton = screen.getByTestId("resource-monitor-header-button");
    expect(readoutButton.className).toMatch(/\bw-full\b/);
  });

  describe("Compact forms (strip, readout)", () => {
    function emitCpu(
      stub: { readonly emit: () => ResourcesStreamCallbacks },
      cpu: number,
    ): void {
      act(() => {
        stub.emit().onSnapshot(
          projection({
            app: { ...app(), cpuPercent: cpu },
            owners: [owner({})],
          }),
        );
      });
    }

    it("draws the CPU icon alone in the top strip, whatever Metrics says, with the reading one hover away", async () => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        cpu: false,
        memory: true,
      });
      const stub = renderPopoverForm("strip");
      emitCpu(stub, 160);

      const button = screen.getByTestId("resource-monitor-header-button");
      expect(button.getAttribute("data-variant")).toBe("muted");
      expect(button.getAttribute("aria-label")).toBe("Resources");
      expect(button.textContent).toBe("");
      expect(within(button).queryByTestId("resource-cpu-reading")).toBeNull();
      expect(button.querySelector("svg")).not.toBeNull();

      fireEvent.focus(button);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        "Resources · CPU 10% (1.6 of 16 cores)",
      );
    });

    it("says cpu before the percent in the expanded strip's outlined tile", () => {
      const stub = renderPopoverForm("readout");
      emitCpu(stub, 256);

      const button = screen.getByTestId("resource-monitor-header-button");
      expect(button.getAttribute("data-variant")).toBe("outline");
      expect(button.className).toMatch(/\bw-full\b/);
      expect(
        within(button).getByTestId("resource-cpu-reading").textContent,
      ).toBe("cpu 16%");
    });

    it("says why there is no CPU reading in the strip icon's tooltip, before the first sample", async () => {
      renderPopoverForm("strip");

      const button = screen.getByTestId("resource-monitor-header-button");
      fireEvent.focus(button);
      const tooltip = (await screen.findByRole("tooltip")).textContent;
      expect(tooltip).toContain("Resources · Waiting for resource data.");
    });

    // The threshold itself is held once, at the status bar segment.
    it("turns the top strip's CPU icon the warning color once CPU crosses the threshold, and prints no number", () => {
      installFakeTimers();
      const stub = renderPopoverForm("strip");
      const icon = (): Element | null =>
        screen
          .getByTestId("resource-monitor-header-button")
          .querySelector("svg");

      // One saturated core is 6.25% of 16 processors, nowhere near the line.
      emitCpu(stub, 100);
      expect(icon()?.getAttribute("class")).not.toContain(
        "text-warning-foreground",
      );
      emitCpu(stub, 1344);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(icon()?.getAttribute("class")).not.toContain(
        "text-warning-foreground",
      );
      emitCpu(stub, 1360);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(icon()?.getAttribute("class")).toContain(
        "text-warning-foreground",
      );
      expect(
        screen.getByTestId("resource-monitor-header-button").textContent,
      ).toBe("");
    });

    it("keeps the background stream with every metric off, since CPU is always read", () => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        cpu: false,
        memory: false,
        processes: false,
        ramShare: false,
      });
      renderPopoverForm("strip");

      expect(resourcesRegistry.getGlobal()).not.toBeNull();
    });
  });

  it("Detailed in the side strip draws the chosen metrics as a full-width ghost block", () => {
    const stub = renderPopoverForm("rows");
    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });

    const button = screen.getByTestId("resource-monitor-header-button");
    expect(button.getAttribute("data-variant")).toBe("ghost");
    expect(button.className).toMatch(/\bw-full\b/);
    expect(
      within(button).getByTestId("status-bar-resource-metric-cpu"),
    ).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe(
      "Resources: cpu 0.06% (0.0 of 16 cores), procs 1",
    );
  });

  it("Detailed reads the CPU value in the warning color once it crosses the threshold", () => {
    installFakeTimers();
    const stub = renderPopoverForm("rows");
    const emitCpu = (cpu: number): void => {
      act(() => {
        stub.emit().onSnapshot(
          projection({
            app: { ...app(), cpuPercent: cpu },
            owners: [owner({})],
          }),
        );
      });
    };
    const cpuValue = (): string | undefined =>
      within(screen.getByTestId("resource-monitor-header-button")).getByTestId(
        "status-bar-resource-metric-cpu",
      ).lastElementChild?.className;

    emitCpu(100);
    expect(cpuValue()).not.toContain("text-warning-foreground");
    emitCpu(1472);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(cpuValue()).toContain("text-warning-foreground");
  });

  it("stays icon-only in the glyph form, whatever the metrics say", () => {
    const stub = renderPopoverForm("glyph");
    act(() => {
      stub.emit().onSnapshot(projection({ app: app(), owners: [owner({})] }));
    });

    const button = screen.getByTestId("resource-monitor-header-button");
    expect(
      within(button).queryByTestId("status-bar-resource-metric-cpu"),
    ).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Resources");

    // Even with every metric on, the glyph draws nothing about them - it is
    // the same fixed Cpu icon regardless.
    act(() => {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        cpu: true,
        memory: true,
        processes: true,
        ramShare: true,
      });
    });

    expect(
      within(button).queryByTestId("status-bar-resource-metric-memory"),
    ).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Resources");
  });
});

/**
 * A closed trigger holds the global stream only while it draws live readings.
 * The glyph and the tile are a bare icon, and so is any trigger with every
 * metric switched off; the status bar's segment and the header's `readout` /
 * `inline` forms print numbers while closed and keep their background lease.
 * The rule is the same on every shell.
 */
describe.each([false, true])(
  "ResourceMonitorPopover · global stream lease (installed app: %s)",
  (mobileApp) => {
    afterEach(() => {
      useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    });

    function renderHeader(form: BarReadingForm): void {
      render(
        <TooltipProvider>
          <ResourceMonitorPopover
            trigger="header-button"
            form={form}
            claimsOpenAction
          />
        </TooltipProvider>,
      );
    }

    function renderStatusBarTrigger(): void {
      render(
        <TooltipProvider>
          <ResourceMonitorPopover
            trigger="custom"
            claimsOpenAction
            contentSide="top"
            triggerNode={
              <button type="button" data-testid="status-bar-trigger">
                cpu 12%
              </button>
            }
          />
        </TooltipProvider>,
      );
    }

    function switchEveryMetricOff(): void {
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        cpu: false,
        memory: false,
        processes: false,
        ramShare: false,
      });
    }

    it.each<BarReadingForm>(["glyph", "tile"])(
      "holds a bare %s button's global stream only while its panel is open",
      (form) => {
        setMobileApp(mobileApp);
        installStubFactory();
        renderHeader(form);

        expect(resourcesRegistry.getGlobal()).toBeNull();

        fireEvent.click(screen.getByTestId("resource-monitor-header-button"));
        expect(resourcesRegistry.getGlobal()).not.toBeNull();

        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Escape",
        });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(resourcesRegistry.getGlobal()).toBeNull();
      },
    );

    it.each<BarReadingForm>(["readout", "inline"])(
      "keeps the %s button's background stream while closed",
      (form) => {
        setMobileApp(mobileApp);
        installStubFactory();
        renderHeader(form);

        expect(resourcesRegistry.getGlobal()).not.toBeNull();
      },
    );

    it("keeps a readout trigger's background stream while closed", () => {
      setMobileApp(mobileApp);
      installStubFactory();
      renderStatusBarTrigger();

      expect(resourcesRegistry.getGlobal()).not.toBeNull();
    });

    it("lets a closed readout's stream go once every metric is switched off, and takes it back with the first one on", () => {
      setMobileApp(mobileApp);
      installStubFactory();
      renderStatusBarTrigger();
      expect(resourcesRegistry.getGlobal()).not.toBeNull();

      act(() => {
        switchEveryMetricOff();
      });
      expect(resourcesRegistry.getGlobal()).toBeNull();

      act(() => {
        useLayoutStore
          .getState()
          .setRegionValues("resourceMonitor", { memory: true });
      });
      expect(resourcesRegistry.getGlobal()).not.toBeNull();
    });

    it("still streams for the panel of a trigger with every metric off", () => {
      setMobileApp(mobileApp);
      installStubFactory();
      switchEveryMetricOff();
      renderHeader("inline");
      expect(resourcesRegistry.getGlobal()).toBeNull();

      fireEvent.click(screen.getByTestId("resource-monitor-header-button"));
      expect(resourcesRegistry.getGlobal()).not.toBeNull();
    });
  },
);

describe("ResourceMonitorPopover · Traycer cloud with no computer", () => {
  it("offers one Connect a computer in place of the wait, and never Waiting for resource data", async () => {
    installFakeTimers();
    mountTestSelectionAuthority({ hosts: [] });
    hostScopeMock.scope = SINGLE_HOST_SCOPE;
    renderPopover();

    fireEvent.click(screen.getByRole("button", { name: "Resources" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(
      screen.getByTestId("resource-monitor-computer-needed").textContent,
    ).toBe("Connect a computer");
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByText("Waiting for resource data.")).toBeNull();
  });
});

it("keeps a second renderer on five-second ticks while the first follows every live delivery", async () => {
  installFakeTimers();
  const first = installStubFactory();
  const open = render(
    <TooltipProvider>
      <ResourceMonitorPopover
        trigger="header-button"
        form="inline"
        claimsOpenAction={false}
      />
    </TooltipProvider>,
  );
  const trigger = screen.getByTestId("resource-monitor-header-button");
  fireEvent.click(trigger);
  expect(screen.getByRole("searchbox")).toBeTruthy();
  // A second renderer has its own module graph, including its own registry.
  vi.resetModules();
  vi.doUnmock("@/stores/resources/resources-registry");
  const { StatusBarResourceSegment: OtherSegment } =
    await import("@/components/layout/status-bar/status-bar-resource-segment");
  const { TooltipProvider: OtherProvider } =
    await import("@/components/ui/tooltip");
  const { resourcesRegistry: other } =
    await import("@/stores/resources/resources-registry");
  const { createResourcesStore } =
    await import("@/stores/resources/resources-store");
  const streams: ResourcesStreamCallbacks[] = [];
  other.acquireGlobal({ transport: null }, null, () =>
    createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: (_scope, callbacks) => {
        streams.push(callbacks);
        return {
          close: () => undefined,
          setDemand: () => undefined,
          refreshNames: () => undefined,
        };
      },
    }),
  );
  const closed = render(
    <OtherProvider>
      <OtherSegment
        hostId={null}
        hostLabel="Local"
        hasExplicitPick={false}
        watchesThisMachine={false}
        interactive={false}
      />
    </OtherProvider>,
  );
  try {
    const button = screen.getByTestId("status-bar-resource-segment");
    const show = (share: number) =>
      act(() => {
        const sample = projection({
          app: { ...app(), cpuPercent: 16 * share },
          owners: [],
        });
        first.emit().onSnapshot(sample);
        streams[0].onSnapshot(sample);
      });
    show(10);
    const changes = [0, 0];
    for (let second = 1; second <= 60; second++) {
      const before = [trigger, button].map((node) =>
        node.getAttribute("aria-label"),
      );
      act(() => {
        vi.advanceTimersByTime(250);
      });
      show(10 + second);
      expect(trigger.getAttribute("aria-label")).toContain(
        "cpu " + (10 + second) + "%",
      );
      act(() => {
        vi.advanceTimersByTime(749);
      });
      expect(button.getAttribute("aria-label")).toBe(before[1]);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(trigger.getAttribute("aria-label")).toContain(
        "cpu " + (10 + second) + "%",
      );
      expect(button.getAttribute("aria-label")).toContain(
        "cpu " + (10 + second - (second % 5)) + "%",
      );
      for (const [index, node] of [trigger, button].entries()) {
        if (node.getAttribute("aria-label") !== before[index]) changes[index]++;
      }
    }
    expect(changes).toEqual([60, 12]);
  } finally {
    closed.unmount();
    other.releaseGlobal();
    open.unmount();
  }
});
