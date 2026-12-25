import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook as renderHookBare,
  screen,
  waitFor,
  type RenderHookOptions,
  type RenderHookResult,
} from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  markChatOpenInstanceMatched,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import type { Mock } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { resetNotifiedRemovedArtifactsForTests } from "@/components/epic-canvas/hooks/removed-artifact-tab-notice";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { markOptionalFocusRequest } from "@/lib/optional-focus-requests";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { isRouteBookkeepingState } from "@/lib/tab-navigation/route-bookkeeping";
import type {
  EpicCanvasTileRef,
  EpicCanvasState,
  TileLayoutNode,
} from "@/stores/epics/canvas/types";
import type { EpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  findPaneById,
  findPaneByRole,
  seededOpenerPaneId,
} from "@/stores/epics/canvas/tile-tree";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationResult,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  forgetListedSandboxStates,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { offlineSandboxHost } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import {
  clearCommentEditorRegistryForTests,
  registerCommentEditor,
} from "@/lib/comments/comment-editor-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  requestNestedRoutePrimaryEditorFocus,
  resetNestedRouteDomFocusForTests,
} from "@/lib/nested-route-dom-focus";
import {
  recordClosedHeaderTab,
  recoveryTiles,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import {
  beginNestedFocusNavigation,
  resetNestedFocusNavigationIntentsForTests,
  shouldDeferNestedRouteApplication,
} from "@/lib/nested-focus-navigation-intent";
import {
  resetPaneActivationFocusIntentsForTests,
  usePaneActivationOwnership,
} from "@/components/epic-canvas/pane-activation";
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { TaskChatCensusState } from "@/lib/bots-in-tasks/task-chat-census";
import {
  EMPTY_RECORD_STAND_INS,
  type ArtifactsSlice,
  type DeletedArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";

type CanvasStoreSlice = Pick<
  EpicCanvasStore,
  | "renameTab"
  | "applyNestedRouteFocus"
  | "closeCanvasTab"
  | "replaceArtifactTileInTab"
  | "selfDeletedArtifactIds"
  | "unmarkArtifactSelfDeleted"
  | "retireSeededOpenerPane"
  | "retireChatTileInstances"
  | "closedTilePayloadsByTabId"
  | "pendingCreateArtifactIds"
  | "stampLegacyTaskPanesInTab"
  | "canvasByTabId"
  | "tabsById"
>;

interface TestState {
  sessionHostId: string | null;
  activeArtifactId: string | null;
  autoOpenTarget: {
    readonly id: string;
    readonly type: "chat" | "spec";
    readonly name: string;
  } | null;
  nestedFocusEnabled: boolean;
  useRealCanvasStore: boolean;
  /** What `useRouter().state.location.pathname` answers. */
  routerPathname: string;
  navigate: Mock;
  canvasActivePaneId: string | null;
  canvasRoot: TileLayoutNode | null;
  canvasTiles: Readonly<Record<string, EpicCanvasTileRef>>;
  records: ReadonlyArray<{
    readonly id: string;
    readonly type?: string;
    readonly name?: string;
    readonly parentId?: string | null;
    readonly hostId?: string;
  }>;
  /** Choose the landing with the real resolver instead of `autoOpenTarget`. */
  useRealResolver: boolean;
  /** Chat ids the `useCloudChatList` mock answers as present
   * (the same-host cloud-known reap exemption). */
  cloudChatIds: ReadonlySet<string>;
  /** Chat ids the mock answers as present but owned by a COLLABORATOR
   * (`isOwnedByViewer: false`) - rows the sweep's liveness set must ignore,
   * because the substitution resolver refuses to serve them. */
  cloudCollaboratorChatIds: ReadonlySet<string>;
  chatRecordListAuthoritative: boolean;
  /** Whether the task's chat-record read failed (no answer is coming). */
  chatRecordListFailed: boolean;
  /** Whether the `useCloudChatList` mock has answered (`isSuccess`) yet. */
  cloudChatListAnswered: boolean;
  /** How the `useCloudChatList` mock fails, or is switched off. */
  cloudChatListFault: "none" | "failed" | "unsupported" | "disabled";
  /** What `useEpicSnapshotLoaded` answers. */
  snapshotLoaded: boolean;
  /** The list's `refetch`. */
  refetchCloudChats: Mock<() => Promise<void>>;
  cloudArmRows: readonly CloudChatSummary[];
  cloudArmSettled: boolean;
  /** Whether the build has a pool, where a chat's tile reads its saved copy. */
  poolConfigured: boolean;
  /** The host that owns every cloud row the mock lists. */
  cloudOwnerHostId: string;
  /** Content-activity clock of a cloud row, by chat id (default 1). */
  cloudChatActivity: Readonly<Record<string, number>>;
  /** A cloud row's `parentChatId`, by chat id (default none). */
  cloudChatParents: Readonly<Record<string, string>>;
  /** What the cloud states each chat is (`epic.listCloudChats` 1.3), by chat id. */
  cloudChatKinds: Readonly<
    Record<string, { readonly chatKind?: ChatKind; readonly threadOf?: string }>
  >;
  /** The activity clock `epicNodeRecency` reports for the agent rows. */
  nodeRecency: Readonly<Record<string, number>>;
  /** The host directory rows `readHostDirectoryEntry` answers; absent = unlisted. */
  hostDirectory: Readonly<Record<string, HostDirectoryEntry>>;
  /** The node the task remembers as last focused (`useEpicLastFocusedArtifactId`). */
  lastFocusedNodeId: string | null;
  /**
   * The verdict `useCloudChatHasCloudAuthorization()` answers - whether this session
   * may SPEND the account's cloud capability. `false` models `unverified`: the
   * cloud-chat list is disabled for want of authorization, not because there is
   * nothing left to ask, and the sweep guard must fail closed on that
   * ignorance rather than reading the disabled query as "nothing will ever
   * answer".
   */
  cloudAuthorized: boolean;
  viewerUserId: string;
  membersByUserId: Readonly<
    Record<
      string,
      { readonly displayName: string | null; readonly avatarUrl: string | null }
    >
  >;
  toastCalls: string[];
  canvasStore: CanvasStoreSlice;
  openEpicState: Omit<
    TaskChatCensusState,
    "chats" | "artifacts" | "deletedArtifacts"
  > & {
    chats: TaskChatCensusState["chats"];
    artifacts: ArtifactsSlice;
    deletedArtifacts: DeletedArtifactsSlice;
    readonly chatRecordRefs: Pick<ChatRecordRefs, "byKey">;
    readonly chatRecordHeads: OpenEpicState["chatRecordHeads"];
    readonly evictedChatIds: OpenEpicState["evictedChatIds"];
    readonly setLastFocusedArtifactId: Mock;
    readonly setLastFocusedThreadId: Mock;
    readonly chatListCoverage: OpenEpicState["chatListCoverage"];
    readonly chatRetractions: OpenEpicState["chatRetractions"];
    readonly absentIds: OpenEpicState["absentIds"];
    readonly confirmedChatDeletions: OpenEpicState["confirmedChatDeletions"];
  };
  /** What the open task's store tells of a change, as the real store does. */
  readonly epicStoreListeners: Set<
    (
      state: TestState["openEpicState"],
      previous: TestState["openEpicState"],
    ) => void
  >;
}

const testState = vi.hoisted<TestState>(() => ({
  sessionHostId: "host-1",
  activeArtifactId: null,
  autoOpenTarget: null,
  nestedFocusEnabled: false,
  useRealCanvasStore: false,
  useRealResolver: false,
  routerPathname: "/epics/0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90/route-sync-tab",
  // `useNavigate()` returns a function returning a PROMISE; callers attach
  // rejection handlers to it. A bare `vi.fn()` answers `undefined` and makes
  // those call sites throw here for a reason the real API never would.
  navigate: vi.fn(() => Promise.resolve()),
  canvasActivePaneId: null,
  canvasRoot: null,
  canvasTiles: {},
  records: [],
  cloudChatIds: new Set<string>(),
  cloudCollaboratorChatIds: new Set<string>(),
  chatRecordListAuthoritative: true,
  chatRecordListFailed: false,
  cloudChatListAnswered: true,
  cloudChatListFault: "none",
  snapshotLoaded: true,
  refetchCloudChats: vi.fn(() => Promise.resolve()),
  cloudArmRows: [],
  cloudArmSettled: true,
  poolConfigured: false,
  cloudOwnerHostId: "owner-host",
  cloudChatActivity: {},
  cloudChatParents: {},
  cloudChatKinds: {},
  nodeRecency: {},
  hostDirectory: {},
  lastFocusedNodeId: null,
  cloudAuthorized: true,
  viewerUserId: "user-viewer",
  membersByUserId: {},
  toastCalls: [],
  canvasStore: {
    renameTab: vi.fn(),
    applyNestedRouteFocus: vi.fn(),
    closeCanvasTab: vi.fn(),
    replaceArtifactTileInTab: vi.fn(),
    selfDeletedArtifactIds: new Set<string>(),
    unmarkArtifactSelfDeleted: vi.fn(),
    retireSeededOpenerPane: vi.fn(),
    retireChatTileInstances: vi.fn(),
    closedTilePayloadsByTabId: {},
    pendingCreateArtifactIds: new Set<string>(),
    stampLegacyTaskPanesInTab: vi.fn(),
    canvasByTabId: {},
    tabsById: {},
  },
  openEpicState: {
    setLastFocusedArtifactId: vi.fn(),
    setLastFocusedThreadId: vi.fn(),
    chats: { byId: {}, allIds: [] },
    chatListCoverage: "whole",
    chatRetractions: {},
    absentIds: new Set<string>(),
    confirmedChatDeletions: [],
    chatRecordRefs: { byKey: {} },
    chatRecordHeads: {},
    evictedChatIds: new Set<string>(),
    artifacts: { byId: {}, allIds: [] },
    deletedArtifacts: { byId: {}, allIds: [] },
    chatMigration: {
      generation: null,
      seq: null,
      result: null,
      lastFinished: null,
    },
  },
  epicStoreListeners: new Set<
    (
      state: TestState["openEpicState"],
      previous: TestState["openEpicState"],
    ) => void
  >(),
}));

/** One handle for the open task, as the session provides it. */
const epicHandle = vi.hoisted(() => ({
  store: {
    getState: () => testState.openEpicState,
    subscribe: (
      listener: (
        state: TestState["openEpicState"],
        previous: TestState["openEpicState"],
      ) => void,
    ) => {
      testState.epicStoreListeners.add(listener);
      return () => {
        testState.epicStoreListeners.delete(listener);
      };
    },
  },
}));

/** Tells the open task's store subscribers that its state moved. */
function publishEpicState(previous: TestState["openEpicState"]): void {
  for (const listener of [...testState.epicStoreListeners]) {
    listener(testState.openEpicState, previous);
  }
}

const tileNavigationMocks = vi.hoisted(() => ({
  openTile: vi.fn(),
  /** The navigation seam each open was committed through. */
  navigationSeams: [] as Array<
    (
      epicId: string,
      tabId: string,
      prepare: () => { paneId: string; tileInstanceId: string } | null,
    ) => unknown
  >,
}));

// The executor is stubbed, but the SEAM the hook hands it is kept: the legacy
// deep-link landing must commit with a route REPLACE, not a push.
vi.mock("@/lib/canvas/tile-open/open-tile", () => ({
  MANUAL_TILE_OPEN: { createTab: true, pipOrigin: "manual" },
  commitWithoutNavigation: (
    _epicId: string,
    _tabId: string,
    prepare: () => unknown,
  ) => prepare(),
  openTileReportingPlacement: (
    intent: unknown,
    navigateNested: (typeof tileNavigationMocks.navigationSeams)[number],
  ) => {
    tileNavigationMocks.navigationSeams.push(navigateNested);
    tileNavigationMocks.openTile(intent);
    return { target: null, placement: { kind: "not-placed" } };
  },
}));

vi.mock("sonner", () => {
  const toast = Object.assign(
    (message: string) => {
      testState.toastCalls.push(message);
    },
    {
      error: vi.fn(),
      info: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
    },
  );
  return { toast };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => testState.navigate,
  useRouter: () => ({
    history: {},
    state: { location: { pathname: testState.routerPathname } },
  }),
}));

vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () =>
    testState.nestedFocusEnabled ? { kind: "persistent-history" } : null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => epicHandle,
}));

vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  const useEpicCanvasStore = Object.assign(
    <T,>(selector: (store: CanvasStoreSlice) => T): T =>
      testState.useRealCanvasStore
        ? selector(actual.useEpicCanvasStore.getState())
        : selector(testState.canvasStore),
    {
      getState: () =>
        testState.useRealCanvasStore
          ? actual.useEpicCanvasStore.getState()
          : testState.canvasStore,
    },
  );
  // Keeps one identity while the fixture does, as the store's own state does.
  // A fresh object per render would re-fire the sweep on any rerender, which
  // hides a dependency the effect is missing.
  let fakeCanvas: {
    readonly root: TileLayoutNode | null;
    readonly activePaneId: string | null;
    readonly tilesByInstanceId: Readonly<Record<string, EpicCanvasTileRef>>;
    readonly sizesByGroupId: Readonly<Record<string, never>>;
  } | null = null;
  function readFakeCanvas() {
    if (
      fakeCanvas?.root !== testState.canvasRoot ||
      fakeCanvas.activePaneId !== testState.canvasActivePaneId ||
      fakeCanvas.tilesByInstanceId !== testState.canvasTiles
    ) {
      fakeCanvas = {
        root: testState.canvasRoot,
        activePaneId: testState.canvasActivePaneId,
        tilesByInstanceId: testState.canvasTiles,
        sizesByGroupId: {},
      };
    }
    return fakeCanvas;
  }
  return {
    ...actual,
    useActiveEpicArtifactId: (tabId: string) =>
      testState.useRealCanvasStore
        ? actual.useActiveEpicArtifactId(tabId)
        : testState.activeArtifactId,
    useEpicCanvas: (tabId: string) =>
      testState.useRealCanvasStore
        ? actual.useEpicCanvas(tabId)
        : readFakeCanvas(),
    useEpicCanvasStore,
    useEpicTab: (tabId: string) =>
      testState.useRealCanvasStore ? actual.useEpicTab(tabId) : null,
  };
});

vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRecency: () => testState.nodeRecency,
  useEpicArtifactRecords: () => testState.records,
  useEpicChatRecordListAuthoritative: () =>
    testState.chatRecordListAuthoritative,
  useEpicChatRecordListFailed: () => testState.chatRecordListFailed,
  useEpicLastFocusedArtifactId: () => testState.lastFocusedNodeId,
  useEpicSnapshotLoaded: () => testState.snapshotLoaded,
  useEpicShown: () => testState.snapshotLoaded,
  useEpicTitle: () => "",
}));

// The host whose projection feeds `records` - the Epic session's (the canvas
// host), which is the policing identity `isTileRefRecordLive` judges against.
// This suite used to seed the app-wide read; the sync no longer reads it.
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => testState.sessionHostId,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => testState.sessionHostId,
}));

// The directory the landing reads, as the sidebar row's reachability does, to
// choose between the owner's live chat and its published copy. A host absent
// here is one the directory does not list: unreachable.
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-registry")
      >();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) =>
        testState.hostDirectory[hostId] ?? null,
    };
  },
);

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/lib/epic-auto-open", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-auto-open")>();
  const stubbedLanding = (record: typeof testState.autoOpenTarget) => {
    if (record === null) return null;
    return { kind: "record", record };
  };
  return {
    resolveAutoOpenTarget: (
      ...args: Parameters<typeof actual.resolveAutoOpenTarget>
    ) =>
      testState.useRealResolver
        ? actual.resolveAutoOpenTarget(...args)
        : stubbedLanding(testState.autoOpenTarget),
  };
});

// The reap effect's same-host cloud-known exemption reads these two -
// stubbed at the hook boundary, same reason as every
// other seam in this provider-less suite.
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const directory = {
    findById: (hostId: string) => testState.hostDirectory[hostId] ?? null,
    onChange: () => ({ dispose: () => undefined }),
    hasConcludedDiscovery: () => true,
    hasFailedDiscovery: () => false,
  };
  return {
    ...actual,
    useHostClient: () => null,
    useHostBinding: () => (testState.poolConfigured ? { directory } : null),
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
        testState.poolConfigured
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

vi.mock("@/hooks/environment/use-environment-arms", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChatState: () => ({
    chats: testState.cloudArmRows,
    settled: testState.cloudArmSettled,
  }),
}));

// A SETTLED, successful list - the sweep under test refuses to run until the
// cloud list has produced an answer that can AUTHORIZE it (success,
// `E_HOST_UNSUPPORTED`, or a disabled query), because an in-flight or
// transiently failed list reads every cloud row as absent and would reap the
// never-adopted same-host chat the exemption exists for. A stub that enumerates only the flags its
// consumer read when it was written answers `undefined` for `isSuccess`, which
// that gate takes as "still in flight" - the sweep then never runs at all and
// every assertion about it times out instead of failing on its subject. Rows
// are whole `CloudChatSummary` values for the same reason: the next field a
// consumer starts reading fails `compile` here rather than silently reading
// `undefined`.
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => {
  // Keeps one identity while the fixture does, as the query's own `data` does.
  // A fresh object per render would re-fire the sweep on any rerender, which
  // hides a dependency the effect is missing.
  let fakeCloudChats: {
    readonly key: string;
    readonly data: { readonly chats: ReadonlyArray<CloudChatSummary> };
  } | null = null;
  function readFakeCloudChats(): {
    readonly chats: ReadonlyArray<CloudChatSummary>;
  } {
    const key = JSON.stringify([
      [...testState.cloudChatIds],
      [...testState.cloudCollaboratorChatIds],
      testState.cloudOwnerHostId,
      testState.cloudChatActivity,
      testState.cloudChatParents,
      testState.cloudChatKinds,
    ]);
    if (fakeCloudChats?.key !== key) {
      fakeCloudChats = {
        key,
        data: {
          chats: [
            ...[...testState.cloudChatIds].map((chatId) =>
              cloudRow(chatId, true),
            ),
            ...[...testState.cloudCollaboratorChatIds].map((chatId) =>
              cloudRow(chatId, false),
            ),
          ],
        },
      };
    }
    return fakeCloudChats.data;
  }
  const cloudChatListErrors: Readonly<
    Record<TestState["cloudChatListFault"], { readonly code: string } | null>
  > = {
    none: null,
    disabled: null,
    failed: { code: "E_INTERNAL" },
    unsupported: { code: "E_HOST_UNSUPPORTED" },
  };
  return {
    useCloudChatList: () => ({
      data: readFakeCloudChats(),
      // `isEnabled` too: the sweep asks `cloudChatListAuthorizesRecordSweep`,
      // which reads a DISABLED query as authorizing (nothing will answer it).
      // A stub omitting this answers `undefined`, which that predicate reads
      // as disabled - the gate would then be open in every test whatever the
      // other flags said.
      isEnabled: testState.cloudChatListFault !== "disabled",
      isSuccess:
        testState.cloudChatListAnswered &&
        testState.cloudChatListFault === "none",
      isError:
        testState.cloudChatListFault === "failed" ||
        testState.cloudChatListFault === "unsupported",
      isPending: !testState.cloudChatListAnswered,
      isFetching: false,
      error: cloudChatListErrors[testState.cloudChatListFault],
      refetch: testState.refetchCloudChats,
    }),
    // The verdict the list above would have been gated on in production. Read
    // straight from `testState` so a test can model `unverified` (`false`)
    // without the query mock above having to fake a disabled state - the two
    // are DIFFERENT reasons a real query disables and the sweep guard must
    // tell them apart (see `cloudChatListAuthorizesRecordSweep` below).
    useCloudChatHasCloudAuthorization: () => testState.cloudAuthorized,
    useCloudChatViewerId: () => testState.viewerUserId,
    isCloudChatListSettled: (
      query: {
        readonly isEnabled: boolean;
        readonly isSuccess: boolean;
        readonly isError: boolean;
      },
      cloudAuthorized: boolean,
    ) => {
      if (!cloudAuthorized) return false;
      return !query.isEnabled || query.isSuccess || query.isError;
    },
    cloudChatListAuthorizesRecordSweep: (
      query: {
        readonly isEnabled: boolean;
        readonly isSuccess: boolean;
        readonly isError: boolean;
        readonly error: { readonly code: string } | null;
      },
      cloudAuthorized: boolean,
    ) => {
      if (!cloudAuthorized) return false;
      return (
        !query.isEnabled ||
        query.isSuccess ||
        (query.isError && query.error?.code === "E_HOST_UNSUPPORTED")
      );
    },
  };
});

/**
 * The route-sync hook asks the index lane's questions through Query, which the
 * app always provides: every mount here gets this test's own client.
 */
let routeQueryClient: QueryClient | null = null;

afterEach(() => {
  routeQueryClient?.clear();
  routeQueryClient = null;
});

function renderHook<Result, Props>(
  callback: (props: Props) => Result,
  options: RenderHookOptions<Props>,
): RenderHookResult<Result, Props> {
  routeQueryClient ??= createAppQueryClient();
  const client = routeQueryClient;
  const Inner = options.wrapper;
  return renderHookBare(callback, {
    ...options,
    wrapper: (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={client}>
        <PersonMembersContext.Provider value={resolveTestMember}>
          {Inner === undefined ? (
            props.children
          ) : (
            <Inner>{props.children}</Inner>
          )}
        </PersonMembersContext.Provider>
      </QueryClientProvider>
    ),
  });
}

const resolveTestMember = (userId: string) =>
  testState.membersByUserId[userId] ?? null;

const EPIC_ID = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
const TAB_ID = "route-sync-tab";
const THREAD_FOCUS_INTENT: EpicRouteFocusIntent = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  focusedAt: 123,
  focusArtifactId: "artifact-1",
  focusAgentPublicId: undefined,
  focusThreadId: "thread-1",
  focusPaneId: undefined,
  focusTileInstanceId: undefined,
};

function resetStores(): void {
  testState.epicStoreListeners.clear();
  clearCommentEditorRegistryForTests();
  resetNestedRouteDomFocusForTests();
  resetNestedFocusNavigationIntentsForTests();
  resetPaneActivationFocusIntentsForTests();
  window.localStorage.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
    commentsPanelRevealedByTabId: {},
    localRootCreatePendingByEpicPanel: {},
    acknowledgedRootCreatePendingByEpicPanel: {},
  });
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
  testState.activeArtifactId = null;
  testState.sessionHostId = "host-1";
  testState.nestedFocusEnabled = false;
  testState.useRealCanvasStore = false;
  testState.useRealResolver = false;
  testState.navigate.mockClear();
  testState.canvasActivePaneId = null;
  testState.autoOpenTarget = {
    id: "artifact-1",
    type: "spec",
    name: "Focused artifact",
  };
  testState.canvasRoot = null;
  testState.canvasTiles = {};
  testState.records = [];
  testState.cloudChatIds = new Set();
  testState.cloudCollaboratorChatIds = new Set();
  testState.chatRecordListAuthoritative = true;
  testState.chatRecordListFailed = false;
  testState.cloudChatListAnswered = true;
  testState.cloudChatListFault = "none";
  testState.snapshotLoaded = true;
  testState.refetchCloudChats.mockClear();
  testState.cloudArmRows = [];
  testState.cloudArmSettled = true;
  testState.poolConfigured = false;
  testState.cloudOwnerHostId = "owner-host";
  testState.cloudChatActivity = {};
  testState.cloudChatParents = {};
  testState.cloudChatKinds = {};
  testState.nodeRecency = {};
  testState.hostDirectory = {};
  testState.lastFocusedNodeId = null;
  testState.cloudAuthorized = true;
  testState.viewerUserId = "user-viewer";
  testState.membersByUserId = {};
  testState.toastCalls.length = 0;
  resetNotifiedRemovedArtifactsForTests();
  resetNegotiatedStreamVersions();
  vi.mocked(testState.canvasStore.renameTab).mockClear();
  tileNavigationMocks.openTile.mockClear();
  tileNavigationMocks.navigationSeams.length = 0;
  testState.routerPathname = `/epics/${EPIC_ID}/${TAB_ID}`;
  vi.mocked(testState.canvasStore.applyNestedRouteFocus).mockClear();
  vi.mocked(testState.canvasStore.closeCanvasTab).mockClear();
  vi.mocked(testState.canvasStore.retireChatTileInstances).mockClear();
  vi.mocked(testState.canvasStore.replaceArtifactTileInTab).mockClear();
  Object.assign(testState.canvasStore, {
    closedTilePayloadsByTabId: {},
    pendingCreateArtifactIds: new Set<string>(),
    selfDeletedArtifactIds: new Set<string>(),
  });
  forgetListedSandboxStates();
  testState.openEpicState.setLastFocusedArtifactId.mockClear();
  testState.openEpicState.setLastFocusedThreadId.mockClear();
  testState.openEpicState = {
    ...testState.openEpicState,
    chats: { byId: {}, allIds: [] },
    chatListCoverage: "whole",
    chatRetractions: {},
    absentIds: new Set<string>(),
    confirmedChatDeletions: [],
    chatRecordHeads: {},
    artifacts: { byId: {}, allIds: [] },
    deletedArtifacts: { byId: {}, allIds: [] },
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    ordinaryTeamCensusHostId: null,
    chatRecords: { byId: {}, allIds: [] },
    chatRecordListAuthoritative: false,
    hostTransportStatus: "closed",
    snapshotLoaded: false,
    accessLost: false,
    permissionRole: null,
    recordStandIns: EMPTY_RECORD_STAND_INS,
  };
  useTabRecoveryHistory.setState({ entries: [], ready: true });
}

function PaneActivationOriginBoundary(props: { readonly children: ReactNode }) {
  const activation = usePaneActivationOwnership({
    active: false,
    activate: () => undefined,
  });
  return (
    <div
      onFocusCapture={activation.onFocusCapture}
      onPointerCancelCapture={activation.onPointerCancelCapture}
      onPointerDownCapture={activation.onPointerDownCapture}
    >
      {props.children}
    </div>
  );
}

function specTile(
  id: string,
  instanceId: string,
  name: string,
): EpicCanvasTileRef {
  return {
    id,
    instanceId,
    type: "spec",
    name,
    hostId: "host-1",
  };
}

function setSinglePaneCanvas(
  paneId: string,
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activeTabId: string | null,
): void {
  testState.canvasActivePaneId = paneId;
  testState.canvasRoot = {
    kind: "pane",
    id: paneId,
    tabInstanceIds: tabs.map((tab) => tab.instanceId),
    activeTabId,
    previewTabId: null,
    activationHistory: activeTabId === null ? [] : [activeTabId],
  };
  testState.canvasTiles = Object.fromEntries(
    tabs.map((tab) => [tab.instanceId, tab]),
  );
}

function canvasWithSingleTile(tile: EpicCanvasTileRef): EpicCanvasState {
  return {
    root: {
      kind: "pane",
      id: "recovery-pane",
      tabInstanceIds: [tile.instanceId],
      activeTabId: tile.instanceId,
      previewTabId: null,
      activationHistory: [tile.instanceId],
    },
    activePaneId: "recovery-pane",
    tilesByInstanceId: { [tile.instanceId]: tile },
    sizesByGroupId: {},
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSearchUpdater(
  value: unknown,
): value is (prev: Readonly<Record<string, unknown>>) => unknown {
  return typeof value === "function";
}

function isStateUpdater(
  value: unknown,
): value is (prev: Readonly<Record<string, unknown>>) => unknown {
  return typeof value === "function";
}

function lastNavigateOptions(): Readonly<Record<string, unknown>> {
  const call = testState.navigate.mock.calls.at(-1);
  if (call === undefined) throw new Error("expected navigate call");
  const options: unknown = call[0];
  if (!isRecord(options)) throw new Error("expected navigate options");
  return options;
}

type RealCanvasStore =
  typeof import("@/stores/epics/canvas/store").useEpicCanvasStore;

interface RealCanvasHarness {
  readonly store: RealCanvasStore;
  readonly tabId: string;
  readonly mount: (intent: EpicRouteFocusIntent) => {
    readonly rerender: (intent: EpicRouteFocusIntent) => void;
    readonly unmount: () => void;
  };
}

function routeIntent(
  tabId: string,
  focusPaneId: string | undefined,
  focusTileInstanceId: string | undefined,
): EpicRouteFocusIntent {
  return {
    epicId: EPIC_ID,
    tabId,
    focusedAt: undefined,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    focusPaneId,
    focusTileInstanceId,
  };
}

function cloudRow(
  chatId: string,
  isOwnedByViewer: boolean,
): CloudChatSummaryV13 {
  return {
    ...(testState.cloudChatKinds[chatId] ?? {}),
    identity: {
      taskId: EPIC_ID,
      chatId,
      ownerUserId: isOwnedByViewer ? "user-1" : "collaborator-1",
    },
    ownerHostId: testState.cloudOwnerHostId,
    createdAt: 1,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: testState.cloudChatParents[chatId] ?? null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: testState.cloudChatActivity[chatId] ?? 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer,
  };
}

/** {@link cloudRow} of a chat with a copy in Traycer cloud. */
function savedCloudRow(
  chatId: string,
  isOwnedByViewer: boolean,
): CloudChatSummaryV13 {
  return {
    ...cloudRow(chatId, isOwnedByViewer),
    headSha256: "a".repeat(64),
    publishedAt: 1,
    throughRecordSeq: 1,
  };
}

function landingRecord(id: string, type: "chat" | "html" | "spec") {
  return { id, type, name: id, parentId: null, hostId: "host-1" };
}

function openedTileRefs(): ReadonlyArray<EpicCanvasTileRef> {
  return tileNavigationMocks.openTile.mock.calls.map(([intent]) => {
    const { node } = intent as { readonly node: EpicCanvasTileRef };
    return node;
  });
}

function openedTileIds(): ReadonlyArray<string> {
  return tileNavigationMocks.openTile.mock.calls.map(([intent]) => {
    const { node } = intent as { readonly node: EpicCanvasTileRef };
    return node.id;
  });
}

function settledBotChat(id: string): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    pendingMove: false,
    chatKind: "bot",
    createdAt: 1,
    updatedAt: 1,
    userId: "user-1",
    ownedByViewer: true,
    hostId: "host-1",
    isTitleEditedByUser: false,
    docResident: false,
    settings: null,
    archivedAt: null,
  };
}

/** The task's chat records as the open task's store holds them. */
function holdTaskChats(chats: ReadonlyArray<ChatProjection>): void {
  testState.openEpicState = {
    ...testState.openEpicState,
    chats: {
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      allIds: chats.map((chat) => chat.id),
    },
  };
}

/** The task's list states a copy of `chatId` in Traycer cloud. */
function holdSavedCopy(
  ownerUserId: string,
  hostId: string,
  chatId: string,
): void {
  testState.openEpicState = {
    ...testState.openEpicState,
    chatRecordHeads: {
      [chatRecordKey(ownerUserId, hostId, chatId)]: {
        headSha256: "a".repeat(64),
        publishedAt: 1,
        throughRecordSeq: 1,
      },
    },
  };
}

/** The chat migration's result on the session host's status lane. */
function holdMigrationResult(result: Partial<ChatMigrationResult>): void {
  testState.openEpicState = {
    ...testState.openEpicState,
    chatMigration: {
      ...EMPTY_CHAT_MIGRATION_SLICE,
      generation: "generation-1",
      seq: 1,
      result: {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
        ...result,
      },
    },
  };
}

/** A top-level chat of this host with no kind, as an old bot is. */
function kindlessBotChat(id: string): ChatProjection {
  return { ...settledBotChat(id), chatKind: undefined };
}

/** The chats open in the tab's bots pane, or `null` when it has none. */
function botsPaneChatIds(
  store: RealCanvasStore,
  tabId: string,
): ReadonlyArray<string> | null {
  const canvas = store.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const pane = findPaneByRole(canvas.root, "bots");
  if (pane === null) return null;
  return pane.tabInstanceIds.map(
    (instanceId) => canvas.tilesByInstanceId[instanceId]?.id ?? instanceId,
  );
}

/**
 * A reload as the store itself lives through it: the persisted slice, through
 * JSON, merged over a fresh initial state, so whatever the store does not
 * persist returns to its initial value.
 */
function reloadCanvasStore(store: RealCanvasStore): void {
  const { partialize, merge } = store.persist.getOptions();
  if (partialize === undefined || merge === undefined) {
    throw new Error("Expected the canvas store to persist and merge a slice");
  }
  const persisted: unknown = JSON.parse(
    JSON.stringify(partialize(store.getState())),
  );
  act(() => {
    store.setState(merge(persisted, store.getInitialState()), true);
  });
}

function activePaneIdOf(store: RealCanvasStore, tabId: string): string {
  const paneId = store.getState().canvasByTabId[tabId]?.activePaneId;
  if (paneId === null || paneId === undefined) {
    throw new Error("Expected an active pane");
  }
  return paneId;
}

async function withRealCanvas(
  title: string,
  run: (harness: RealCanvasHarness) => void | Promise<void>,
): Promise<void> {
  const { useEpicCanvasStore: store } = await vi.importActual<
    typeof import("@/stores/epics/canvas/store")
  >("@/stores/epics/canvas/store");
  const unmounts: Array<() => void> = [];
  try {
    testState.nestedFocusEnabled = true;
    testState.useRealCanvasStore = true;
    store.setState(store.getInitialState(), true);
    const tabId = store.getState().openEpicTab(EPIC_ID, title);
    await run({
      store,
      tabId,
      mount: (intent) => {
        const hook = renderHook(
          (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
          { initialProps: intent },
        );
        unmounts.push(hook.unmount);
        return hook;
      },
    });
  } finally {
    for (const unmount of unmounts) unmount();
    testState.useRealCanvasStore = false;
    store.setState(store.getInitialState(), true);
  }
}

function lastNavigateSearchPatch(): Readonly<Record<string, unknown>> {
  const call = testState.navigate.mock.calls.at(-1);
  if (call === undefined) throw new Error("expected navigate call");
  const options: unknown = call[0];
  if (!isRecord(options)) throw new Error("expected navigate options");
  const search = options.search;
  if (!isSearchUpdater(search)) {
    throw new Error("expected search updater");
  }
  const result: unknown = search({});
  if (!isRecord(result)) throw new Error("expected search patch result");
  return result;
}

/**
 * The applied-nested-target focus restore runs inside a `requestAnimationFrame`.
 * Await two frames (wrapped in `act` so React state settles) to let that
 * scheduled `.focus()` land before asserting.
 */
async function flushFocusRestore(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });
  });
}

describe("useEpicRouteSynchronization", () => {
  beforeEach(resetStores);
  afterEach(resetStores);

  it("canonicalizes a desktop route with no nested params to the current canvas focus", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(lastNavigateSearchPatch()).toMatchObject({
      focusPaneId: "pane-current",
      focusTileInstanceId: "tile-current",
    });
    expect(testState.navigate.mock.calls.at(-1)?.[0]).toMatchObject({
      to: "/epics/$epicId/$tabId",
      params: { epicId: EPIC_ID, tabId: TAB_ID },
      replace: true,
    });
  });

  it("lets legacy artifact focus resolve before canonicalizing missing nested params", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-existing",
      [specTile("artifact-existing", "tile-existing", "Existing artifact")],
      "tile-existing",
    );

    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          ...THREAD_FOCUS_INTENT,
          focusThreadId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: TAB_ID },
          gesture: "single",
          placement: null,
          dedupe: true,
          source: "deep_link",
          node: expect.objectContaining({
            id: "artifact-1",
            type: "spec",
            name: "Focused artifact",
          }) as EpicCanvasTileRef,
        }),
      );
    });
    expect(testState.navigate).not.toHaveBeenCalled();

    testState.activeArtifactId = "artifact-1";
    setSinglePaneCanvas(
      "pane-focused",
      [specTile("artifact-1", "tile-focused", "Focused artifact")],
      "tile-focused",
    );
    hook.rerender({
      ...THREAD_FOCUS_INTENT,
      focusThreadId: undefined,
    });

    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(lastNavigateSearchPatch()).toMatchObject({
      focusPaneId: "pane-focused",
      focusTileInstanceId: "tile-focused",
    });
  });

  it("reopens a closed chat for an explicit notification focus", async () => {
    testState.autoOpenTarget = {
      id: "chat-notified",
      type: "chat",
      name: "Notified chat",
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: 904,
          focusArtifactId: "chat-notified",
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: TAB_ID },
          gesture: "single",
          placement: null,
          dedupe: true,
          source: "deep_link",
          node: expect.objectContaining({
            id: "chat-notified",
            type: "chat",
            name: "Notified chat",
          }) as EpicCanvasTileRef,
        }),
      );
    });
  });

  it("applies valid nested params with the raw canvas focus action", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [
        specTile("artifact-a", "tile-a", "Artifact A"),
        specTile("artifact-b", "tile-b", "Artifact B"),
      ],
      "tile-a",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: "pane-current",
          focusTileInstanceId: "tile-b",
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.applyNestedRouteFocus).toHaveBeenCalledWith(
        TAB_ID,
        {
          paneId: "pane-current",
          tileInstanceId: "tile-b",
        },
      );
    });
    expect(testState.navigate).not.toHaveBeenCalled();
    expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
  });

  it("does not let a stale route target undo an in-flight local pane navigation", () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [
        specTile("artifact-a", "tile-a", "Artifact A"),
        specTile("artifact-b", "tile-b", "Artifact B"),
      ],
      "tile-b",
    );
    beginNestedFocusNavigation(EPIC_ID, TAB_ID, {
      paneId: "pane-current",
      tileInstanceId: "tile-b",
    });

    const view = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: "pane-current",
          focusTileInstanceId: "tile-a",
        },
      },
    );

    expect(testState.canvasStore.applyNestedRouteFocus).not.toHaveBeenCalled();

    view.rerender({
      epicId: EPIC_ID,
      tabId: TAB_ID,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: "pane-current",
      focusTileInstanceId: "tile-b",
    });

    expect(
      shouldDeferNestedRouteApplication(EPIC_ID, TAB_ID, {
        paneId: "pane-current",
        tileInstanceId: "tile-b",
      }),
    ).toBe(false);
    expect(testState.canvasStore.applyNestedRouteFocus).not.toHaveBeenCalled();
  });

  it("reapplies the route target when an optimistic navigation never commits", async () => {
    vi.useFakeTimers();
    let unmountHook: (() => void) | null = null;
    const { useEpicCanvasStore: realCanvasStore } = await vi.importActual<
      typeof import("@/stores/epics/canvas/store")
    >("@/stores/epics/canvas/store");
    try {
      testState.nestedFocusEnabled = true;
      testState.useRealCanvasStore = true;
      testState.records = [{ id: "artifact-a" }, { id: "artifact-b" }];
      realCanvasStore.setState(realCanvasStore.getInitialState(), true);
      const realStore = realCanvasStore.getState();
      const realTabId = realStore.openEpicTab(EPIC_ID, "Route retry");
      realStore.openTileInTab(
        realTabId,
        specTile("artifact-a", "tile-a", "Artifact A"),
      );
      realStore.openTileInTab(
        realTabId,
        specTile("artifact-b", "tile-b", "Artifact B"),
      );
      const before = realCanvasStore.getState().canvasByTabId[realTabId];
      if (before === undefined) throw new Error("Expected seeded canvas");
      const paneId = before.activePaneId;
      if (paneId === null) throw new Error("Expected seeded active pane");
      expect(getCurrentNestedFocusTarget(before)).toEqual({
        paneId,
        tileInstanceId: "tile-b",
      });
      beginNestedFocusNavigation(EPIC_ID, realTabId, {
        paneId,
        tileInstanceId: "tile-b",
      });

      const view = renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: realTabId,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: paneId,
            focusTileInstanceId: "tile-a",
          },
        },
      );
      unmountHook = view.unmount;

      const deferred = realCanvasStore.getState().canvasByTabId[realTabId];
      if (deferred === undefined) throw new Error("Expected deferred canvas");
      expect(getCurrentNestedFocusTarget(deferred)).toEqual({
        paneId,
        tileInstanceId: "tile-b",
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });

      const applied = realCanvasStore.getState().canvasByTabId[realTabId];
      if (applied === undefined) throw new Error("Expected applied canvas");
      expect(getCurrentNestedFocusTarget(applied)).toEqual({
        paneId,
        tileInstanceId: "tile-a",
      });
    } finally {
      unmountHook?.();
      testState.useRealCanvasStore = false;
      realCanvasStore.setState(realCanvasStore.getInitialState(), true);
      vi.useRealTimers();
    }
  });

  it("treats a pane-only route as applied when the active pane contains a tile", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: "pane-current",
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).not.toHaveBeenCalled();
      expect(
        testState.canvasStore.applyNestedRouteFocus,
      ).not.toHaveBeenCalled();
    });
  });

  it("treats mismatched legacy artifact fields as inert when nested params are present", async () => {
    testState.nestedFocusEnabled = true;
    testState.activeArtifactId = "artifact-current";
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          ...THREAD_FOCUS_INTENT,
          focusPaneId: "pane-current",
          focusTileInstanceId: "tile-current",
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).not.toHaveBeenCalled();
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
      expect(
        testState.openEpicState.setLastFocusedArtifactId,
      ).not.toHaveBeenCalledWith("artifact-1");
      expect(
        testState.openEpicState.setLastFocusedThreadId,
      ).not.toHaveBeenCalled();
      expect(useLeftPanelStore.getState().isCommentsPanelRevealed(TAB_ID)).toBe(
        false,
      );
      expect(
        useCommentThreadsStore.getState().activeByEpicId[EPIC_ID],
      ).toBeUndefined();
    });
  });

  it("recovers a stale current nested route to the current valid focus", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: "pane-current",
          focusTileInstanceId: "tile-stale",
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(lastNavigateSearchPatch()).toMatchObject({
      focusPaneId: "pane-current",
      focusTileInstanceId: "tile-current",
    });
    expect(testState.canvasStore.applyNestedRouteFocus).not.toHaveBeenCalled();
  });

  it("clears stale nested params when no valid current focus exists", async () => {
    testState.nestedFocusEnabled = true;
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-empty",
      tabInstanceIds: [],
      activeTabId: null,
      previewTabId: null,
      activationHistory: [],
    };
    testState.canvasActivePaneId = "pane-missing";
    testState.canvasTiles = {};

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: "pane-stale",
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(lastNavigateSearchPatch()).toMatchObject({
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
    expect(testState.canvasStore.applyNestedRouteFocus).not.toHaveBeenCalled();
  });

  it("reveals and activates comments for a focused thread deep link", async () => {
    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: THREAD_FOCUS_INTENT,
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: TAB_ID },
          gesture: "single",
          placement: null,
          dedupe: true,
          source: "deep_link",
          node: expect.objectContaining({
            id: "artifact-1",
            type: "spec",
            name: "Focused artifact",
          }) as EpicCanvasTileRef,
        }),
      );
    });

    testState.activeArtifactId = "artifact-1";
    hook.rerender(THREAD_FOCUS_INTENT);

    await waitFor(() =>
      expect(
        testState.openEpicState.setLastFocusedThreadId,
      ).toHaveBeenCalledWith("thread-1"),
    );

    await waitFor(() => {
      expect(useLeftPanelStore.getState().isCommentsPanelRevealed(TAB_ID)).toBe(
        true,
      );
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        "thread-1",
      );
    });
  });

  it.each(["html", "canvas"] as const)(
    "activates a focused thread deep link on a %s artifact without opening the comments sidebar",
    async (type) => {
      // Their threads open in place on the frame, so there is no comments panel
      // to bring forward.
      testState.autoOpenTarget = null;
      testState.activeArtifactId = "artifact-1";
      testState.records = [{ id: "artifact-1", type }];
      renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        { initialProps: THREAD_FOCUS_INTENT },
      );

      await waitFor(() => {
        expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
          "thread-1",
        );
      });
      const leftPanel = useLeftPanelStore.getState();
      expect(leftPanel.isCommentsPanelRevealed(TAB_ID)).toBe(false);
      expect(leftPanel.activePanelIdByTabId[TAB_ID]).toBeUndefined();
      expect(leftPanel.mainCollapsedByTabId[TAB_ID]).toBeUndefined();
    },
  );

  it("reveals a deep-linked html thread when its view registers after the link landed", async () => {
    testState.autoOpenTarget = null;
    testState.activeArtifactId = "artifact-1";
    testState.records = [{ id: "artifact-1", type: "html" }];
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: THREAD_FOCUS_INTENT },
    );
    await waitFor(() => {
      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        "thread-1",
      );
    });
    expect(
      useCommentThreadsStore.getState().flashByEpicId[EPIC_ID]?.threadId,
    ).toBe("thread-1");

    // The frame's bridge is not ready on first registration, ready on the next.
    const reveal = vi.fn((_threadId: string) => reveal.mock.calls.length > 1);
    registerCommentEditor({
      epicId: EPIC_ID,
      artifactId: "artifact-1",
      tileId: "tile-1",
      isActive: true,
      reveal,
    });
    registerCommentEditor({
      epicId: EPIC_ID,
      artifactId: "artifact-1",
      tileId: "tile-1",
      isActive: true,
      reveal,
    });

    expect(reveal).toHaveBeenCalledTimes(2);
    expect(reveal).toHaveBeenLastCalledWith("thread-1");
  });

  it("does not queue an anchor reveal for a spec deep link", async () => {
    testState.autoOpenTarget = null;
    testState.activeArtifactId = "artifact-1";
    testState.records = [{ id: "artifact-1", type: "spec" }];
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: THREAD_FOCUS_INTENT },
    );
    await waitFor(() => {
      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        "thread-1",
      );
    });

    const reveal = vi.fn(() => true);
    registerCommentEditor({
      epicId: EPIC_ID,
      artifactId: "artifact-1",
      tileId: "tile-1",
      isActive: true,
      reveal,
    });

    expect(reveal).not.toHaveBeenCalled();
  });

  it("still reveals the comments sidebar for a focused thread on a spec artifact record", async () => {
    testState.autoOpenTarget = null;
    testState.activeArtifactId = "artifact-1";
    testState.records = [{ id: "artifact-1", type: "spec" }];
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: THREAD_FOCUS_INTENT },
    );

    await waitFor(() => {
      expect(useLeftPanelStore.getState().isCommentsPanelRevealed(TAB_ID)).toBe(
        true,
      );
      expect(useLeftPanelStore.getState().getActivePanelId(TAB_ID)).toBe(
        "comments",
      );
    });
  });

  it("does not reuse focused-thread dedupe keys across epics", async () => {
    testState.autoOpenTarget = null;
    testState.activeArtifactId = "artifact-1";
    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: THREAD_FOCUS_INTENT,
      },
    );

    await waitFor(() => {
      expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
        "thread-1",
      );
    });

    hook.rerender({
      ...THREAD_FOCUS_INTENT,
      epicId: "route-sync-epic-b",
      tabId: "route-sync-tab-b",
    });

    await waitFor(() => {
      expect(
        useLeftPanelStore
          .getState()
          .isCommentsPanelRevealed("route-sync-tab-b"),
      ).toBe(true);
      expect(
        useCommentThreadsStore.getState().activeByEpicId["route-sync-epic-b"],
      ).toBe("thread-1");
    });
  });

  it("commits a legacy focus deep-link landing with a route replace, not a push", async () => {
    testState.nestedFocusEnabled = true;
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          ...THREAD_FOCUS_INTENT,
          focusThreadId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.navigationSeams).toHaveLength(1);
    });
    testState.navigate.mockClear();

    // Run the seam the executor was handed, exactly as `executeTileOpen` does.
    tileNavigationMocks.navigationSeams[0](EPIC_ID, TAB_ID, () => ({
      paneId: "pane-1",
      tileInstanceId: "tile-1",
    }));

    // Landing on the deep link IS the history entry; pushing a second one
    // would make Back a two-press affair for a single navigation.
    expect(testState.navigate.mock.calls.at(-1)?.[0]).toMatchObject({
      to: "/epics/$epicId/$tabId",
      params: { epicId: EPIC_ID, tabId: TAB_ID },
      replace: true,
    });
  });

  it("does not yank the router when the surface is a background epic", async () => {
    testState.nestedFocusEnabled = true;
    // The user is looking at ANOTHER epic tab; a focus write here would pull
    // the router away from it.
    testState.routerPathname = "/epics/other-epic/other-tab";
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          ...THREAD_FOCUS_INTENT,
          focusThreadId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.navigationSeams).toHaveLength(1);
    });
    testState.navigate.mockClear();

    const focusTarget = tileNavigationMocks.navigationSeams[0](
      EPIC_ID,
      TAB_ID,
      () => ({ paneId: "pane-1", tileInstanceId: "tile-1" }),
    );

    // The focus still commits into the canvas - only the URL write is gated.
    expect(focusTarget).toEqual({
      paneId: "pane-1",
      tileInstanceId: "tile-1",
    });
    expect(testState.navigate).not.toHaveBeenCalled();
  });

  it("does not reuse auto-open dedupe keys across epics", async () => {
    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          ...THREAD_FOCUS_INTENT,
          focusThreadId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: TAB_ID },
          gesture: "single",
          placement: null,
          dedupe: true,
          source: "deep_link",
          node: expect.objectContaining({
            id: "artifact-1",
            type: "spec",
            name: "Focused artifact",
          }) as EpicCanvasTileRef,
        }),
      );
    });

    tileNavigationMocks.openTile.mockClear();
    hook.rerender({
      ...THREAD_FOCUS_INTENT,
      epicId: "route-sync-epic-b",
      tabId: "route-sync-tab-b",
      focusThreadId: undefined,
    });

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: "route-sync-tab-b" },
          gesture: "single",
          placement: null,
          dedupe: true,
          source: "deep_link",
          node: expect.objectContaining({
            id: "artifact-1",
            type: "spec",
            name: "Focused artifact",
          }) as EpicCanvasTileRef,
        }),
      );
    });
  });

  // A task opened for the first time on this machine: the snapshot lands with
  // no chat records (they come later, from the polled record list), so the
  // canvas seeds its empty opener pane first. That seeded pane is not a layout
  // to keep - the records' arrival still opens the auto-open target into it.
  it("auto-opens the target when the records arrive after the empty opener pane was seeded", async () => {
    testState.records = [];
    setSinglePaneCanvas("pane-opener", [], null);
    const intent: EpicRouteFocusIntent = {
      epicId: EPIC_ID,
      tabId: TAB_ID,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    };
    const hook = renderHook(
      (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
      { initialProps: intent },
    );
    expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

    testState.records = [{ id: "artifact-1" }];
    hook.rerender(intent);

    await waitFor(() => {
      expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { tabId: TAB_ID },
          source: "deep_link",
          node: expect.objectContaining({
            id: "artifact-1",
          }) as EpicCanvasTileRef,
        }),
      );
    });
    expect(tileNavigationMocks.openTile).toHaveBeenCalledTimes(1);
  });

  // The desktop shape of the case above: with nested route focus on, the
  // seeded opener pane is written into the route before the records arrive.
  it("auto-opens the target when the route already names the seeded opener pane", async () => {
    await withRealCanvas("Seeded canvas", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, undefined, undefined));

      hook.rerender(routeIntent(tabId, seededPaneId, undefined));
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.records = [{ id: "artifact-1" }];
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      await waitFor(() => {
        expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
          expect.objectContaining({
            target: { tabId },
            source: "deep_link",
            node: expect.objectContaining({
              id: "artifact-1",
            }) as EpicCanvasTileRef,
          }),
        );
      });
      expect(tileNavigationMocks.openTile).toHaveBeenCalledTimes(1);
    });
  });

  it("leaves a canvas the person emptied empty when the route names its pane", async () => {
    await withRealCanvas("Emptied canvas", async ({ store, tabId, mount }) => {
      testState.records = [{ id: "artifact-1" }];
      store
        .getState()
        .openTileInTab(
          tabId,
          specTile("artifact-existing", "tile-existing", "Existing artifact"),
        );
      const paneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, paneId, "tile-existing"));

      act(() => {
        store.getState().closeCanvasTab(tabId, paneId, "tile-existing");
      });
      expect(store.getState().canvasByTabId[tabId]?.tilesByInstanceId).toEqual(
        {},
      );

      hook.rerender(
        routeIntent(tabId, activePaneIdOf(store, tabId), undefined),
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
    });
  });

  // The record list has not answered yet when the last tile is closed, so the
  // empty pane left behind is the person's even though records come later.
  it("leaves a canvas emptied before the records arrived empty when they arrive", async () => {
    await withRealCanvas("Emptied early", async ({ store, tabId, mount }) => {
      testState.records = [];
      store
        .getState()
        .openTileInTab(
          tabId,
          specTile("artifact-existing", "tile-existing", "Existing artifact"),
        );
      const paneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, paneId, "tile-existing"));

      act(() => {
        store.getState().closeCanvasTab(tabId, paneId, "tile-existing");
      });
      hook.rerender(
        routeIntent(tabId, activePaneIdOf(store, tabId), undefined),
      );

      testState.records = [{ id: "artifact-1" }];
      hook.rerender(
        routeIntent(tabId, activePaneIdOf(store, tabId), undefined),
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
    });
  });

  // A layout restored with an empty root pane was never seeded by this
  // session: the tile is closed before the hook mounts, which leaves the same
  // unseeded empty pane a persisted layout would.
  it("leaves a restored empty pane empty when the records arrive", async () => {
    await withRealCanvas("Restored empty", async ({ store, tabId, mount }) => {
      testState.records = [];
      store
        .getState()
        .openTileInTab(
          tabId,
          specTile("artifact-existing", "tile-existing", "Existing artifact"),
        );
      act(() => {
        store
          .getState()
          .closeCanvasTab(tabId, activePaneIdOf(store, tabId), "tile-existing");
      });
      const restoredPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, restoredPaneId, undefined));

      testState.records = [{ id: "artifact-1" }];
      hook.rerender(routeIntent(tabId, restoredPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });

      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
    });
  });

  it("leaves the seeded opener pane empty once it has shared the canvas with another pane", async () => {
    await withRealCanvas("Shared canvas", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      expect(
        seededOpenerPaneId(store.getState().canvasByTabId[tabId]?.root ?? null),
      ).toBe(seededPaneId);
      const hook = mount(routeIntent(tabId, seededPaneId, undefined));

      const splitTarget = store
        .getState()
        .prepareSplitPaneEmptyFocusTarget(tabId, seededPaneId, "horizontal");
      if (splitTarget === null) throw new Error("Expected a split pane");
      const splitPaneId = splitTarget.paneId;
      expect(store.getState().canvasByTabId[tabId]?.root?.kind).toBe("group");
      hook.rerender(routeIntent(tabId, splitPaneId, undefined));

      act(() => {
        store.getState().prepareCloseCanvasPaneFocusTarget(tabId, splitPaneId);
      });
      const root = store.getState().canvasByTabId[tabId]?.root;
      expect(root).toMatchObject({
        kind: "pane",
        id: seededPaneId,
        tabInstanceIds: [],
      });
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      testState.records = [{ id: "artifact-1" }];
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });

      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
      expect(store.getState().canvasByTabId[tabId]?.root).not.toHaveProperty(
        "seededOpener",
      );
    });
  });

  it("opens the chat that arrives after a first batch the landing could not choose from", async () => {
    await withRealCanvas("First task", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, seededPaneId, undefined));

      testState.records = [{ id: "html-1" }];
      testState.autoOpenTarget = null;
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.records = [{ id: "html-1" }, { id: "chat-1" }];
      testState.autoOpenTarget = {
        id: "chat-1",
        type: "chat",
        name: "First chat",
      };
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      await waitFor(() => {
        expect(tileNavigationMocks.openTile).toHaveBeenCalledWith(
          expect.objectContaining({
            node: expect.objectContaining({
              id: "chat-1",
              type: "chat",
            }) as EpicCanvasTileRef,
          }),
        );
      });
      expect(tileNavigationMocks.openTile).toHaveBeenCalledTimes(1);
    });
  });

  it("seeds the bots pane when the task's bots arrive after the empty opener pane was seeded", async () => {
    await withRealCanvas("First task", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(botsPaneChatIds(store, tabId)).toBeNull();

      holdTaskChats([settledBotChat("bot-1")]);
      testState.records = [landingRecord("bot-1", "chat")];
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
    });
  });

  it("opens only the most recently updated bot of a task with no saved layout", async () => {
    await withRealCanvas("Several bots", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });

      holdTaskChats([
        { ...settledBotChat("bot-old"), updatedAt: 1 },
        { ...settledBotChat("bot-new"), updatedAt: 3 },
        { ...settledBotChat("bot-mid"), updatedAt: 2 },
      ]);
      testState.records = [
        landingRecord("bot-old", "chat"),
        landingRecord("bot-new", "chat"),
        landingRecord("bot-mid", "chat"),
      ];
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      expect(botsPaneChatIds(store, tabId)).toEqual(["bot-new"]);
    });
  });

  it("leaves out a terminal agent the host is still converting when it seeds the bots pane", async () => {
    await withRealCanvas("Moving agent", async ({ store, tabId, mount }) => {
      testState.records = [];
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const hook = mount(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });

      holdTaskChats([
        { ...settledBotChat("bot-1"), updatedAt: 1 },
        {
          ...settledBotChat("chat-moving"),
          chatKind: undefined,
          pendingMove: true,
          updatedAt: 5,
        },
      ]);
      testState.records = [
        landingRecord("bot-1", "chat"),
        landingRecord("chat-moving", "chat"),
      ];
      hook.rerender(routeIntent(tabId, seededPaneId, undefined));

      expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
    });
  });

  it("seeds a pool-served task's bot on its own host's tile, keyed by its owner, while that host is not listed here", async () => {
    await withRealCanvas(
      "Pool-served bots",
      async ({ store, tabId, mount }) => {
        testState.poolConfigured = true;
        testState.sessionHostId = POOL_HOST_ID;
        testState.records = [];
        act(() => {
          store.getState().ensureEmptyPaneInTab(tabId);
        });
        const seededPaneId = activePaneIdOf(store, tabId);
        const hook = mount(routeIntent(tabId, seededPaneId, undefined));
        await act(async () => {
          await Promise.resolve();
        });

        holdTaskChats([{ ...settledBotChat("bot-1"), hostId: "owner-host" }]);
        holdSavedCopy("user-1", "owner-host", "bot-1");
        testState.records = [
          { ...landingRecord("bot-1", "chat"), hostId: "owner-host" },
        ];
        hook.rerender(routeIntent(tabId, seededPaneId, undefined));

        expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
        const tiles = store.getState().canvasByTabId[tabId]?.tilesByInstanceId;
        expect(
          Object.values(tiles ?? {}).find((tile) => tile?.id === "bot-1"),
        ).toMatchObject({
          type: "chat",
          hostId: "owner-host",
          ownerUserId: "user-1",
        });
      },
    );
  });

  describe("chats that carry a migration reason", () => {
    /**
     * Lands on a task whose `chats` arrive with their records, `result`
     * and, with `cloudListed`, the cloud's rows for the same chats. A `later`
     * result then arrives through the store alone, before `check`.
     */
    async function landWith(args: {
      readonly chats: ReadonlyArray<ChatProjection>;
      readonly result: Partial<ChatMigrationResult> | null;
      readonly cloudListed: boolean;
      readonly later: Partial<ChatMigrationResult> | null;
      readonly check: (botsPane: ReadonlyArray<string> | null) => void;
    }): Promise<void> {
      await withRealCanvas("Updated task", async ({ store, tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [];
        act(() => {
          store.getState().ensureEmptyPaneInTab(tabId);
        });
        const seededPaneId = activePaneIdOf(store, tabId);
        const intent = routeIntent(tabId, seededPaneId, undefined);
        const hook = mount(intent);
        await act(async () => {
          await Promise.resolve();
        });

        holdTaskChats(args.chats);
        if (args.result !== null) holdMigrationResult(args.result);
        testState.records = args.chats.map((chat) => ({
          ...landingRecord(chat.id, "chat"),
          ...(chat.hostId === null ? {} : { hostId: chat.hostId }),
        }));
        if (args.cloudListed) {
          testState.cloudChatIds = new Set(args.chats.map((chat) => chat.id));
        }
        hook.rerender(intent);
        await act(async () => {
          await Promise.resolve();
        });
        if (args.later !== null) {
          // Only the result moves, through the store: the records keep their
          // reference, as they do when the answer is all that arrives.
          const previous = testState.openEpicState;
          holdMigrationResult(args.later);
          act(() => {
            publishEpicState(previous);
          });
          await act(async () => {
            await Promise.resolve();
          });
        }
        args.check(botsPaneChatIds(store, tabId));
      });
    }

    it.each([
      { answer: "an old team finding", namesChat: true },
      { answer: "a completed empty result", namesChat: false },
    ])(
      "lands the missing-parent team bot after $answer",
      async ({ namesChat }) => {
        await withRealCanvas("Late team status", ({ store, tabId, mount }) => {
          testState.useRealResolver = true;
          act(() => store.getState().ensureEmptyPaneInTab(tabId));
          const paneId = activePaneIdOf(store, tabId);
          const intent = routeIntent(tabId, paneId, undefined);
          const hook = mount(intent);

          const chat = {
            ...kindlessBotChat("late-team-chat"),
            parentId: "parent-not-arrived",
            parentKind: "none" as const,
            userId: "user-1",
            hostId: "host-1",
          };
          const chatRecords = {
            byId: { [chat.id]: chat },
            allIds: [chat.id],
          };
          const records = [landingRecord(chat.id, "chat")];
          act(() => {
            holdTaskChats([chat]);
            testState.openEpicState = {
              ...testState.openEpicState,
              ordinaryTeamCensusHostId: chat.hostId,
              chatRecords,
              chatRecordListAuthoritative: true,
              hostTransportStatus: "open",
              snapshotLoaded: true,
              accessLost: false,
              permissionRole: "editor",
            };
            testState.records = records;
            hook.rerender(intent);
          });

          const chats = testState.openEpicState.chats;
          const before = store.getState().canvasByTabId[tabId];
          expect(seededOpenerPaneId(before?.root ?? null)).toBe(paneId);
          expect(Object.values(before?.tilesByInstanceId ?? {})).toEqual([]);

          const previous = testState.openEpicState;
          act(() => {
            holdMigrationResult({
              runId: 0,
              uncheckedChatIds: namesChat
                ? [
                    {
                      ownerUserId: chat.userId,
                      chatId: chat.id,
                      reason: "team",
                    },
                  ]
                : [],
            });
            publishEpicState(previous);
          });

          const root = store.getState().canvasByTabId[tabId]?.root ?? null;
          const bots = findPaneByRole(root, "bots");
          if (bots === null)
            throw new Error("expected the original pane to become Bots");
          expect(bots.id).toBe(paneId);
          expect(activePaneIdOf(store, tabId)).toBe(paneId);
          expect(bots.tabInstanceIds).toEqual([bots.activeTabId]);
          expect(botsPaneChatIds(store, tabId)).toEqual([chat.id]);
          expect(seededOpenerPaneId(root)).toBeNull();
          expect(testState.records).toBe(records);
          expect(testState.openEpicState.chats).toBe(chats);
          expect(testState.openEpicState.chatRecords).toBe(chatRecords);
        });
      },
    );

    it("opens the bot being updated, and never the one set aside, of a task whose chats all carry a reason", async () => {
      await landWith({
        chats: [
          { ...kindlessBotChat("bot-updating"), updatedAt: 2 },
          { ...settledBotChat("bot-set-aside"), updatedAt: 1 },
        ],
        result: {
          kindlessAreUpdating: true,
          setAsideChatIds: [{ ownerUserId: "user-1", chatId: "bot-set-aside" }],
        },
        cloudListed: true,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-updating"]);
          expect(openedTileIds()).toEqual([]);
        },
      });
    });

    it("opens the newest bot while it is unchecked, and not an older one", async () => {
      await landWith({
        chats: [
          { ...kindlessBotChat("bot-new"), updatedAt: 3 },
          { ...settledBotChat("bot-old"), updatedAt: 1 },
        ],
        result: {
          uncheckedChatIds: [
            { ownerUserId: "user-1", chatId: "bot-new", reason: "no-evidence" },
          ],
        },
        cloudListed: false,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-new"]);
        },
      });
    });

    it("opens a chat under a parent the task does not hold once its computer names it unchecked, after its record arrived", async () => {
      await landWith({
        chats: [
          {
            ...kindlessBotChat("main"),
            parentId: "elsewhere",
            parentKind: "none",
            updatedAt: 3,
          },
        ],
        result: {},
        cloudListed: true,
        later: {
          uncheckedChatIds: [
            { ownerUserId: "user-1", chatId: "main", reason: "no-evidence" },
          ],
        },
        check: (botsPane) => {
          expect(botsPane).toEqual(["main"]);
        },
      });
    });

    it("reads an unchecked chat under a chat set aside as that chat's agent, and opens the task's bot", async () => {
      await landWith({
        chats: [
          { ...settledBotChat("bot-old"), updatedAt: 1 },
          { ...settledBotChat("set-aside"), updatedAt: 2 },
          {
            ...kindlessBotChat("child"),
            parentId: "set-aside",
            parentKind: "chat",
            updatedAt: 3,
          },
        ],
        result: {
          setAsideChatIds: [{ ownerUserId: "user-1", chatId: "set-aside" }],
          uncheckedChatIds: [
            { ownerUserId: "user-1", chatId: "child", reason: "no-evidence" },
          ],
        },
        cloudListed: true,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-old"]);
        },
      });
    });

    it("passes over a cloud-listed chat named set aside before its record arrives", async () => {
      await withRealCanvas("Updated task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [];
        testState.cloudOwnerHostId = "host-1";
        testState.cloudChatIds = new Set(["cloud-set-aside", "cloud-older"]);
        testState.cloudChatActivity = {
          "cloud-set-aside": 900,
          "cloud-older": 100,
        };
        holdMigrationResult({
          setAsideChatIds: [
            { ownerUserId: "user-1", chatId: "cloud-set-aside" },
          ],
        });

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual([
            `published-chat:${EPIC_ID}:user-1:cloud-older`,
          ]);
        });
      });
    });

    it("reads the chats a result names a number of times that does not grow with the cloud's rows", async () => {
      await withRealCanvas("Updated task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [];
        testState.cloudOwnerHostId = "host-1";
        const listed = Array.from(
          { length: 500 },
          (_, index) => `cloud-${index}`,
        );
        testState.cloudChatIds = new Set(listed);
        let reads = 0;
        holdMigrationResult({
          setAsideChatIds: new Proxy(
            [{ ownerUserId: "user-1", chatId: "cloud-0" }],
            {
              get(target, key, receiver): unknown {
                if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
                return Reflect.get(target, key, receiver);
              },
            },
          ),
        });

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual([
            `published-chat:${EPIC_ID}:user-1:cloud-1`,
          ]);
        });
        expect(reads).toBeLessThan(listed.length);
      });
    });

    it("opens a bot with no kind before its host has given any answer, ahead of the older labelled bot", async () => {
      await landWith({
        chats: [
          { ...kindlessBotChat("bot-held"), updatedAt: 3 },
          { ...settledBotChat("bot-labelled"), updatedAt: 1 },
        ],
        result: null,
        cloudListed: false,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-held"]);
        },
      });
    });

    it("opens the only chat of a task, with no kind, before its host has given any answer", async () => {
      await landWith({
        chats: [{ ...kindlessBotChat("bot-held"), updatedAt: 3 }],
        result: null,
        cloudListed: true,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-held"]);
          expect(openedTileIds()).toEqual([]);
        },
      });
    });

    it("opens a chat that a finished run never named, as one moved in after it, while it is updated", async () => {
      await landWith({
        chats: [{ ...kindlessBotChat("bot-moved-in"), updatedAt: 3 }],
        result: { outcome: "done" },
        cloudListed: true,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-moved-in"]);
          expect(openedTileIds()).toEqual([]);
        },
      });
    });

    it("opens the last-updated chat of a task whose own computer runs an older Traycer, a labelled bot's included", async () => {
      recordNegotiatedHostMethods("host-1", BASE_COMPUTER_METHODS);
      try {
        await landWith({
          chats: [{ ...settledBotChat("bot-labelled"), updatedAt: 3 }],
          result: null,
          cloudListed: true,
          later: null,
          check: (botsPane) => {
            expect(botsPane).toEqual(["bot-labelled"]);
            expect(openedTileIds()).toEqual([]);
          },
        });
      } finally {
        resetNegotiatedManifests();
      }
    });

    it("passes over another computer's chat with no kind, newest as it is, and opens the labelled bot of the task's own computer", async () => {
      await landWith({
        chats: [
          {
            ...kindlessBotChat("bot-elsewhere"),
            hostId: "host-2",
            updatedAt: 3,
          },
          { ...settledBotChat("bot-here"), updatedAt: 1 },
        ],
        result: null,
        cloudListed: false,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-here"]);
        },
      });
    });

    it("passes over a chat of another computer that runs an older Traycer, newest as it is, and opens the task's own computer's bot", async () => {
      recordNegotiatedHostMethods("host-2", BASE_COMPUTER_METHODS);
      try {
        await landWith({
          chats: [
            {
              ...settledBotChat("bot-elsewhere"),
              hostId: "host-2",
              updatedAt: 3,
            },
            { ...settledBotChat("bot-here"), updatedAt: 1 },
          ],
          result: null,
          cloudListed: false,
          later: null,
          check: (botsPane) => {
            expect(botsPane).toEqual(["bot-here"]);
          },
        });
      } finally {
        resetNegotiatedManifests();
      }
    });

    it("opens the bot being updated when the newest one is set aside", async () => {
      await landWith({
        chats: [
          { ...settledBotChat("bot-set-aside"), updatedAt: 3 },
          { ...kindlessBotChat("bot-updating"), updatedAt: 2 },
        ],
        result: {
          kindlessAreUpdating: true,
          setAsideChatIds: [{ ownerUserId: "user-1", chatId: "bot-set-aside" }],
        },
        cloudListed: false,
        later: null,
        check: (botsPane) => {
          expect(botsPane).toEqual(["bot-updating"]);
        },
      });
    });

    it("opens a cloud-listed chat of the task's own computer that a result names unchecked, before its record arrives", async () => {
      await withRealCanvas("Updated task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [];
        testState.cloudOwnerHostId = "host-1";
        testState.cloudChatIds = new Set(["cloud-unchecked", "cloud-older"]);
        testState.cloudChatActivity = {
          "cloud-unchecked": 900,
          "cloud-older": 100,
        };
        holdMigrationResult({
          uncheckedChatIds: [
            {
              ownerUserId: "user-1",
              chatId: "cloud-unchecked",
              reason: "no-evidence",
            },
          ],
        });

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual([
            `published-chat:${EPIC_ID}:user-1:cloud-unchecked`,
          ]);
        });
      });
    });

    it("restores the chat the task remembers as last focused while that chat is being updated", async () => {
      await withRealCanvas("Updated task", async ({ store, tabId, mount }) => {
        testState.useRealResolver = true;
        // An empty pane the person's own layout holds, not the opener a first
        // visit seeds, so the landing is the single-target opener's.
        act(() => {
          store.getState().ensureEmptyPaneInTab(tabId);
          store.getState().retireSeededOpenerPane(tabId);
        });
        holdTaskChats([
          { ...settledBotChat("bot-newest"), updatedAt: 3 },
          { ...kindlessBotChat("bot-remembered"), updatedAt: 1 },
        ]);
        holdMigrationResult({ kindlessAreUpdating: true });
        testState.records = [
          landingRecord("bot-newest", "chat"),
          landingRecord("bot-remembered", "chat"),
        ];
        testState.lastFocusedNodeId = "bot-remembered";

        mount(routeIntent(tabId, undefined, undefined));
        await act(async () => {
          await Promise.resolve();
        });

        await waitFor(() => {
          expect([
            ...(botsPaneChatIds(store, tabId) ?? []),
            ...openedTileIds(),
          ]).toEqual(["bot-remembered"]);
        });
      });
    });
  });

  // The seeded pane is restored from storage, so a task reloaded before its
  // records answered must still land its bots there.
  it("seeds the bots pane when the app reloads between the seeded opener pane and the task's records", async () => {
    await withRealCanvas("First task", async ({ store, tabId, mount }) => {
      testState.records = [];
      testState.chatRecordListAuthoritative = false;
      act(() => {
        store.getState().ensureEmptyPaneInTab(tabId);
      });
      const seededPaneId = activePaneIdOf(store, tabId);
      const beforeReload = mount(routeIntent(tabId, seededPaneId, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(botsPaneChatIds(store, tabId)).toBeNull();

      beforeReload.unmount();
      reloadCanvasStore(store);
      expect(store.getState().canvasByTabId[tabId]?.root).toMatchObject({
        kind: "pane",
        id: seededPaneId,
        tabInstanceIds: [],
      });

      testState.chatRecordListAuthoritative = true;
      holdTaskChats([settledBotChat("bot-1")]);
      testState.records = [landingRecord("bot-1", "chat")];
      mount(routeIntent(tabId, seededPaneId, undefined));

      expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
    });
  });

  it("waits for the agent records instead of landing on an artifact that synced first", async () => {
    await withRealCanvas("Artifacts first", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.chatRecordListAuthoritative = false;
      testState.records = [landingRecord("spec-1", "spec")];
      const hook = mount(routeIntent(tabId, undefined, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.chatRecordListAuthoritative = true;
      testState.records = [
        landingRecord("chat-1", "chat"),
        landingRecord("spec-1", "spec"),
      ];
      hook.rerender(routeIntent(tabId, undefined, undefined));

      expect(openedTileIds()).toEqual(["chat-1"]);
    });
  });

  it("waits for the task's bots instead of landing on the artifact it remembers", async () => {
    await withRealCanvas("Remembered spec", async ({ store, tabId, mount }) => {
      testState.useRealResolver = true;
      testState.lastFocusedNodeId = "spec-1";
      testState.chatRecordListAuthoritative = false;
      testState.records = [landingRecord("spec-1", "spec")];
      const hook = mount(routeIntent(tabId, undefined, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(openedTileIds()).toEqual([]);

      testState.chatRecordListAuthoritative = true;
      holdTaskChats([settledBotChat("bot-1")]);
      testState.records = [
        landingRecord("spec-1", "spec"),
        landingRecord("bot-1", "chat"),
      ];
      hook.rerender(routeIntent(tabId, undefined, undefined));

      expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
      expect(openedTileIds()).toEqual([]);
    });
  });

  it("opens the projected environment-owned team sandbox record on its own host, in the bots pane", async () => {
    await withRealCanvas(
      "Team sandbox record",
      async ({ store, tabId, mount }) => {
        const owner = remoteEntry("team-sandbox", {
          ...sandboxFacts("team-1"),
          state: "suspended",
        });
        testState.useRealResolver = true;
        testState.records = [
          {
            ...landingRecord("environment-chat", "chat"),
            hostId: owner.hostId,
          },
        ];
        testState.poolConfigured = true;
        testState.hostDirectory = { [owner.hostId]: owner };
        holdSavedCopy("env_team", owner.hostId, "environment-chat");
        testState.openEpicState.chats = {
          allIds: ["environment-chat"],
          byId: {
            "environment-chat": {
              id: "environment-chat",
              title: "Environment chat",
              parentId: null,
              createdAt: 1,
              updatedAt: 2,
              userId: "env_team",
              chatKind: "bot",
              ownedByViewer: true,
              hostId: owner.hostId,
              isTitleEditedByUser: false,
              docResident: false,
              pendingMove: false,
              archivedAt: null,
              settings: null,
            },
          },
        } satisfies OpenEpicState["chats"];

        mount(routeIntent(tabId, undefined, undefined));

        // A top-level chat is a bot here: it lands in the bots pane. Its tile
        // tags itself with the owner on record once it is mounted.
        await waitFor(() => {
          expect(botsPaneChatIds(store, tabId)).toEqual(["environment-chat"]);
        });
        const tiles = store.getState().canvasByTabId[tabId]?.tilesByInstanceId;
        expect(
          Object.values(tiles ?? {}).find(
            (tile) => tile?.id === "environment-chat",
          ),
        ).toMatchObject({
          type: "chat",
          hostId: owner.hostId,
        });
      },
    );
  });

  it("keeps the environment owner key on a team sandbox's landing bot seeded into the bots pane when the chat-record read failed", async () => {
    await withRealCanvas(
      "Team sandbox record, failed read",
      async ({ store, tabId, mount }) => {
        const owner = remoteEntry("team-sandbox", {
          ...sandboxFacts("team-1"),
          state: "suspended",
        });
        testState.useRealResolver = true;
        // The chat-record read failed: the bot-tab seeding stands aside, and
        // the landing's single-target opener seeds the bots pane instead.
        testState.chatRecordListFailed = true;
        testState.records = [
          {
            ...landingRecord("environment-chat", "chat"),
            hostId: owner.hostId,
          },
        ];
        testState.poolConfigured = true;
        testState.hostDirectory = { [owner.hostId]: owner };
        holdSavedCopy("env_team", owner.hostId, "environment-chat");
        testState.openEpicState.chats = {
          allIds: ["environment-chat"],
          byId: {
            "environment-chat": {
              id: "environment-chat",
              title: "Environment chat",
              parentId: null,
              createdAt: 1,
              updatedAt: 2,
              userId: "env_team",
              chatKind: "bot",
              ownedByViewer: true,
              hostId: owner.hostId,
              isTitleEditedByUser: false,
              docResident: false,
              pendingMove: false,
              archivedAt: null,
              settings: null,
            },
          },
        } satisfies OpenEpicState["chats"];

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(botsPaneChatIds(store, tabId)).toEqual(["environment-chat"]);
        });
        const tiles = store.getState().canvasByTabId[tabId]?.tilesByInstanceId;
        expect(
          Object.values(tiles ?? {}).find(
            (tile) => tile?.id === "environment-chat",
          ),
        ).toMatchObject({
          type: "chat",
          hostId: owner.hostId,
          ownerUserId: "env_team",
        });
      },
    );
  });

  describe("a task whose chats only the cloud lists", () => {
    const REACHABLE_OWNER: HostDirectoryEntry = {
      hostId: "owner-host",
      label: "Collaborator's machine",
      kind: "remote",
      websocketUrl: "ws://owner-host.test",
      version: null,
      transportDialability: "dialable",
    };

    it("lands on the collaborator's chat live when its owner host is reachable", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileRefs()).toMatchObject([
            { id: "theirs-1", type: "chat", hostId: "owner-host" },
          ]);
        });
      });
    });

    describe("the viewer's own chat on another computer, which only the cloud lists", () => {
      const OTHER_HOST: HostDirectoryEntry = {
        hostId: "host-b",
        label: "Another computer",
        kind: "remote",
        websocketUrl: "ws://host-b.test",
        version: null,
        transportDialability: "dialable",
      };

      afterEach(() => {
        forgetChatCreatedHere("own-1");
      });

      it("is passed over: nothing states its kind, so it is not open, and the landing opens nothing", async () => {
        await withRealCanvas("Shared task", async ({ tabId, mount }) => {
          testState.useRealResolver = true;
          testState.cloudChatIds = new Set(["own-1"]);
          testState.cloudOwnerHostId = "host-b";
          testState.hostDirectory = { "host-b": OTHER_HOST };

          mount(routeIntent(tabId, undefined, undefined));
          await act(async () => {
            await Promise.resolve();
          });

          expect(openedTileIds()).toEqual([]);
        });
      });

      it("is landed on once this window made it", async () => {
        noteChatCreatedHere("own-1");
        await withRealCanvas("Shared task", async ({ tabId, mount }) => {
          testState.useRealResolver = true;
          testState.cloudChatIds = new Set(["own-1"]);
          testState.cloudOwnerHostId = "host-b";
          testState.hostDirectory = { "host-b": OTHER_HOST };

          mount(routeIntent(tabId, undefined, undefined));

          await waitFor(() => {
            expect(openedTileIds()).toEqual(["own-1"]);
          });
        });
      });

      describe("when the cloud states what the chat is", () => {
        async function landingOnOwnChat(kinds: {
          readonly chatKind?: ChatKind;
          readonly threadOf?: string;
        }): Promise<ReadonlyArray<string>> {
          let landed: ReadonlyArray<string> = [];
          await withRealCanvas("Shared task", async ({ tabId, mount }) => {
            testState.useRealResolver = true;
            testState.cloudChatIds = new Set(["own-1"]);
            testState.cloudChatKinds = { "own-1": kinds };
            testState.cloudOwnerHostId = "host-b";
            testState.hostDirectory = { "host-b": OTHER_HOST };

            mount(routeIntent(tabId, undefined, undefined));
            await act(async () => {
              await Promise.resolve();
            });
            landed = [...openedTileIds()];
          });
          return landed;
        }

        afterEach(() => {
          resetNegotiatedManifests();
        });

        it("lands on a bot that is open there, with no task row of it", async () => {
          expect(await landingOnOwnChat({ chatKind: "bot" })).toEqual([
            "own-1",
          ]);
        });

        it.each([
          ["an agent's chat", { chatKind: "agent" as const }],
          ["a thread", { chatKind: "thread" as const }],
          [
            "a chat that names the bot it is a thread of",
            { threadOf: "bot-1" },
          ],
        ])("passes over %s", async (_name, kinds) => {
          expect(await landingOnOwnChat(kinds)).toEqual([]);
        });

        it("passes over an agent's chat, a thread and a chat naming the bot it is a thread of, even when this window made it", async () => {
          noteChatCreatedHere("own-1");

          expect(await landingOnOwnChat({ chatKind: "agent" })).toEqual([]);
          expect(await landingOnOwnChat({ chatKind: "thread" })).toEqual([]);
          expect(await landingOnOwnChat({ threadOf: "bot-1" })).toEqual([]);
        });

        it("passes over a chat with no stated kind, as before", async () => {
          expect(await landingOnOwnChat({})).toEqual([]);
        });

        it("passes over a bot whose computer runs an older Traycer", async () => {
          recordNegotiatedHostMethods("host-b", BASE_COMPUTER_METHODS);

          expect(await landingOnOwnChat({ chatKind: "bot" })).toEqual([]);
        });
      });

      it("leaves a teammate's chat on that computer landed on, as before", async () => {
        await withRealCanvas("Shared task", async ({ tabId, mount }) => {
          testState.useRealResolver = true;
          testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
          testState.cloudOwnerHostId = "host-b";
          testState.hostDirectory = { "host-b": OTHER_HOST };

          mount(routeIntent(tabId, undefined, undefined));

          await waitFor(() => {
            expect(openedTileIds()).toEqual(["theirs-1"]);
          });
        });
      });
    });

    it("lands on the collaborator's published copy when its owner host is not listed", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileRefs()).toMatchObject([
            {
              id: `published-chat:${EPIC_ID}:collaborator-1:theirs-1`,
              type: "published-chat",
              hostId: "host-1",
              ownerHostId: "owner-host",
            },
          ]);
        });
      });
    });

    it("lands on the collaborator's chat rather than a spec in the tree", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [landingRecord("spec-1", "spec")];
        testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["theirs-1"]);
        });
      });
    });

    it("lands on the viewer's own chat record rather than a newer collaborator chat", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [landingRecord("chat-own", "chat")];
        testState.nodeRecency = { "chat-own": 100 };
        testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
        testState.cloudChatActivity = { "theirs-1": 900 };
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["chat-own"]);
        });
      });
    });

    it("waits for the cloud list instead of landing on a spec, then lands on its chat", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        // A spec the landing would settle for if it did not wait.
        testState.records = [landingRecord("spec-1", "spec")];
        testState.cloudChatListAnswered = false;
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };
        const hook = mount(routeIntent(tabId, undefined, undefined));
        expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

        testState.cloudChatListAnswered = true;
        testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
        hook.rerender(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["theirs-1"]);
        });
      });
    });

    it("waits until the record list is authoritative, then lands on a settled bot without waiting for the cloud list", async () => {
      await withRealCanvas("Shared task", async ({ store, tabId, mount }) => {
        testState.useRealResolver = true;
        // An empty pane in an existing layout stands bot-tab seeding aside so
        // `areLandingChatsAnswered` decides when the landing may choose.
        act(() => {
          store.getState().ensureEmptyPaneInTab(tabId);
          store.getState().retireSeededOpenerPane(tabId);
        });
        holdTaskChats([
          { ...settledBotChat("agent-1"), chatKind: "agent", updatedAt: 9 },
          { ...settledBotChat("bot-1"), updatedAt: 5 },
        ]);
        testState.records = [
          landingRecord("spec-1", "spec"),
          landingRecord("agent-1", "chat"),
          landingRecord("bot-1", "chat"),
        ];
        testState.nodeRecency = { "agent-1": 900, "bot-1": 500 };
        testState.chatRecordListAuthoritative = false;
        testState.cloudChatListAnswered = false;

        const intent = routeIntent(tabId, undefined, undefined);
        const hook = mount(intent);
        await act(async () => {
          await Promise.resolve();
        });
        expect(openedTileIds()).toEqual([]);

        testState.chatRecordListAuthoritative = true;
        hook.rerender(intent);

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["bot-1"]);
        });
      });
    });

    // A local chat the landing leaves out is no answer: the wait for the
    // cloud's chats goes on, and a bot the cloud names next still wins.
    it.each([
      {
        excluded: "a terminal agent being converted",
        chat: { ...settledBotChat("local-excluded"), pendingMove: true },
      },
      {
        excluded: "an agent",
        chat: {
          ...settledBotChat("local-excluded"),
          chatKind: "agent" as const,
        },
      },
      {
        excluded: "a thread",
        chat: {
          ...settledBotChat("local-excluded"),
          chatKind: "thread" as const,
        },
      },
      {
        excluded: "an unsettled bot",
        chat: {
          ...settledBotChat("local-excluded"),
          chatKind: undefined,
          parentId: "missing-parent",
        },
      },
    ])(
      "waits for the cloud list when the only local chat is $excluded, then lands on the cloud's bot",
      async ({ chat }) => {
        await withRealCanvas("Shared task", async ({ tabId, mount }) => {
          testState.useRealResolver = true;
          holdTaskChats([chat]);
          testState.records = [
            landingRecord("spec-1", "spec"),
            landingRecord("local-excluded", "chat"),
          ];
          testState.cloudChatListAnswered = false;
          testState.hostDirectory = { "owner-host": REACHABLE_OWNER };
          const hook = mount(routeIntent(tabId, undefined, undefined));
          await act(async () => {
            await Promise.resolve();
          });
          expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

          testState.cloudChatListAnswered = true;
          testState.cloudCollaboratorChatIds = new Set(["theirs-1"]);
          hook.rerender(routeIntent(tabId, undefined, undefined));

          await waitFor(() => {
            expect(openedTileIds()).toEqual(["theirs-1"]);
          });
        });
      },
    );

    // A cloud row states no kind and no thread facts, so one with a parent
    // may be an agent or a thread, which a landing never opens.
    it("passes over a newer cloud row with a parent for a top-level one", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [landingRecord("spec-1", "spec")];
        testState.cloudCollaboratorChatIds = new Set([
          "theirs-bot",
          "theirs-agent",
        ]);
        testState.cloudChatParents = { "theirs-agent": "theirs-bot" };
        testState.cloudChatActivity = {
          "theirs-bot": 100,
          "theirs-agent": 900,
        };
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["theirs-bot"]);
        });
      });
    });

    it("lands on the tree when every cloud row has a parent", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        testState.records = [landingRecord("spec-1", "spec")];
        testState.cloudCollaboratorChatIds = new Set(["theirs-thread"]);
        testState.cloudChatParents = { "theirs-thread": "theirs-bot" };
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["spec-1"]);
        });
      });
    });

    // A chat id is not unique across owners: the viewer's agent leaves out
    // its own cloud copy, never a collaborator's bot under the same id.
    it("lands on a collaborator's bot that shares an id with the viewer's left-out agent", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        holdTaskChats([{ ...settledBotChat("shared-id"), chatKind: "agent" }]);
        testState.records = [landingRecord("shared-id", "chat")];
        testState.cloudCollaboratorChatIds = new Set(["shared-id"]);
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileRefs()).toMatchObject([
            { id: "shared-id", type: "chat", hostId: "owner-host" },
          ]);
        });
      });
    });

    it("does not open through the cloud a chat whose record the landing left out", async () => {
      await withRealCanvas("Shared task", async ({ tabId, mount }) => {
        testState.useRealResolver = true;
        holdTaskChats([{ ...settledBotChat("chat-agent"), chatKind: "agent" }]);
        testState.records = [
          landingRecord("chat-agent", "chat"),
          landingRecord("spec-1", "spec"),
        ];
        testState.cloudChatIds = new Set(["chat-agent"]);
        testState.hostDirectory = { "owner-host": REACHABLE_OWNER };

        mount(routeIntent(tabId, undefined, undefined));

        await waitFor(() => {
          expect(openedTileIds()).toEqual(["spec-1"]);
        });
      });
    });
  });

  it("opens a collaborator's saved chat from pool records on its own host's tile and preserves the first-open choice on handback", async () => {
    await withRealCanvas("Pool-served task", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.poolConfigured = true;
      testState.sessionHostId = POOL_HOST_ID;
      testState.chatRecordListAuthoritative = false;
      testState.cloudChatListAnswered = false;
      testState.records = [landingRecord("spec-1", "spec")];
      const intent = routeIntent(tabId, undefined, undefined);
      const poolChats = [savedCloudRow("theirs-1", false)];
      const hook = mount({ ...intent, poolChats });
      expect(openedTileRefs()).toEqual([]);

      // The collaborator's foreign row is in the pool list and is absent
      // from the editable projection, even after that projection is settled.
      testState.chatRecordListAuthoritative = true;
      hook.rerender({ ...intent, poolChats });
      const tile = {
        id: "theirs-1",
        type: "chat",
        hostId: "owner-host",
        ownerUserId: "collaborator-1",
      };
      await waitFor(() => expect(openedTileRefs()).toMatchObject([tile]));

      testState.sessionHostId = "owner-host";
      testState.cloudChatListAnswered = true;
      testState.cloudCollaboratorChatIds = new Set(["newer-chat"]);
      hook.rerender(intent);
      expect(openedTileRefs()).toMatchObject([tile]);
    });
  });

  /**
   * The person's own sandbox just after a wake: the sandbox list already says
   * awake, the host list still says offline.
   */
  function holdWokenSandbox(): string {
    const owner = offlineSandboxHost("own-sandbox");
    testState.poolConfigured = true;
    testState.sessionHostId = POOL_HOST_ID;
    testState.hostDirectory = { [owner.hostId]: owner };
    recordListedSandboxStates([
      sandboxSummaryFixture({ hostId: owner.hostId, state: "awake" }),
    ]);
    return owner.hostId;
  }

  it.each([
    { publication: "a published", published: true },
    { publication: "an unpublished", published: false },
  ])(
    "lands $publication bot's record on a woken sandbox in the chat tile",
    async ({ published }) => {
      await withRealCanvas(
        "Pool-served bots",
        async ({ store, tabId, mount }) => {
          const hostId = holdWokenSandbox();
          testState.records = [];
          act(() => {
            store.getState().ensureEmptyPaneInTab(tabId);
          });
          const seededPaneId = activePaneIdOf(store, tabId);
          const hook = mount(routeIntent(tabId, seededPaneId, undefined));
          await act(async () => {
            await Promise.resolve();
          });

          holdTaskChats([{ ...settledBotChat("bot-1"), hostId }]);
          testState.openEpicState = {
            ...testState.openEpicState,
            chatRecordHeads: published
              ? {
                  [chatRecordKey("user-1", hostId, "bot-1")]: {
                    headSha256: "a".repeat(64),
                    throughRecordSeq: 1,
                    publishedAt: 1,
                  },
                }
              : {},
          };
          testState.records = [{ ...landingRecord("bot-1", "chat"), hostId }];
          hook.rerender(routeIntent(tabId, seededPaneId, undefined));

          expect(botsPaneChatIds(store, tabId)).toEqual(["bot-1"]);
          const [landed] = Object.values(
            store.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
          ).flatMap((tile) => (tile?.type === "chat" ? [tile] : []));
          expect(landed.hostId).toBe(hostId);
          expect(landed.ownerUserId).toBe(published ? "user-1" : undefined);
        },
      );
    },
  );

  it("lands on a woken sandbox's chat from the cloud's list in the chat tile", async () => {
    await withRealCanvas("Pool-served task", async ({ tabId, mount }) => {
      const hostId = holdWokenSandbox();
      testState.useRealResolver = true;
      testState.cloudChatListAnswered = false;
      testState.records = [landingRecord("spec-1", "spec")];
      testState.cloudChatKinds = { "own-1": { chatKind: "bot" } };
      const intent = routeIntent(tabId, undefined, undefined);
      const hook = mount(intent);

      hook.rerender({
        ...intent,
        poolChats: [
          {
            ...cloudRow("own-1", true),
            ownerHostId: hostId,
            headSha256: "a".repeat(64),
          },
        ],
      });

      await waitFor(() => {
        expect(openedTileRefs()).toMatchObject([
          { id: "own-1", type: "chat", hostId, ownerUserId: "user-1" },
        ]);
      });
    });
  });

  it("lands on a spec once the pool answers with no chat records", async () => {
    await withRealCanvas("Pool-served task", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.poolConfigured = true;
      testState.sessionHostId = POOL_HOST_ID;
      testState.cloudChatListAnswered = false;
      testState.records = [landingRecord("spec-1", "spec")];
      const intent = routeIntent(tabId, undefined, undefined);
      const hook = mount(intent);
      expect(openedTileIds()).toEqual([]);

      hook.rerender({ ...intent, poolChats: [] });
      await waitFor(() => expect(openedTileIds()).toEqual(["spec-1"]));
    });
  });

  it.each([{ olderPoolChat: false }, { olderPoolChat: true }])(
    "waits for a private team chat in a sleeping sandbox (older pool chat: $olderPoolChat)",
    async ({ olderPoolChat }) => {
      await withRealCanvas(
        "Pool-served task with a team sandbox",
        async ({ tabId, mount }) => {
          const owner = remoteEntry("team-sandbox", {
            ...sandboxFacts("team-1"),
            state: "suspended",
          });
          testState.useRealResolver = true;
          testState.poolConfigured = true;
          testState.sessionHostId = POOL_HOST_ID;
          testState.cloudChatListAnswered = false;
          testState.records = [landingRecord("spec-1", "spec")];
          const sleepingOwner: RemoteHostDirectoryEntry = {
            ...owner,
            transportDialability: "not-dialable",
            remoteStatus: { ...owner.remoteStatus, connectivity: "offline" },
          };
          testState.hostDirectory = { [owner.hostId]: sleepingOwner };
          testState.cloudArmSettled = false;

          const intent = routeIntent(tabId, undefined, undefined);
          const hook = mount(intent);
          const poolChats = olderPoolChat
            ? [cloudRow("older-collaborator", false)]
            : [];
          hook.rerender({ ...intent, poolChats });
          expect(openedTileIds()).toEqual([]);

          testState.cloudArmRows = [
            {
              ...savedCloudRow("team-chat", false),
              publishedAt: 2,
              ownerHostId: owner.hostId,
              identity: {
                taskId: EPIC_ID,
                chatId: "team-chat",
                ownerUserId: "env_team",
              },
              creatorUserId: "user-test",
              visibility: "private",
              metadataUpdatedAt: 2,
            },
          ];
          testState.cloudArmSettled = true;
          hook.rerender({ ...intent, poolChats });

          await waitFor(() => {
            expect(openedTileRefs()).toMatchObject([
              {
                id: "team-chat",
                type: "chat",
                hostId: owner.hostId,
                ownerUserId: "env_team",
              },
            ]);
          });
        },
      );
    },
  );

  it("keeps waiting for the arm when the pool's only own chat has a parent, then lands on the arm's chat", async () => {
    await withRealCanvas("Pool-served task", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.poolConfigured = true;
      testState.sessionHostId = POOL_HOST_ID;
      testState.cloudChatListAnswered = false;
      testState.cloudArmSettled = false;
      testState.records = [landingRecord("spec-1", "spec")];
      testState.cloudChatParents = { "own-child": "own-parent" };

      const intent = routeIntent(tabId, undefined, undefined);
      const hook = mount(intent);
      const poolChats = [cloudRow("own-child", true)];
      hook.rerender({ ...intent, poolChats });
      expect(openedTileIds()).toEqual([]);

      testState.cloudArmRows = [savedCloudRow("env-chat", false)];
      testState.cloudArmSettled = true;
      hook.rerender({ ...intent, poolChats });

      await waitFor(() => {
        expect(openedTileRefs()).toMatchObject([
          { id: "env-chat", type: "chat", hostId: "owner-host" },
        ]);
      });
    });
  });

  it("opens the chat that follows a first batch of html on a canvas with no layout", async () => {
    await withRealCanvas("No layout", async ({ store, tabId, mount }) => {
      testState.useRealResolver = true;
      testState.records = [landingRecord("html-1", "html")];
      expect(store.getState().canvasByTabId[tabId]?.root).toBeNull();
      const hook = mount(routeIntent(tabId, undefined, undefined));
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.records = [
        landingRecord("chat-1", "chat"),
        landingRecord("html-1", "html"),
      ];
      hook.rerender(routeIntent(tabId, undefined, undefined));

      expect(openedTileIds()).toEqual(["chat-1"]);
    });
  });

  function coldFocusIntent(
    tabId: string,
    focusArtifactId: string,
    focusedAt: number,
  ): EpicRouteFocusIntent {
    return {
      ...routeIntent(tabId, undefined, undefined),
      focusArtifactId,
      focusedAt,
    };
  }

  it.each(["history", "preference"])(
    "restores a saved phase chat from %s",
    async (origin) => {
      await withRealCanvas("Phase", async ({ store, tabId, mount }) => {
        testState.useRealResolver = true;
        const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
        const saved = `${EPIC_ID}-phase-conversation`;
        act(() => {
          store.getState().ensureEmptyPaneInTab(tabId);
          store.getState().retireSeededOpenerPane(tabId);
        });
        testState.records = [
          landingRecord("other", "chat"),
          landingRecord(chatId, "chat"),
        ];
        if (origin === "preference") testState.lastFocusedNodeId = saved;
        mount(
          origin === "history"
            ? coldFocusIntent(tabId, saved, 41)
            : routeIntent(tabId, undefined, undefined),
        );
        await waitFor(() => expect(openedTileIds()).toEqual([chatId]));
      });
    },
  );

  it("opens the chat an optional focus names once the late list includes it", async () => {
    await withRealCanvas("Optional arrives", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.chatRecordListAuthoritative = false;
      testState.records = [];
      const focusedAt = 4_101;
      markOptionalFocusRequest(
        {
          epicId: EPIC_ID,
          artifactId: "chat-converted",
          focusedAt,
        },
        null,
      );
      const intent = coldFocusIntent(tabId, "chat-converted", focusedAt);
      const hook = mount(intent);
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.chatRecordListAuthoritative = true;
      testState.records = [
        landingRecord("chat-older", "chat"),
        landingRecord("chat-converted", "chat"),
      ];
      hook.rerender(intent);

      expect(openedTileIds()).toEqual(["chat-converted"]);
    });
  });

  it("lands on the ordinary chat when an optional focus is absent from the answered list", async () => {
    await withRealCanvas("Optional absent", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.chatRecordListAuthoritative = false;
      testState.records = [];
      const focusedAt = 4_102;
      markOptionalFocusRequest(
        {
          epicId: EPIC_ID,
          artifactId: "pty-gone",
          focusedAt,
        },
        null,
      );
      const intent = coldFocusIntent(tabId, "pty-gone", focusedAt);
      const hook = mount(intent);
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.chatRecordListAuthoritative = true;
      testState.records = [
        landingRecord("chat-landing", "chat"),
        landingRecord("spec-1", "spec"),
      ];
      hook.rerender(intent);

      expect(openedTileIds()).toEqual(["chat-landing"]);
    });
  });

  it("keeps waiting on an ordinary deep link the answered list lacks, then opens its record", async () => {
    await withRealCanvas("Ordinary waits", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.chatRecordListAuthoritative = false;
      testState.records = [];
      const focusedAt = 4_103;
      const intent = coldFocusIntent(tabId, "chat-late", focusedAt);
      const hook = mount(intent);
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.chatRecordListAuthoritative = true;
      testState.records = [landingRecord("chat-landing", "chat")];
      hook.rerender(intent);
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.records = [
        landingRecord("chat-landing", "chat"),
        landingRecord("chat-late", "chat"),
      ];
      hook.rerender(intent);

      expect(openedTileIds()).toEqual(["chat-late"]);
    });
  });

  it("replaces a populated canvas route once an optional focus is absent, and defers until then", async () => {
    testState.nestedFocusEnabled = true;
    testState.useRealResolver = true;
    testState.chatRecordListAuthoritative = false;
    testState.records = [];
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );
    const focusedAt = 4_201;
    markOptionalFocusRequest(
      {
        epicId: EPIC_ID,
        artifactId: "pty-absent",
        focusedAt,
      },
      null,
    );
    const optional = coldFocusIntent(TAB_ID, "pty-absent", focusedAt);
    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: optional },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(testState.navigate).not.toHaveBeenCalled();

    testState.chatRecordListAuthoritative = true;
    testState.records = [landingRecord("chat-other", "chat")];
    hook.rerender(optional);
    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(lastNavigateSearchPatch()).toMatchObject({
      focusPaneId: "pane-current",
      focusTileInstanceId: "tile-current",
    });
    expect(lastNavigateOptions()).toMatchObject({ replace: true });

    hook.unmount();
    testState.navigate.mockClear();
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: coldFocusIntent(TAB_ID, "chat-late", 4_202) },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(testState.navigate).not.toHaveBeenCalled();
  });

  it("lands normally when the route returns to an earlier optional focus the answered list lacks", async () => {
    await withRealCanvas("Earlier optional", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.chatRecordListAuthoritative = false;
      testState.records = [];
      const firstAt = 4_301;
      const secondAt = 4_302;
      markOptionalFocusRequest(
        {
          epicId: EPIC_ID,
          artifactId: "pty-first",
          focusedAt: firstAt,
        },
        null,
      );
      markOptionalFocusRequest(
        {
          epicId: EPIC_ID,
          artifactId: "pty-second",
          focusedAt: secondAt,
        },
        null,
      );
      const hook = mount(coldFocusIntent(tabId, "pty-second", secondAt));
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      const first = coldFocusIntent(tabId, "pty-first", firstAt);
      hook.rerender(first);
      await act(async () => {
        await Promise.resolve();
      });
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();

      testState.chatRecordListAuthoritative = true;
      testState.records = [
        landingRecord("chat-landing", "chat"),
        landingRecord("spec-1", "spec"),
      ];
      hook.rerender(first);

      expect(openedTileIds()).toEqual(["chat-landing"]);
    });
  });

  it("lands on a canvas with no layout when the route names a pane that is gone", async () => {
    await withRealCanvas("Stale route", async ({ tabId, mount }) => {
      testState.useRealResolver = true;
      testState.records = [landingRecord("chat-1", "chat")];
      mount(routeIntent(tabId, "pane-gone", "tile-gone"));
      await act(async () => {
        await Promise.resolve();
      });

      expect(openedTileIds()).toEqual(["chat-1"]);
    });
  });

  it("leaves a canvas that already shows a tile alone when the records arrive", async () => {
    testState.records = [];
    setSinglePaneCanvas(
      "pane-current",
      [
        {
          id: "current",
          instanceId: "tile-current",
          type: "blank",
          name: "New tab",
          hostId: "host-1",
        },
      ],
      "tile-current",
    );
    const intent: EpicRouteFocusIntent = {
      epicId: EPIC_ID,
      tabId: TAB_ID,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    };
    const hook = renderHook(
      (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
      { initialProps: intent },
    );

    testState.records = [{ id: "artifact-1" }];
    hook.rerender(intent);

    await act(async () => {
      await Promise.resolve();
    });
    expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "pane-current",
      "tile-current",
    );
  });

  it("closes removed record-backed tiles by tab instance id while preserving local git diff tiles", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    const gitTile: EpicCanvasTileRef = {
      id: "git-diff-local",
      instanceId: "inst-git-diff-local",
      type: "git-diff",
      name: "file.ts · Working",
      hostId: "host-1",
      repositoryContext: null,
      diff: {
        kind: "file",
        runningDir: "/repo",
        filePath: "src/file.ts",
        stage: "unstaged",
      },
      view: {
        collapsedFilePaths: [],
      },
    };
    const removedChat: EpicCanvasTileRef = {
      id: "removed-chat",
      instanceId: "inst-removed-chat",
      type: "chat",
      name: "Removed chat",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [gitTile.instanceId, removedChat.instanceId],
      activeTabId: "inst-git-diff-local",
      previewTabId: null,
      activationHistory: [gitTile.instanceId],
    };
    testState.canvasTiles = {
      [gitTile.instanceId]: gitTile,
      [removedChat.instanceId]: removedChat,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        "inst-removed-chat",
      );
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      "git-diff-local",
    );
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      "removed-chat",
    );
  });

  it("prunes an older closed instance after its record is authoritatively removed", async () => {
    testState.autoOpenTarget = null;
    const oldInstance = specTile(
      "deleted-artifact",
      "inst-deleted-artifact-old",
      "Deleted artifact",
    );
    const reopenedInstance = specTile(
      "deleted-artifact",
      "inst-deleted-artifact-reopened",
      "Deleted artifact",
    );
    // Simulate a closed view of this task that left an older instance in
    // recovery, followed by a manual open that created a distinct live instance.
    recordClosedHeaderTab({
      kind: "epic",
      tab: { epicId: EPIC_ID, tabId: "closed-view-tab", name: EPIC_ID },
      canvas: canvasWithSingleTile(oldInstance),
      index: 0,
    });
    testState.records = [{ id: oldInstance.id }];
    setSinglePaneCanvas(
      "reopened-pane",
      [reopenedInstance],
      reopenedInstance.instanceId,
    );

    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
        oldInstance.instanceId,
      ]);
    });

    // The authoritative record disappears remotely. The current reopened
    // instance closes, and the older recovery instance is removed as well.
    testState.records = [];
    hook.rerender({
      epicId: EPIC_ID,
      tabId: TAB_ID,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "reopened-pane",
        reopenedInstance.instanceId,
      );
      expect(recoveryTiles()).toEqual([]);
    });
  });

  it("prunes historical tiles with no open canvas while preserving other Epic and host scope", async () => {
    testState.autoOpenTarget = null;
    testState.records = [];
    const deletedArtifact = specTile(
      "deleted-artifact-rootless",
      "inst-deleted-artifact-rootless",
      "Deleted artifact",
    );
    const sameIdOtherEpic = specTile(
      deletedArtifact.id,
      "inst-deleted-artifact-other-epic",
      "Same artifact in another Epic",
    );
    const pendingClosedArtifact = specTile(
      "pending-closed-artifact",
      "inst-pending-closed-artifact",
      "Pending closed artifact",
    );
    const otherHostChat: EpicCanvasTileRef = {
      id: "other-host-chat",
      instanceId: "inst-other-host-chat",
      type: "chat",
      name: "Chat on another host",
      hostId: "host-2",
    };
    const recordClosedTask = (
      epicId: string,
      tabId: string,
      tile: EpicCanvasTileRef,
    ) =>
      recordClosedHeaderTab({
        kind: "epic",
        tab: { epicId, tabId, name: epicId },
        canvas: canvasWithSingleTile(tile),
        index: 0,
      });

    recordClosedTask(EPIC_ID, "closed-deleted-tab", deletedArtifact);
    recordClosedTask(EPIC_ID, "closed-pending-tab", pendingClosedArtifact);
    recordClosedTask("other-epic", "other-tab", sameIdOtherEpic);
    Object.assign(testState.canvasStore, {
      closedTilePayloadsByTabId: {
        [TAB_ID]: {
          [pendingClosedArtifact.instanceId]: {
            node: pendingClosedArtifact,
            pendingCreate: true,
          },
        },
      },
    });
    recordClosedTask(EPIC_ID, "other-host-tab", otherHostChat);

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
        pendingClosedArtifact.instanceId,
        sameIdOtherEpic.instanceId,
        otherHostChat.instanceId,
      ]);
    });
  });

  it("does not close a same-host chat until the local record list is authoritative", async () => {
    testState.autoOpenTarget = null;
    testState.chatRecordListAuthoritative = false;
    const unansweredChat: EpicCanvasTileRef = {
      id: "record-list-unanswered-chat",
      instanceId: "inst-record-list-unanswered-chat",
      type: "chat",
      name: "Record list unanswered",
      hostId: "host-1",
    };
    const removedSpec: EpicCanvasTileRef = {
      id: "removed-spec",
      instanceId: "inst-removed-spec",
      type: "spec",
      name: "Removed spec",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [unansweredChat.instanceId, removedSpec.instanceId],
      activeTabId: unansweredChat.instanceId,
      previewTabId: null,
      activationHistory: [unansweredChat.instanceId],
    };
    testState.canvasTiles = {
      [unansweredChat.instanceId]: unansweredChat,
      [removedSpec.instanceId]: removedSpec,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        removedSpec.instanceId,
      );
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      unansweredChat.instanceId,
    );
  });

  // A chat with no local record but still known to
  // `epic.listCloudChats` must NOT be reaped - a leased identity that never
  // adopted this chat's rows, not a genuine deletion.
  it("does not close a record-less chat tile that is still cloud-known", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    testState.cloudChatIds = new Set(["cloud-known-chat"]);
    const cloudKnownChat: EpicCanvasTileRef = {
      id: "cloud-known-chat",
      instanceId: "inst-cloud-known-chat",
      type: "chat",
      name: "Cloud-known chat",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [cloudKnownChat.instanceId],
      activeTabId: cloudKnownChat.instanceId,
      previewTabId: null,
      activationHistory: [cloudKnownChat.instanceId],
    };
    // The POSITIVE control, in the same pane: a chat that is neither
    // record-backed nor cloud-known, which the sweep must close. Waiting for
    // THAT close is what proves the sweep ran at all - `not.toHaveBeenCalled()`
    // on its own is satisfied by the first poll and passes just as happily when
    // `snapshotLoaded` or the cloud-list gate left the effect switched off,
    // which is the failure this suite's own mock comment warns about.
    const reapedChat: EpicCanvasTileRef = {
      id: "unknown-chat",
      instanceId: "inst-unknown-chat",
      type: "chat",
      name: "Neither local nor cloud-known",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [cloudKnownChat.instanceId, reapedChat.instanceId],
      activeTabId: cloudKnownChat.instanceId,
      previewTabId: null,
      activationHistory: [cloudKnownChat.instanceId],
    };
    testState.canvasTiles = {
      [cloudKnownChat.instanceId]: cloudKnownChat,
      [reapedChat.instanceId]: reapedChat,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        reapedChat.instanceId,
      );
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      cloudKnownChat.instanceId,
    );
  });

  // An `unverified` session's cloud-chat list is disabled for want of
  // AUTHORIZATION, not because there is nothing left to ask - the cloud rows
  // exist and this session simply may not look. `cloudChatListAuthorizesRecordSweep`
  // must fail closed on that ignorance, so a restored record-less chat tab
  // must survive under `unverified` even though the identical fixture is
  // reaped under `signed-in`. Both arms are asserted in one test: a
  // "does not close" assertion alone is satisfied by an effect that never ran
  // at all, so the SAME fixture reaped under `signed-in` is what proves the
  // unverified arm's silence means something.
  it("does not sweep a restored record-less chat tab for an unverified session, but does for signed-in", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    const restoredChat: EpicCanvasTileRef = {
      id: "restored-record-less-chat",
      instanceId: "inst-restored-record-less-chat",
      type: "chat",
      name: "Restored, record-less chat",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [restoredChat.instanceId],
      activeTabId: restoredChat.instanceId,
      previewTabId: null,
      activationHistory: [restoredChat.instanceId],
    };
    testState.canvasTiles = {
      [restoredChat.instanceId]: restoredChat,
    };

    // The unverified arm: the cloud list holds a real answer in this fixture
    // (isSuccess/isEnabled from the module mock), but `cloudAuthorized` is
    // `false` - modelling a session that may not spend the account's cloud
    // capability at all, not one whose list genuinely came back empty.
    testState.cloudAuthorized = false;
    const unverified = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    // There is nothing to `waitFor` on the negative arm itself (see the
    // comment above this test) - give the effect the same tick budget the
    // positive control below needs to actually run, then assert it did not
    // touch this tab.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalled();
    unverified.unmount();

    // The positive control: the identical fixture, `signed-in`
    // (`cloudAuthorized: true`), with no cloud row for this chat - a
    // genuinely dead record the sweep must reap. Proves the negative arm
    // above is silence because authorization was withheld, not because the
    // effect never ran.
    testState.cloudAuthorized = true;
    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        restoredChat.instanceId,
      );
    });
  });

  // The withheld verdict withholds only the CHAT answer, not the sweep. An
  // artifact is doc-shared, so its absence from the projection is evidence of
  // deletion whatever the cloud list can say - an unverified user deleting a
  // record in a local-homed epic must still see its tile close, while the
  // record-less same-host chat beside it stays open on the non-authoritative
  // chat-absence flag alone.
  it("still closes a removed artifact tile for an unverified session while keeping its record-less chat", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    testState.cloudAuthorized = false;
    const removedArtifact: EpicCanvasTileRef = {
      id: "removed-artifact",
      instanceId: "inst-removed-artifact",
      type: "spec",
      name: "Removed artifact",
      hostId: "host-1",
    };
    const restoredChat: EpicCanvasTileRef = {
      id: "restored-record-less-chat",
      instanceId: "inst-restored-record-less-chat",
      type: "chat",
      name: "Restored, record-less chat",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [removedArtifact.instanceId, restoredChat.instanceId],
      activeTabId: removedArtifact.instanceId,
      previewTabId: null,
      activationHistory: [removedArtifact.instanceId],
    };
    testState.canvasTiles = {
      [removedArtifact.instanceId]: removedArtifact,
      [restoredChat.instanceId]: restoredChat,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        removedArtifact.instanceId,
      );
    });
    expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledTimes(1);
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      restoredChat.instanceId,
    );
  });

  // A COLLABORATOR's row with the same host-minted chatId is not evidence the
  // viewer's tab is alive: the substitution resolver refuses to serve rows the
  // viewer does not own, so keeping the tab open on that row's strength would
  // leave it permanently loading. The liveness set filters by viewer
  // ownership, same as the resolver.
  it("closes a record-less chat tile whose only cloud row belongs to a collaborator", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    testState.cloudChatIds = new Set(["viewer-kept-chat"]);
    testState.cloudCollaboratorChatIds = new Set(["collaborator-only-chat"]);
    const keptChat: EpicCanvasTileRef = {
      id: "viewer-kept-chat",
      instanceId: "inst-viewer-kept-chat",
      type: "chat",
      name: "Viewer's cloud-known chat",
      hostId: "host-1",
    };
    const collaboratorOnlyChat: EpicCanvasTileRef = {
      id: "collaborator-only-chat",
      instanceId: "inst-collaborator-only-chat",
      type: "chat",
      name: "Collaborator's row only",
      hostId: "host-1",
    };
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [keptChat.instanceId, collaboratorOnlyChat.instanceId],
      activeTabId: keptChat.instanceId,
      previewTabId: null,
      activationHistory: [keptChat.instanceId],
    };
    testState.canvasTiles = {
      [keptChat.instanceId]: keptChat,
      [collaboratorOnlyChat.instanceId]: collaboratorOnlyChat,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        collaboratorOnlyChat.instanceId,
      );
    });
    // The viewer's own row keeps its tab, in the same sweep - the positive
    // control proving ownership is what made the difference.
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      keptChat.instanceId,
    );
  });

  // The other half of the same rule: a collaborator's chat owned by THIS host
  // is the chat a same-host tile names, because a host mints its chat ids. A
  // landing opens exactly that tile, and the sweep must not close it.
  it("keeps a record-less chat tile whose collaborator row is owned by the tile's host", async () => {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    testState.cloudCollaboratorChatIds = new Set(["collaborator-chat"]);
    testState.cloudOwnerHostId = "host-1";
    const collaboratorChat: EpicCanvasTileRef = {
      id: "collaborator-chat",
      instanceId: "inst-collaborator-chat",
      type: "chat",
      name: "Collaborator's chat on this host",
      hostId: "host-1",
    };
    const removedArtifact = specTile(
      "removed-artifact",
      "inst-removed-artifact",
      "Removed artifact",
    );
    testState.canvasRoot = {
      kind: "pane",
      id: "group-1",
      tabInstanceIds: [collaboratorChat.instanceId, removedArtifact.instanceId],
      activeTabId: collaboratorChat.instanceId,
      previewTabId: null,
      activationHistory: [collaboratorChat.instanceId],
    };
    testState.canvasTiles = {
      [collaboratorChat.instanceId]: collaboratorChat,
      [removedArtifact.instanceId]: removedArtifact,
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    // The removed artifact closing proves the sweep ran with authority.
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        removedArtifact.instanceId,
      );
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      collaboratorChat.instanceId,
    );
  });

  it("keeps editor focus when a canvas mutation re-runs an already-applied nested focus target", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    // Mirror the canvas DOM the focus restore queries: the selected tab layer
    // (an ancestor with `tabIndex=-1`) wraps the editable artifact body, just
    // like pane → tab layer → ProseMirror surface in the app.
    const paneEl = document.createElement("div");
    paneEl.setAttribute("data-group-id", "pane-current");
    paneEl.setAttribute("data-active", "true");
    paneEl.tabIndex = -1;
    const tileEl = document.createElement("div");
    tileEl.setAttribute("data-tab-instance-id", "tile-current");
    tileEl.setAttribute("data-selected", "true");
    tileEl.tabIndex = -1;
    const editorEl = document.createElement("textarea");
    tileEl.appendChild(editorEl);
    paneEl.appendChild(tileEl);
    document.body.appendChild(paneEl);

    try {
      const hook = renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-current",
            focusTileInstanceId: "tile-current",
          },
        },
      );

      // First application of the target legitimately restores focus to the tab
      // container - a genuine tab switch has no deeper focus to preserve.
      await waitFor(() => {
        expect(document.activeElement).toBe(tileEl);
      });

      // The user clicks into the body and starts typing.
      editorEl.focus();
      expect(document.activeElement).toBe(editorEl);

      // A title rename (Notion-style doc-title-follow, or a tab rename) mutates
      // the canvas, so `useEpicCanvas` hands back a new identity and the focus
      // effect re-runs with the SAME, still-applied target. It must not yank
      // focus back up to the tab container and eject the user from edit mode.
      testState.canvasTiles = {
        "tile-current": specTile("artifact-current", "tile-current", "Renamed"),
      };
      hook.rerender({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        focusPaneId: "pane-current",
        focusTileInstanceId: "tile-current",
      });
      await flushFocusRestore();

      expect(document.activeElement).toBe(editorEl);
    } finally {
      paneEl.remove();
    }
  });

  it("preserves a newly opened portalled control while applying its pane route focus", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    const paneEl = document.createElement("div");
    paneEl.setAttribute("data-group-id", "pane-current");
    paneEl.setAttribute("data-active", "true");
    paneEl.tabIndex = -1;
    const tileEl = document.createElement("div");
    tileEl.setAttribute("data-tab-instance-id", "tile-current");
    tileEl.setAttribute("data-selected", "true");
    tileEl.tabIndex = -1;
    paneEl.appendChild(tileEl);
    document.body.appendChild(paneEl);

    const portalInput = document.createElement("input");
    portalInput.setAttribute("aria-label", "Portalled picker search");
    document.body.appendChild(portalInput);
    const activationView = render(
      <PaneActivationOriginBoundary>
        <button type="button">Open model picker</button>
      </PaneActivationOriginBoundary>,
      { container: tileEl },
    );

    try {
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Open model picker" }),
      );
      portalInput.focus();

      renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-current",
            focusTileInstanceId: "tile-current",
          },
        },
      );

      await flushFocusRestore();
      expect(document.activeElement).toBe(portalInput);
    } finally {
      activationView.unmount();
      portalInput.remove();
      paneEl.remove();
    }
  });

  it("restores a requested primary editor after applying nested pane focus", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-target",
      [specTile("chat-target", "tile-target", "Target chat")],
      "tile-target",
    );

    const sourceEditor = document.createElement("textarea");
    document.body.appendChild(sourceEditor);
    sourceEditor.focus();

    const paneEl = document.createElement("div");
    paneEl.setAttribute("data-group-id", "pane-target");
    paneEl.setAttribute("data-active", "true");
    paneEl.tabIndex = -1;
    const tileEl = document.createElement("div");
    tileEl.setAttribute("data-tab-instance-id", "tile-target");
    tileEl.setAttribute("data-selected", "true");
    tileEl.tabIndex = -1;
    const composer = document.createElement("div");
    composer.setAttribute("data-chat-composer", "");
    const targetEditor = document.createElement("div");
    targetEditor.setAttribute("data-composer-editor", "");
    targetEditor.setAttribute("role", "textbox");
    targetEditor.setAttribute("aria-label", "Target chat composer");
    targetEditor.tabIndex = 0;
    composer.appendChild(targetEditor);
    tileEl.appendChild(composer);
    paneEl.appendChild(tileEl);
    document.body.appendChild(paneEl);

    requestNestedRoutePrimaryEditorFocus(EPIC_ID, TAB_ID, {
      paneId: "pane-target",
      tileInstanceId: "tile-target",
    });

    try {
      renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-target",
            focusTileInstanceId: "tile-target",
          },
        },
      );

      await flushFocusRestore();
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Target chat composer" }),
      );
    } finally {
      sourceEditor.remove();
      paneEl.remove();
    }
  });

  it("does not re-focus the tile when a rename fires while focus sits outside it (tab-strip rename)", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    // The tab-strip rename input lives in the pane but OUTSIDE the tile layer,
    // mirroring the real DOM (strip is a sibling of the tab body).
    const paneEl = document.createElement("div");
    paneEl.setAttribute("data-group-id", "pane-current");
    paneEl.setAttribute("data-active", "true");
    paneEl.tabIndex = -1;
    const renameInputEl = document.createElement("input");
    const tileEl = document.createElement("div");
    tileEl.setAttribute("data-tab-instance-id", "tile-current");
    tileEl.setAttribute("data-selected", "true");
    tileEl.tabIndex = -1;
    paneEl.appendChild(renameInputEl);
    paneEl.appendChild(tileEl);
    document.body.appendChild(paneEl);

    try {
      const hook = renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-current",
            focusTileInstanceId: "tile-current",
          },
        },
      );

      // Tab was activated earlier: its focus restore has already run once.
      await waitFor(() => {
        expect(document.activeElement).toBe(tileEl);
      });

      // The user opens the tab's rename input and commits. Focus is in the
      // strip input (not the tile) and the commit mutates the canvas.
      renameInputEl.focus();
      expect(document.activeElement).toBe(renameInputEl);

      testState.canvasTiles = {
        "tile-current": specTile("artifact-current", "tile-current", "Renamed"),
      };
      hook.rerender({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        focusPaneId: "pane-current",
        focusTileInstanceId: "tile-current",
      });
      await flushFocusRestore();

      // The rename did not change the focus target, so the restore must not
      // fire and stamp the stray selection ring onto the tile.
      expect(document.activeElement).toBe(renameInputEl);
    } finally {
      paneEl.remove();
    }
  });

  it("ticket 21 slice 4: prefers the hosted record over the real selected physical wrapper (design-review F4)", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-hosted",
      [specTile("chat-hosted", "tile-hosted", "Hosted chat")],
      "tile-hosted",
    );

    // Physical pane AND the real selected-tab wrapper `TabGroupView` keeps
    // mounted around `TileSurfaceSlot`'s bare geometry anchor for a hosted
    // chat - both carry the SAME instanceId a naive physical-only query would
    // match first. Its presence must not shadow the hosted fallback.
    const paneEl = document.createElement("div");
    paneEl.setAttribute("data-group-id", "pane-hosted");
    paneEl.setAttribute("data-active", "true");
    paneEl.tabIndex = -1;
    document.body.appendChild(paneEl);

    const selectedWrapperEl = document.createElement("div");
    selectedWrapperEl.setAttribute("data-tab-instance-id", "tile-hosted");
    selectedWrapperEl.setAttribute("data-selected", "true");
    selectedWrapperEl.tabIndex = -1;
    document.body.appendChild(selectedWrapperEl);

    const hostedRecord = document.createElement("div");
    hostedRecord.setAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE, "tile-hosted");
    hostedRecord.setAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE, "pane-hosted");
    hostedRecord.tabIndex = -1;
    document.body.appendChild(hostedRecord);

    // Park focus elsewhere so focusNestedRouteTarget will pull it onto the
    // resolved element (rather than no-opping because focus is already inside).
    const outside = document.createElement("button");
    outside.type = "button";
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    try {
      renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-hosted",
            focusTileInstanceId: "tile-hosted",
          },
        },
      );

      await flushFocusRestore();
      // Direct signal: focus landed on the hosted record, NOT the real
      // selected physical wrapper that is also present and would otherwise
      // be found first by the physical query.
      expect(document.activeElement).toBe(hostedRecord);
      expect(document.activeElement).not.toBe(selectedWrapperEl);
    } finally {
      outside.remove();
      hostedRecord.remove();
      selectedWrapperEl.remove();
      paneEl.remove();
    }
  });

  it.each([
    { route: "its tile", focusTileInstanceId: "tile-hosted" },
    { route: "its pane", focusTileInstanceId: undefined },
  ])(
    "keeps focus on a field drawn over a hosted tile's page while applying a route to $route",
    async ({ focusTileInstanceId }) => {
      testState.nestedFocusEnabled = true;
      setSinglePaneCanvas(
        "pane-hosted",
        [specTile("browser-hosted", "tile-hosted", "Hosted browser")],
        "tile-hosted",
      );

      const hostedRecord = document.createElement("div");
      hostedRecord.setAttribute(
        HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
        "tile-hosted",
      );
      hostedRecord.setAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE, "pane-hosted");
      hostedRecord.setAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE, TAB_ID);
      hostedRecord.tabIndex = -1;
      const paneEl = document.createElement("div");
      paneEl.setAttribute("data-group-id", "pane-hosted");
      paneEl.setAttribute("data-active", "true");
      paneEl.tabIndex = -1;
      document.body.append(hostedRecord, paneEl);

      // The page and what is drawn over it live in the guest layer, outside the
      // tile's record; only the page's own element names the record's owners.
      const guestWrapper = document.createElement("div");
      guestWrapper.setAttribute(
        HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
        "tile-hosted",
      );
      guestWrapper.setAttribute(HOSTED_TILE_PANE_ID_ATTRIBUTE, "pane-hosted");
      guestWrapper.setAttribute(HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE, TAB_ID);
      const overlayField = document.createElement("input");
      overlayField.setAttribute("aria-label", "Page dialog answer");
      document.body.append(guestWrapper, overlayField);

      const activation = renderHook(
        () =>
          usePaneActivationOwnership({
            active: false,
            activate: () => undefined,
          }),
        {},
      );

      try {
        activation.result.current.claimPointerDown({
          defaultPrevented: false,
          scope: guestWrapper,
          target: overlayField,
        });
        overlayField.focus();

        renderHook(
          (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
          {
            initialProps: {
              epicId: EPIC_ID,
              tabId: TAB_ID,
              focusedAt: undefined,
              focusArtifactId: undefined,
              focusThreadId: undefined,
              focusAgentPublicId: undefined,
              focusPaneId: "pane-hosted",
              focusTileInstanceId,
            },
          },
        );

        await flushFocusRestore();
        expect(document.activeElement).toBe(overlayField);
      } finally {
        activation.unmount();
        overlayField.remove();
        guestWrapper.remove();
        paneEl.remove();
        hostedRecord.remove();
      }
    },
  );

  it("ticket 21 slice 4: falls back to the physical selected wrapper when no hosted record exists (switch-off parity)", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-unhosted",
      [specTile("chat-unhosted", "tile-unhosted", "Unhosted chat")],
      "tile-unhosted",
    );

    // No hosted record anywhere - mirrors the switch-off / non-chat-tile
    // shape, where `findHostedTileElement` always misses and the ORIGINAL
    // physical lookup must still resolve as before.
    const selectedWrapperEl = document.createElement("div");
    selectedWrapperEl.setAttribute("data-tab-instance-id", "tile-unhosted");
    selectedWrapperEl.setAttribute("data-selected", "true");
    selectedWrapperEl.tabIndex = -1;
    document.body.appendChild(selectedWrapperEl);

    const outside = document.createElement("button");
    outside.type = "button";
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    try {
      renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: {
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            focusPaneId: "pane-unhosted",
            focusTileInstanceId: "tile-unhosted",
          },
        },
      );

      await flushFocusRestore();
      expect(document.activeElement).toBe(selectedWrapperEl);
    } finally {
      outside.remove();
      selectedWrapperEl.remove();
    }
  });

  it("marks the bookkeeping route replace so a late commit cannot be mistaken for user intent", async () => {
    testState.nestedFocusEnabled = true;
    setSinglePaneCanvas(
      "pane-current",
      [specTile("artifact-current", "tile-current", "Current artifact")],
      "tile-current",
    );

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      {
        initialProps: {
          epicId: EPIC_ID,
          tabId: TAB_ID,
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          focusPaneId: undefined,
          focusTileInstanceId: undefined,
        },
      },
    );

    await waitFor(() => {
      expect(testState.navigate).toHaveBeenCalled();
    });
    expect(testState.navigate.mock.calls.at(-1)?.[0]).toMatchObject({
      to: "/epics/$epicId/$tabId",
      params: { epicId: EPIC_ID, tabId: TAB_ID },
      replace: true,
    });

    const options = lastNavigateOptions();
    const state = options.state;
    if (!isStateUpdater(state)) {
      throw new Error("expected navigate state updater");
    }
    expect(isRouteBookkeepingState(state({}))).toBe(true);
  });
  describe("the record sweep where the task is read through the index lane", () => {
    const sessions: ArtifactIndexSession[] = [];
    const INTENT: EpicRouteFocusIntent = {
      epicId: EPIC_ID,
      tabId: TAB_ID,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    };
    const KEPT = specTile("lane-kept", "inst-lane-kept", "Kept");
    const OTHER = specTile("lane-other", "inst-lane-other", "Other");
    const CHAT_TILE: EpicCanvasTileRef = {
      id: "lane-chat",
      instanceId: "inst-lane-chat",
      type: "chat",
      name: "Removed chat",
      hostId: "host-1",
    };

    // The file's setup cleans up per file, not per test: a sweep left mounted
    // would render on into the cases after it.
    const mounted: Array<() => void> = [];

    afterEach(() => {
      for (const unmount of mounted.splice(0)) unmount();
      for (const session of sessions.splice(0)) session.dispose();
    });

    function sessionOn(lane: FakeEpicIndexLane): ArtifactIndexSession {
      const session = indexSessionOnLane(EPIC_ID, lane);
      sessions.push(session);
      return session;
    }

    function mountSweep(session: ArtifactIndexSession | null) {
      const hook = renderHook(
        (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
        {
          initialProps: INTENT,
          wrapper: ({ children }: { readonly children: ReactNode }) => (
            <ArtifactIndexSessionContext.Provider value={session}>
              {children}
            </ArtifactIndexSessionContext.Provider>
          ),
        },
      );
      mounted.push(() => hook.unmount());
      return hook;
    }

    /** The projection of a real state@2 session holds no artifact rows. */
    function openTabs(...tabs: readonly EpicCanvasTileRef[]): void {
      testState.autoOpenTarget = null;
      testState.records = [];
      setSinglePaneCanvas("lane-pane", tabs, tabs[0].instanceId);
    }

    async function answered(
      session: ArtifactIndexSession,
      ids: readonly string[],
    ): Promise<void> {
      for (const id of ids) {
        await waitFor(() =>
          expect(indexPinOf(session.store.getState(), id)?.answer).toBeTruthy(),
        );
      }
    }

    const closed = () => vi.mocked(testState.canvasStore.closeCanvasTab);

    it("keeps an artifact tab the projection does not hold while its pin is live", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(KEPT.id, {})]);
      openTabs(KEPT);
      const session = sessionOn(lane);

      mountSweep(session);
      await answered(session, [KEPT.id]);

      expect(closed()).not.toHaveBeenCalled();
    });

    it("closes an artifact tab whose pin was answered deleted, in the background too", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(KEPT.id, {})]);
      lane.remove([markerOf(OTHER.id)]);
      openTabs(KEPT, OTHER);
      const session = sessionOn(lane);

      mountSweep(session);

      await waitFor(() =>
        expect(closed()).toHaveBeenCalledWith(
          TAB_ID,
          "lane-pane",
          OTHER.instanceId,
        ),
      );
      expect(closed()).toHaveBeenCalledTimes(1);
    });

    it("keeps an artifact tab the computer does not know, for its tile to say so", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      openTabs(KEPT);
      const session = sessionOn(lane);

      mountSweep(session);
      await answered(session, [KEPT.id]);

      expect(closed()).not.toHaveBeenCalled();
    });

    it("keeps an artifact tab while its pin has no answer, and closes it when the answer is a deletion", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
      lane.remove([markerOf(KEPT.id)]);
      openTabs(KEPT);
      const session = sessionOn(lane);

      mountSweep(session);
      await waitFor(() =>
        expect(indexPinOf(session.store.getState(), KEPT.id)).not.toBeNull(),
      );
      expect(closed()).not.toHaveBeenCalled();

      act(() => lane.flush());

      await waitFor(() =>
        expect(closed()).toHaveBeenCalledWith(
          TAB_ID,
          "lane-pane",
          KEPT.instanceId,
        ),
      );
    });

    it("keeps an artifact tab being created on this device, whatever its pin says", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.remove([markerOf(KEPT.id)]);
      openTabs(KEPT);
      Object.assign(testState.canvasStore, {
        pendingCreateArtifactIds: new Set([KEPT.id]),
      });
      const session = sessionOn(lane);

      mountSweep(session);
      await answered(session, [KEPT.id]);

      expect(closed()).not.toHaveBeenCalled();
    });

    it("still sweeps a chat tab by the projection, and pins none", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(KEPT.id, {})]);
      openTabs(KEPT, CHAT_TILE);
      const session = sessionOn(lane);

      mountSweep(session);

      await waitFor(() =>
        expect(closed()).toHaveBeenCalledWith(
          TAB_ID,
          "lane-pane",
          CHAT_TILE.instanceId,
        ),
      );
      await answered(session, [KEPT.id]);
      const pinned = lane.sessions.flatMap((laneSession) =>
        laneSession
          .sentOfKind("pin")
          .flatMap((frame) => frame.pins.map((pin) => pin.artifactId)),
      );
      expect(pinned).toEqual([KEPT.id]);
    });

    describe("where the projection cannot decide", () => {
      const cases: ReadonlyArray<{
        readonly name: string;
        readonly arrange: () => void;
      }> = [
        {
          name: "an authorized session's cloud-chat list is still loading",
          arrange: () => {
            testState.cloudAuthorized = true;
            testState.cloudChatListAnswered = false;
          },
        },
        {
          name: "an authorized session's cloud-chat list failed with a transport error",
          arrange: () => {
            testState.cloudAuthorized = true;
            testState.cloudChatListAnswered = false;
            testState.cloudChatListFault = "failed";
          },
        },
        {
          name: "the task's snapshot has not loaded",
          arrange: () => {
            testState.snapshotLoaded = false;
          },
        },
      ];

      it.each(cases)(
        "closes an artifact tab whose pin answered deleted and keeps a record-less chat tab when $name",
        async ({ arrange }) => {
          const lane = new FakeEpicIndexLane({
            autoConnect: true,
            mode: "sync",
          });
          lane.remove([markerOf(OTHER.id)]);
          openTabs(OTHER, CHAT_TILE);
          arrange();
          const session = sessionOn(lane);

          mountSweep(session);

          await waitFor(() =>
            expect(closed()).toHaveBeenCalledWith(
              TAB_ID,
              "lane-pane",
              OTHER.instanceId,
            ),
          );
          expect(closed()).not.toHaveBeenCalledWith(
            TAB_ID,
            "lane-pane",
            CHAT_TILE.instanceId,
          );
        },
      );
    });

    it("releases the pin of an artifact tab once it is closed", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(KEPT.id, {}), entryOf(OTHER.id, {})]);
      openTabs(KEPT, OTHER);
      const session = sessionOn(lane);
      const hook = mountSweep(session);
      await answered(session, [KEPT.id, OTHER.id]);

      openTabs(KEPT);
      hook.rerender(INTENT);

      await waitFor(() =>
        expect(indexPinOf(session.store.getState(), OTHER.id)).toBeNull(),
      );
      expect(indexPinOf(session.store.getState(), KEPT.id)).not.toBeNull();
    });

    it("does not prune a closed artifact tile from recovery, which nobody pins", async () => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf(KEPT.id, {})]);
      const gone = specTile("lane-recovered", "inst-lane-recovered", "Closed");
      recordClosedHeaderTab({
        kind: "epic",
        tab: { epicId: EPIC_ID, tabId: "closed-view-tab", name: EPIC_ID },
        canvas: canvasWithSingleTile(gone),
        index: 0,
      });
      openTabs(KEPT);
      const session = sessionOn(lane);

      mountSweep(session);
      await answered(session, [KEPT.id]);

      expect(recoveryTiles().map(({ tile }) => tile.instanceId)).toEqual([
        gone.instanceId,
      ]);
    });
  });
});

describe("useEpicRouteSynchronization - a bot that moved computers", () => {
  const MOVED_CHAT_ID = "chat-moved";
  const OLD_TAB: EpicCanvasTileRef = {
    id: MOVED_CHAT_ID,
    instanceId: "inst-moved-old",
    type: "chat",
    name: "Moved bot",
    hostId: "host-1",
    ownerUserId: "user-1",
  };
  const NEW_HOST = "host-2";

  beforeEach(() => {
    resetStores();
    testState.autoOpenTarget = null;
    // Both tabs are the task's records, so the record sweep leaves them open.
    testState.records = [{ id: MOVED_CHAT_ID }, { id: "spec-1" }];
  });
  afterEach(resetStores);

  function holdChatRefs(
    rows: ReadonlyArray<{
      readonly hostId: string;
      readonly ownerEpoch: number;
      readonly deltaSeq: number | null;
    }>,
  ): void {
    testState.openEpicState = {
      ...testState.openEpicState,
      chatRecordRefs: {
        byKey: Object.fromEntries(
          rows.map((row) => [
            row.hostId,
            {
              chatId: MOVED_CHAT_ID,
              ownerUserId: "user-1",
              title: "Moved bot",
              publicId: null,
              pendingMove: false,
              listedHarnessId: null,
              runSettingsSummary: null,
              readById: null,
              ...row,
            },
          ]),
        ),
      },
    };
  }

  function holdProjectionOn(hostId: string): void {
    holdTaskChats([
      { ...settledBotChat(MOVED_CHAT_ID), title: "Moved bot", hostId },
    ]);
  }

  function holdCloudRowOwnedBy(hostId: string): void {
    testState.cloudChatIds = new Set([MOVED_CHAT_ID]);
    testState.cloudOwnerHostId = hostId;
  }

  interface PaneRead {
    readonly tabInstanceIds: readonly string[];
    readonly activeTabId: string | null;
    readonly tiles: Readonly<Record<string, EpicCanvasTileRef | undefined>>;
  }

  interface MountedPane {
    /** Applies `change` to the task's sources and tells the mounted hook. */
    readonly announce: (change: () => void) => void;
    readonly read: () => PaneRead;
  }

  /** Mounts over a pane showing the moved bot's tab first and a spec after it. */
  async function withMovedBotPane(
    run: (pane: MountedPane) => Promise<void>,
  ): Promise<void> {
    await withRealCanvas("Moved bot", async ({ store, tabId, mount }) => {
      store.getState().openTileInTab(tabId, OLD_TAB);
      store
        .getState()
        .openTileInTab(tabId, specTile("spec-1", "inst-spec", "Spec"));
      const paneId = activePaneIdOf(store, tabId);
      store.getState().setActiveTileTab(tabId, paneId, OLD_TAB.instanceId);
      const intent: EpicRouteFocusIntent = {
        epicId: EPIC_ID,
        tabId,
        focusedAt: undefined,
        focusArtifactId: undefined,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        focusPaneId: undefined,
        focusTileInstanceId: undefined,
      };
      const hook = mount(intent);

      await run({
        announce: (change) => {
          const previous = testState.openEpicState;
          act(() => {
            change();
            publishEpicState(previous);
            hook.rerender(intent);
          });
        },
        read: () => {
          const canvas = store.getState().canvasByTabId[tabId];
          const pane = findPaneById(canvas?.root ?? null, paneId);
          if (canvas === undefined || pane === null) {
            throw new Error("expected the pane");
          }
          return {
            tabInstanceIds: pane.tabInstanceIds,
            activeTabId: pane.activeTabId,
            tiles: canvas.tilesByInstanceId,
          };
        },
      });
    });
  }

  it.each([
    {
      source: "the task's projection",
      change: () => holdProjectionOn(NEW_HOST),
    },
    {
      source: "a chat record ref",
      change: () =>
        holdChatRefs([{ hostId: NEW_HOST, ownerEpoch: 1, deltaSeq: null }]),
    },
    {
      source: "the cloud chat list",
      change: () => holdCloudRowOwnedBy(NEW_HOST),
    },
    {
      source: "the environment's rows",
      change: () => {
        testState.cloudOwnerHostId = NEW_HOST;
        testState.cloudArmRows = [cloudRow(MOVED_CHAT_ID, true)];
      },
    },
  ])(
    "swaps the open tab for a fresh one on the new host, in place, when $source says the bot moved",
    async ({ change }) => {
      await withMovedBotPane(async (pane) => {
        pane.announce(change);

        await waitFor(() => {
          const { tabInstanceIds, activeTabId, tiles } = pane.read();
          const [movedId, specId] = tabInstanceIds;
          // A tile's host is fixed for its instance, so the move is a new one.
          expect(movedId).not.toBe(OLD_TAB.instanceId);
          expect(tiles[OLD_TAB.instanceId]).toBeUndefined();
          expect(tiles[movedId]).toEqual({
            ...OLD_TAB,
            instanceId: movedId,
            hostId: NEW_HOST,
          });
          expect(activeTabId).toBe(movedId);
          expect(specId).toBe("inst-spec");
        });
      });
    },
  );

  it("reads the list again for a live transfer, moves only once the list names the new host, and stays there", async () => {
    holdCloudRowOwnedBy(OLD_TAB.hostId);
    const movedHost = (pane: MountedPane): string | undefined => {
      const { tabInstanceIds, tiles } = pane.read();
      return tiles[tabInstanceIds[0]]?.hostId;
    };

    await withMovedBotPane(async (pane) => {
      // The host being left still records the chat as its own.
      pane.announce(() => {
        holdProjectionOn(OLD_TAB.hostId);
        holdChatRefs([
          { hostId: OLD_TAB.hostId, ownerEpoch: 0, deltaSeq: 4 },
          { hostId: NEW_HOST, ownerEpoch: 1, deltaSeq: 1 },
        ]);
      });
      await waitFor(() => {
        expect(testState.refetchCloudChats).toHaveBeenCalledTimes(1);
      });
      expect(pane.read().tabInstanceIds[0]).toBe(OLD_TAB.instanceId);

      pane.announce(() => holdCloudRowOwnedBy(NEW_HOST));
      await waitFor(() => {
        expect(movedHost(pane)).toBe(NEW_HOST);
      });

      pane.announce(() => holdProjectionOn(OLD_TAB.hostId));
      expect(movedHost(pane)).toBe(NEW_HOST);
      expect(testState.refetchCloudChats).toHaveBeenCalledTimes(1);
    });
  });
});

describe("useEpicRouteSynchronization closing a chat tab on a removal fact", () => {
  type FactsPatch = Partial<
    Pick<
      OpenEpicState,
      | "chatListCoverage"
      | "chatRetractions"
      | "absentIds"
      | "confirmedChatDeletions"
    >
  >;

  const OWNER = "user-1";

  /** The removal frame of the chat {@link chatTab} opens. */
  const DELETED_HERE = { "host-1": { [OWNER]: "deleted" } } as const;

  // The sweep re-renders when a held open changes, so a hook an earlier test
  // left mounted must be gone before this suite files one.
  beforeEach(() => {
    cleanup();
    resetStores();
  });
  afterEach(() => {
    cleanup();
    resetStores();
  });

  function chatTabOn(id: string, hostId: string): EpicCanvasTileRef {
    return {
      id,
      instanceId: `inst-${id}`,
      type: "chat",
      name: id,
      hostId,
      ownerUserId: OWNER,
    };
  }

  function chatTab(id: string): EpicCanvasTileRef {
    return chatTabOn(id, "host-1");
  }

  function holdFacts(patch: FactsPatch): void {
    testState.openEpicState = { ...testState.openEpicState, ...patch };
  }

  function openTabs(tabs: ReadonlyArray<EpicCanvasTileRef>): void {
    testState.autoOpenTarget = null;
    testState.records = [{ id: "live-artifact" }];
    setSinglePaneCanvas("group-1", tabs, tabs[0].instanceId);
  }

  function recordClosedChat(tile: EpicCanvasTileRef): void {
    recordClosedHeaderTab({
      kind: "epic",
      tab: { epicId: EPIC_ID, tabId: `closed-${tile.id}`, name: EPIC_ID },
      canvas: canvasWithSingleTile(tile),
      index: 0,
    });
  }

  function mountSweep(): { readonly rerender: () => void } {
    const intent = routeIntent(TAB_ID, undefined, undefined);
    const hook = renderHook(
      (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
      { initialProps: intent },
    );
    return { rerender: () => hook.rerender(intent) };
  }

  async function expectClosed(tile: EpicCanvasTileRef): Promise<void> {
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "group-1",
        tile.instanceId,
      );
    });
  }

  function retiredInstanceIds(): ReadonlyArray<string> {
    return vi
      .mocked(testState.canvasStore.retireChatTileInstances)
      .mock.calls.flatMap(([epicId, instanceIds]) =>
        epicId === EPIC_ID ? [...instanceIds] : [],
      );
  }

  /** A close on a fact that outranks presence goes through the fake store's retire action. */
  async function expectRetired(tile: EpicCanvasTileRef): Promise<void> {
    await waitFor(() => {
      expect(retiredInstanceIds()).toContain(tile.instanceId);
    });
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      tile.instanceId,
    );
  }

  function expectKeptOpen(tile: EpicCanvasTileRef): void {
    expect(testState.canvasStore.closeCanvasTab).not.toHaveBeenCalledWith(
      TAB_ID,
      "group-1",
      tile.instanceId,
    );
    expect(retiredInstanceIds()).not.toContain(tile.instanceId);
  }

  function recoveredInstanceIds(): ReadonlyArray<string> {
    return recoveryTiles().map(({ tile }) => tile.instanceId);
  }

  describe("under whole coverage", () => {
    it("keeps a record-less chat tab with a retraction until the record list has answered", async () => {
      testState.chatRecordListAuthoritative = false;
      const retracted = chatTab("whole-retracted-unanswered");
      const removedSpec = specTile("whole-removed-spec", "inst-removed", "x");
      holdFacts({ chatRetractions: { [retracted.id]: DELETED_HERE } });
      openTabs([retracted, removedSpec]);

      mountSweep();

      await expectClosed(removedSpec);
      expectKeptOpen(retracted);
    });

    it("closes that tab once the record list has answered", async () => {
      const retracted = chatTab("whole-retracted-answered");
      holdFacts({ chatRetractions: { [retracted.id]: DELETED_HERE } });
      openTabs([retracted]);

      mountSweep();

      await expectClosed(retracted);
    });

    it("closes a tab whose chat this app deleted once the lists have answered", async () => {
      const deleted = chatTab("whole-own-delete");
      holdFacts({
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: deleted.id },
        ],
      });
      openTabs([deleted]);

      mountSweep();

      await expectClosed(deleted);
    });

    it("keeps a tab whose chat the answered list still holds despite a confirmed delete", async () => {
      const held = chatTab("whole-held-chat");
      const gone = chatTab("whole-gone-chat");
      holdTaskChats([settledBotChat(held.id)]);
      holdFacts({
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: held.id },
        ],
      });
      openTabs([held, gone]);

      mountSweep();

      await expectClosed(gone);
      expectKeptOpen(held);
    });
  });

  describe("under unarchived coverage", () => {
    it("keeps a record-less chat tab with no removal fact, and keeps its recovery payload", async () => {
      const unknown = chatTab("unarchived-unknown");
      const retracted = chatTab("unarchived-control");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [retracted.id]: DELETED_HERE },
      });
      openTabs([unknown, retracted]);
      recordClosedChat(unknown);
      recordClosedChat(retracted);

      mountSweep();

      await expectClosed(retracted);
      expectKeptOpen(unknown);
      expect(recoveredInstanceIds()).toEqual([unknown.instanceId]);
    });

    it("closes a tab whose chat was retracted", async () => {
      const retracted = chatTab("unarchived-retracted");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: {
          [retracted.id]: { "host-1": { [OWNER]: "revoked" } },
        },
      });
      openTabs([retracted]);

      mountSweep();

      await expectClosed(retracted);
    });

    it("closes a tab on this app's own confirmed delete, but not on one from another host", async () => {
      const deleted = chatTab("unarchived-own-delete");
      const otherHost = chatTab("unarchived-other-host-delete");
      const otherOwner = chatTab("unarchived-other-owner-delete");
      const control = chatTab("unarchived-own-delete-control");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [control.id]: DELETED_HERE },
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: deleted.id },
          { ownerUserId: OWNER, originHostId: "host-2", chatId: otherHost.id },
          {
            ownerUserId: "user-2",
            originHostId: "host-1",
            chatId: otherOwner.id,
          },
        ],
      });
      openTabs([deleted, otherHost, otherOwner, control]);

      mountSweep();

      await expectClosed(control);
      await expectRetired(deleted);
      expectKeptOpen(otherHost);
      expectKeptOpen(otherOwner);
    });

    it("closes a tab whose id is absent and prunes its recovery payload", async () => {
      const absent = chatTab("unarchived-absent");
      holdFacts({
        chatListCoverage: "unarchived",
        absentIds: new Set([absent.id]),
      });
      openTabs([absent]);
      recordClosedChat(absent);

      mountSweep();

      await expectClosed(absent);
      expect(recoveredInstanceIds()).toEqual([]);
    });

    it("leaves the closed tab closed when the absent entry is later dropped", async () => {
      const absent = chatTab("unarchived-absent-dropped");
      holdFacts({
        chatListCoverage: "unarchived",
        absentIds: new Set([absent.id]),
      });
      openTabs([absent]);
      recordClosedChat(absent);
      const hook = mountSweep();
      await expectClosed(absent);
      await waitFor(() => {
        expect(recoveredInstanceIds()).toEqual([]);
      });
      const closesBefore = vi.mocked(testState.canvasStore.closeCanvasTab).mock
        .calls.length;
      testState.canvasRoot = {
        kind: "pane",
        id: "group-1",
        tabInstanceIds: [],
        activeTabId: null,
        previewTabId: null,
        activationHistory: [],
      };
      testState.canvasTiles = {};

      const previous = testState.openEpicState;
      holdFacts({ absentIds: new Set<string>() });
      act(() => {
        publishEpicState(previous);
      });
      hook.rerender();

      expect(
        vi.mocked(testState.canvasStore.closeCanvasTab).mock.calls,
      ).toHaveLength(closesBefore);
      expect(tileNavigationMocks.openTile).not.toHaveBeenCalled();
      expect(recoveredInstanceIds()).toEqual([]);
    });

    it("retires a deleted chat's tab and names who removed an artifact in the same sweep", async () => {
      recordNegotiatedStreamMethodVersions(
        "host-1",
        new Map([["epic.state.subscribe", { major: 1, minor: 9 }]]),
      );
      testState.membersByUserId = {
        "user-alice": { displayName: "Alice", avatarUrl: null },
      };
      const deleted = chatTab("unarchived-deleted-with-artifact");
      const spec = specTile("spec-removed", "inst-spec-removed", "Design Doc");
      holdFacts({
        chatListCoverage: "unarchived",
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: deleted.id },
        ],
      });
      testState.openEpicState = {
        ...testState.openEpicState,
        deletedArtifacts: {
          allIds: [spec.id],
          byId: {
            [spec.id]: {
              id: spec.id,
              kind: "spec",
              title: "Design Doc",
              deletedAt: "2026-12-24T12:00:00.000Z",
              status: null,
              removedBy: { kind: "person", userId: "user-alice" },
            },
          },
        },
      };
      openTabs([deleted, spec]);

      mountSweep();

      await expectRetired(deleted);
      await expectClosed(spec);
      expect(retiredInstanceIds()).not.toContain(spec.instanceId);
      expect(testState.toastCalls).toEqual(["Design Doc was removed by Alice"]);
    });
  });

  describe("under unarchived coverage, with the cloud chat list", () => {
    it("closes a retracted chat's tab while the cloud list is pending, and closes an absent id's tab once it answers", async () => {
      testState.cloudChatListAnswered = false;
      const retracted = chatTab("cloud-pending-retracted");
      const absent = chatTab("cloud-pending-absent");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [retracted.id]: DELETED_HERE },
        absentIds: new Set([absent.id]),
      });
      openTabs([retracted, absent]);

      const hook = mountSweep();

      await expectClosed(retracted);
      expectKeptOpen(absent);

      testState.cloudChatListAnswered = true;
      hook.rerender();

      await expectClosed(absent);
    });

    it("closes a retracted chat's tab that a cloud row keeps live, and keeps an absent id's tab that a cloud row keeps live", async () => {
      const retracted = chatTab("cloud-known-retracted");
      const absent = chatTab("cloud-known-absent");
      testState.cloudChatIds = new Set([retracted.id, absent.id]);
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [retracted.id]: DELETED_HERE },
        absentIds: new Set([absent.id]),
      });
      openTabs([retracted, absent]);

      mountSweep();

      await expectClosed(retracted);
      expectKeptOpen(absent);
    });
  });

  describe("under unarchived coverage, when a fact outranks presence", () => {
    it("closes a tab bound to another host on this app's own delete and prunes its recovery payload", async () => {
      const remote = chatTabOn("outranks-own-delete-remote", "host-2");
      holdFacts({
        chatListCoverage: "unarchived",
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-2", chatId: remote.id },
        ],
      });
      openTabs([remote]);
      recordClosedChat(remote);

      mountSweep();

      await expectRetired(remote);
      expect(recoveredInstanceIds()).toEqual([]);
    });

    it("keeps a tab bound to another host and owned by another user on a retraction of the same id, with its recovery payload", async () => {
      const deletedRemote = {
        ...chatTabOn("outranks-deleted-remote", "host-2"),
        ownerUserId: "user-2",
      };
      const revokedRemote = {
        ...chatTabOn("outranks-revoked-remote", "host-2"),
        ownerUserId: "user-2",
      };
      const control = chatTab("outranks-control");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: {
          [deletedRemote.id]: DELETED_HERE,
          [revokedRemote.id]: { "host-1": { [OWNER]: "revoked" } },
          [control.id]: DELETED_HERE,
        },
      });
      openTabs([deletedRemote, revokedRemote, control]);
      recordClosedChat(deletedRemote);
      recordClosedChat(revokedRemote);

      mountSweep();

      await expectClosed(control);
      expectKeptOpen(deletedRemote);
      expectKeptOpen(revokedRemote);
      expect(recoveredInstanceIds()).toEqual([
        deletedRemote.instanceId,
        revokedRemote.instanceId,
      ]);
    });

    it("prunes the pending-create recovery payload of a chat this app deleted, and keeps one with no fact", async () => {
      const deleted = chatTab("outranks-pending-deleted");
      const unknown = chatTab("outranks-pending-unknown");
      holdFacts({
        chatListCoverage: "unarchived",
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: deleted.id },
        ],
      });
      openTabs([chatTab("outranks-pending-open")]);
      recordClosedChat(deleted);
      recordClosedChat(unknown);
      Object.assign(testState.canvasStore, {
        closedTilePayloadsByTabId: {
          [TAB_ID]: {
            [deleted.instanceId]: { node: deleted, pendingCreate: true },
            [unknown.instanceId]: { node: unknown, pendingCreate: true },
          },
        },
      });

      mountSweep();

      await waitFor(() => {
        expect(recoveredInstanceIds()).toEqual([unknown.instanceId]);
      });
    });

    it("closes a tab bound to another host when a deleted retraction and this app's exact own delete name the same chat", async () => {
      const remote = chatTabOn("outranks-both-remote", "host-2");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: {
          [remote.id]: { "host-2": { [OWNER]: "deleted" } },
        },
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-2", chatId: remote.id },
        ],
      });
      openTabs([remote]);

      mountSweep();

      await expectRetired(remote);
    });

    it("closes a pending-create tab when a deleted retraction and this app's exact own delete name the same chat", async () => {
      const pending = chatTab("outranks-both-pending");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [pending.id]: DELETED_HERE },
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: pending.id },
        ],
      });
      openTabs([pending]);
      Object.assign(testState.canvasStore, {
        pendingCreateArtifactIds: new Set([pending.id]),
      });

      mountSweep();

      await expectRetired(pending);
    });

    it("keeps tabs for the same id that another owner or another host holds, when only a retraction applies to them", async () => {
      const otherOwner = {
        ...chatTabOn("outranks-same-id", "host-2"),
        instanceId: "inst-other-owner",
        ownerUserId: "user-2",
      };
      const otherHost = {
        ...chatTabOn("outranks-same-id", "host-3"),
        instanceId: "inst-other-host",
      };
      const control = chatTab("outranks-same-id-control");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: {
          [otherOwner.id]: { "host-2": { [OWNER]: "deleted" } },
          [control.id]: DELETED_HERE,
        },
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-2", chatId: otherOwner.id },
        ],
      });
      openTabs([otherOwner, otherHost, control]);

      mountSweep();

      await expectClosed(control);
      expectKeptOpen(otherOwner);
      expectKeptOpen(otherHost);
    });

    it("gives a tab with no known owner no own delete", async () => {
      const ownerless: EpicCanvasTileRef = {
        id: "outranks-ownerless",
        instanceId: "inst-outranks-ownerless",
        type: "chat",
        name: "Ownerless",
        hostId: "host-1",
      };
      const control = chatTab("outranks-ownerless-control");
      holdFacts({
        chatListCoverage: "unarchived",
        chatRetractions: { [control.id]: DELETED_HERE },
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: ownerless.id },
        ],
      });
      openTabs([ownerless, control]);
      testState.records = [{ id: "live-artifact" }, { id: ownerless.id }];

      mountSweep();

      await expectClosed(control);
      expectKeptOpen(ownerless);
    });

    describe("a tile whose owner its own confirmed open names", () => {
      const CONFIRMED_OWNER = "owner-u";
      const REMOTE_HOST = "host-2";

      afterEach(() => {
        __resetChatOpenExpectationsForTests();
      });

      /** Places `tile` as an open by address does, admitted under `owner`'s expectation. */
      function placeAdmitted(
        store: RealCanvasStore,
        tabId: string,
        tile: EpicCanvasTileRef,
        confirm: boolean,
      ): string {
        const address = {
          epicId: EPIC_ID,
          chatId: tile.id,
          hostId: tile.hostId,
        };
        installChatOpenExpectation(
          address,
          { ownerUserId: CONFIRMED_OWNER, publicId: "agt-public-1" },
          "agt-public-1",
        );
        const held = readChatOpenExpectation(address);
        if (held === null) throw new Error("no expectation is held");
        const { placement } = store
          .getState()
          .placeTileInTabFromSource(tabId, tile, "direct_ui", {
            preview: false,
            authority: chatPlacementAuthority({
              address,
              token: held.token,
              ownerUserId: CONFIRMED_OWNER,
              focusOnly: false,
              checkDestination: () => true,
            }),
          });
        if (placement.kind !== "created")
          throw new Error("no tile was created");
        if (confirm) {
          markChatOpenInstanceMatched(
            address,
            held.token,
            placement.instanceId,
          );
        }
        return placement.instanceId;
      }

      function holdOwnDeleteAndRetraction(chatId: string): void {
        holdFacts({
          chatListCoverage: "unarchived",
          chatRetractions: {
            [chatId]: { [REMOTE_HOST]: { [CONFIRMED_OWNER]: "deleted" } },
          },
          confirmedChatDeletions: [
            {
              ownerUserId: CONFIRMED_OWNER,
              originHostId: REMOTE_HOST,
              chatId,
            },
          ],
        });
      }

      function tileOf(
        store: RealCanvasStore,
        tabId: string,
        instanceId: string,
      ): EpicCanvasTileRef | undefined {
        return store.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          instanceId
        ];
      }

      it("closes an untagged tab for another host's chat once its own open is confirmed for the owner who deleted it", async () => {
        await withRealCanvas(
          "Confirmed owner",
          async ({ store, tabId, mount }) => {
            testState.autoOpenTarget = null;
            const remote: EpicCanvasTileRef = {
              id: "confirmed-owner-chat",
              instanceId: "inst-confirmed-owner-chat",
              type: "chat",
              name: "Remote chat",
              hostId: REMOTE_HOST,
            };
            const instanceId = placeAdmitted(store, tabId, remote, true);
            holdOwnDeleteAndRetraction(remote.id);

            mount(routeIntent(tabId, undefined, undefined));

            await waitFor(() => {
              expect(tileOf(store, tabId, instanceId)).toBeUndefined();
            });
          },
        );
      });

      it("closes an untagged tab once its open is confirmed after the sweep has already kept it, and keeps no Back entry for it", async () => {
        await withRealCanvas(
          "Late confirmation",
          async ({ store, tabId, mount }) => {
            testState.autoOpenTarget = null;
            const remote: EpicCanvasTileRef = {
              id: "late-confirmed-chat",
              instanceId: "inst-late-confirmed-chat",
              type: "chat",
              name: "Remote chat",
              hostId: REMOTE_HOST,
            };
            const instanceId = placeAdmitted(store, tabId, remote, false);
            const control: EpicCanvasTileRef = {
              id: "late-confirmed-control",
              instanceId: "inst-late-confirmed-control",
              type: "spec",
              name: "Removed spec",
              hostId: "host-1",
            };
            store
              .getState()
              .placeTileInTabFromSource(tabId, control, "direct_ui", {
                preview: false,
                authority: undefined,
              });
            holdOwnDeleteAndRetraction(remote.id);
            mount(routeIntent(tabId, undefined, undefined));
            await waitFor(() => {
              expect(
                Object.values(
                  store.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
                    {},
                ).some((tile) => tile?.id === control.id),
              ).toBe(false);
            });
            expect(tileOf(store, tabId, instanceId)).toBeDefined();

            const address = {
              epicId: EPIC_ID,
              chatId: remote.id,
              hostId: remote.hostId,
            };
            const held = readChatOpenExpectation(address);
            if (held === null) throw new Error("no expectation is held");
            act(() => {
              markChatOpenInstanceMatched(address, held.token, instanceId);
            });

            await waitFor(() => {
              expect(tileOf(store, tabId, instanceId)).toBeUndefined();
            });
            // Back reopens a closed tile from this payload; the control's
            // own close keeps one, so the chat's absence is the retirement.
            const payloads =
              store.getState().closedTilePayloadsByTabId[tabId] ?? {};
            expect(payloads[instanceId]).toBeUndefined();
            expect(payloads[control.instanceId]).toBeDefined();
          },
        );
      });

      const SHARED_ID = "shared-id-chat";

      /**
       * Another host's chat whose own delete this app holds, retired by the
       * first sweep, with this session's new chat of the same id open and
       * pending create beside it when `withPending` is set.
       */
      async function retireOtherHostChatSharingId(
        { store, tabId, mount }: RealCanvasHarness,
        withPending: boolean,
      ): Promise<{
        readonly rerender: () => void;
        readonly localInstanceId: string;
      }> {
        testState.autoOpenTarget = null;
        const remote: EpicCanvasTileRef = {
          id: SHARED_ID,
          instanceId: "inst-shared-id-remote",
          type: "chat",
          name: "Remote chat",
          hostId: REMOTE_HOST,
        };
        const local: EpicCanvasTileRef = {
          id: SHARED_ID,
          instanceId: "inst-shared-id-local",
          type: "chat",
          name: "New chat",
          hostId: "host-1",
        };
        const remoteInstanceId = placeAdmitted(store, tabId, remote, true);
        if (withPending) {
          store.getState().placeTileInTabFromSource(tabId, local, "direct_ui", {
            preview: false,
            authority: undefined,
          });
        }
        store.getState().markArtifactPendingCreate(SHARED_ID);
        holdFacts({
          chatListCoverage: "unarchived",
          absentIds: new Set([SHARED_ID]),
          confirmedChatDeletions: [
            {
              ownerUserId: CONFIRMED_OWNER,
              originHostId: REMOTE_HOST,
              chatId: SHARED_ID,
            },
          ],
        });
        const hook = mount(routeIntent(tabId, undefined, undefined));
        await waitFor(() => {
          expect(tileOf(store, tabId, remoteInstanceId)).toBeUndefined();
        });
        return {
          rerender: () => {
            const previous = testState.openEpicState;
            holdFacts({
              absentIds: new Set([SHARED_ID, "unrelated-absent-chat"]),
            });
            act(() => {
              publishEpicState(previous);
            });
            hook.rerender(routeIntent(tabId, undefined, undefined));
          },
          localInstanceId: local.instanceId,
        };
      }

      it("keeps a pending-create tab of the same id open across later sweeps after retiring another host's chat of that id", async () => {
        await withRealCanvas("Shared id", async (harness) => {
          const { rerender, localInstanceId } =
            await retireOtherHostChatSharingId(harness, true);

          rerender();

          expect(
            tileOf(harness.store, harness.tabId, localInstanceId),
          ).toBeDefined();
          expect(
            harness.store.getState().pendingCreateArtifactIds.has(SHARED_ID),
          ).toBe(true);
        });
      });

      it("lifts the pending-create mark of an id once its last open tile is retired", async () => {
        await withRealCanvas("Shared id alone", async (harness) => {
          await retireOtherHostChatSharingId(harness, false);

          expect(
            harness.store.getState().pendingCreateArtifactIds.has(SHARED_ID),
          ).toBe(false);
        });
      });

      it("keeps every closed tile's payload when a chat is retired with the tab's payload cache full", async () => {
        await withRealCanvas("Full cache", async ({ store, tabId, mount }) => {
          testState.autoOpenTarget = null;
          const remote: EpicCanvasTileRef = {
            id: "full-cache-chat",
            instanceId: "inst-full-cache-chat",
            type: "chat",
            name: "Remote chat",
            hostId: REMOTE_HOST,
          };
          const remoteInstanceId = placeAdmitted(store, tabId, remote, true);
          const paneId = activePaneIdOf(store, tabId);
          const closedInstanceIds: string[] = [];
          for (let index = 0; index < 20; index += 1) {
            const spec: EpicCanvasTileRef = {
              id: `full-cache-spec-${index}`,
              instanceId: `inst-full-cache-spec-${index}`,
              type: "spec",
              name: `Spec ${index}`,
              hostId: "host-1",
            };
            store.getState().openTileInTab(tabId, spec);
            store.getState().closeCanvasTab(tabId, paneId, spec.instanceId);
            closedInstanceIds.push(spec.instanceId);
          }
          expect(
            Object.keys(
              store.getState().closedTilePayloadsByTabId[tabId] ?? {},
            ),
          ).toEqual(closedInstanceIds);
          holdOwnDeleteAndRetraction(remote.id);

          mount(routeIntent(tabId, undefined, undefined));
          await waitFor(() => {
            expect(tileOf(store, tabId, remoteInstanceId)).toBeUndefined();
          });

          expect(
            Object.keys(
              store.getState().closedTilePayloadsByTabId[tabId] ?? {},
            ),
          ).toEqual(closedInstanceIds);
        });
      });

      it("keeps an untagged tab for another host's chat that is admitted but not confirmed", async () => {
        await withRealCanvas(
          "Unconfirmed owner",
          async ({ store, tabId, mount }) => {
            testState.autoOpenTarget = null;
            const remote: EpicCanvasTileRef = {
              id: "unconfirmed-owner-chat",
              instanceId: "inst-unconfirmed-owner-chat",
              type: "chat",
              name: "Remote chat",
              hostId: REMOTE_HOST,
            };
            const instanceId = placeAdmitted(store, tabId, remote, false);
            const control: EpicCanvasTileRef = {
              id: "unconfirmed-owner-control",
              instanceId: "inst-unconfirmed-owner-control",
              type: "spec",
              name: "Removed spec",
              hostId: "host-1",
            };
            store
              .getState()
              .placeTileInTabFromSource(tabId, control, "direct_ui", {
                preview: false,
                authority: undefined,
              });
            holdOwnDeleteAndRetraction(remote.id);

            mount(routeIntent(tabId, undefined, undefined));

            await waitFor(() => {
              expect(
                Object.values(
                  store.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
                    {},
                ).some((tile) => tile?.id === control.id),
              ).toBe(false);
            });
            expect(tileOf(store, tabId, instanceId)).toBeDefined();
          },
        );
      });
    });

    it("closes the tab of a chat this app deleted although a row under its id is held for another owner, and keeps that owner's tab", async () => {
      const mine = chatTab("outranks-shared-id");
      const theirs: EpicCanvasTileRef = {
        id: mine.id,
        instanceId: "inst-outranks-shared-id-theirs",
        type: "chat",
        name: mine.id,
        hostId: "host-1",
        ownerUserId: "user-2",
      };
      holdFacts({
        chatListCoverage: "unarchived",
        confirmedChatDeletions: [
          { ownerUserId: OWNER, originHostId: "host-1", chatId: mine.id },
        ],
      });
      openTabs([mine, theirs]);
      testState.records = [{ id: "live-artifact" }, { id: mine.id }];

      mountSweep();

      await expectRetired(mine);
      expectKeptOpen(theirs);
    });
  });

  describe("under unarchived coverage, when the cloud list cannot answer", () => {
    function holdAbsentChat(id: string): {
      readonly absent: EpicCanvasTileRef;
      readonly control: EpicCanvasTileRef;
    } {
      const absent = chatTab(id);
      const control = chatTab(`${id}-control`);
      holdFacts({
        chatListCoverage: "unarchived",
        absentIds: new Set([absent.id]),
        chatRetractions: { [control.id]: DELETED_HERE },
      });
      openTabs([absent, control]);
      recordClosedChat(absent);
      return { absent, control };
    }

    it("keeps an absent id's tab and recovery payload while the list is pending, and closes and prunes them once it answers", async () => {
      testState.cloudChatListAnswered = false;
      const { absent, control } = holdAbsentChat("cloud-pending-payload");
      const hook = mountSweep();
      await expectClosed(control);
      expectKeptOpen(absent);
      expect(recoveredInstanceIds()).toEqual([absent.instanceId]);

      testState.cloudChatListAnswered = true;
      hook.rerender();

      await expectClosed(absent);
      expect(recoveredInstanceIds()).toEqual([]);
    });

    it("keeps an absent id's tab when the list failed", async () => {
      testState.cloudChatListFault = "failed";
      const { absent, control } = holdAbsentChat("cloud-failed");

      mountSweep();

      await expectClosed(control);
      expectKeptOpen(absent);
    });

    it("keeps an absent id's tab for an unverified session", async () => {
      testState.cloudAuthorized = false;
      const { absent, control } = holdAbsentChat("cloud-unverified");

      mountSweep();

      await expectClosed(control);
      expectKeptOpen(absent);
    });

    it("closes an absent id's tab when the host does not serve the list", async () => {
      testState.cloudChatListFault = "unsupported";
      const { absent } = holdAbsentChat("cloud-unsupported");

      mountSweep();

      await expectClosed(absent);
    });

    it("closes an absent id's tab when the list is disabled", async () => {
      testState.cloudChatListFault = "disabled";
      const { absent } = holdAbsentChat("cloud-disabled");

      mountSweep();

      await expectClosed(absent);
    });
  });
});

describe("useEpicRouteSynchronization - removed artifact tab notices and takeovers", () => {
  beforeEach(() => {
    cleanup();
    resetStores();
  });
  afterEach(() => {
    cleanup();
    resetStores();
  });

  const BASE_INTENT: EpicRouteFocusIntent = {
    epicId: EPIC_ID,
    tabId: TAB_ID,
    focusedAt: undefined,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    focusPaneId: undefined,
    focusTileInstanceId: undefined,
  };

  function negotiateStateStream(minor: number): void {
    recordNegotiatedStreamMethodVersions(
      "host-1",
      new Map([["epic.state.subscribe", { major: 1, minor }]]),
    );
  }

  function fileTile(
    id: string,
    instanceId: string,
    name: string,
  ): EpicCanvasTileRef {
    return { id, instanceId, type: "file", name, hostId: "host-1" };
  }

  it("shows one notice when returning to a task whose open tab was removed while away, and re-notifies after restore", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    testState.membersByUserId = {
      "user-alice": { displayName: "Alice", avatarUrl: null },
    };
    const gone = specTile("spec-gone", "inst-spec-gone", "Design Doc");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [gone.instanceId],
      activeTabId: gone.instanceId,
      previewTabId: null,
      activationHistory: [gone.instanceId],
    };
    testState.canvasTiles = { [gone.instanceId]: gone };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["spec-gone"],
        byId: {
          "spec-gone": {
            id: "spec-gone",
            kind: "spec",
            title: "Design Doc",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-alice" },
          },
        },
      },
    };

    const firstMount = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "pane-1",
        "inst-spec-gone",
      );
    });
    expect(testState.toastCalls).toEqual(["Design Doc was removed by Alice"]);

    // Switching away and returning does not duplicate the notice for the same removal.
    firstMount.unmount();
    const secondMount = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(testState.toastCalls).toEqual(["Design Doc was removed by Alice"]);

    // Restoring the artifact forgets the deduplication entry, so a later removal notifies again.
    testState.records = [{ id: "spec-gone" }];
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: { allIds: [], byId: {} },
    };
    secondMount.rerender(BASE_INTENT);
    await act(async () => {
      await Promise.resolve();
    });

    testState.records = [];
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["spec-gone"],
        byId: {
          "spec-gone": {
            id: "spec-gone",
            kind: "spec",
            title: "Design Doc",
            deletedAt: "2026-12-24T12:05:00.000Z",
            status: null,
            removedBy: { kind: "agent" },
          },
        },
      },
    };
    secondMount.rerender(BASE_INTENT);
    await waitFor(() => {
      expect(testState.toastCalls).toEqual([
        "Design Doc was removed by Alice",
        "Design Doc was removed by an agent",
      ]);
    });
  });

  it("closes an item missing without a deletion marker silently with no toast even on @1.9", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    const missing = specTile("spec-missing", "inst-spec-missing", "Missing");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [missing.instanceId],
      activeTabId: missing.instanceId,
      previewTabId: null,
      activationHistory: [missing.instanceId],
    };
    testState.canvasTiles = { [missing.instanceId]: missing };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "pane-1",
        "inst-spec-missing",
      );
    });
    expect(testState.toastCalls).toEqual([]);
  });

  it("closes silently with no toast when epic.state.subscribe negotiated below @1.9", async () => {
    negotiateStateStream(8);
    testState.autoOpenTarget = null;
    const gone = fileTile("file-old", "inst-file-old", "look.css");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [gone.instanceId],
      activeTabId: gone.instanceId,
      previewTabId: null,
      activationHistory: [gone.instanceId],
    };
    testState.canvasTiles = { [gone.instanceId]: gone };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["file-old"],
        byId: {
          "file-old": {
            id: "file-old",
            kind: "file",
            title: "look.css",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
          },
        },
      },
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "pane-1",
        "inst-file-old",
      );
    });
    expect(testState.toastCalls).toEqual([]);
  });

  it("shows unnamed removal when @1.9 omits removedBy or cannot resolve userId, and suppresses remote self-deletes", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    testState.viewerUserId = "user-viewer";

    const unattributed = fileTile("file-disk", "inst-file-disk", "notes.txt");
    const selfRemote = specTile("spec-self", "inst-spec-self", "Own Spec");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [unattributed.instanceId, selfRemote.instanceId],
      activeTabId: unattributed.instanceId,
      previewTabId: null,
      activationHistory: [unattributed.instanceId],
    };
    testState.canvasTiles = {
      [unattributed.instanceId]: unattributed,
      [selfRemote.instanceId]: selfRemote,
    };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["file-disk", "spec-self"],
        byId: {
          "file-disk": {
            id: "file-disk",
            kind: "file",
            title: "notes.txt",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
          },
          "spec-self": {
            id: "spec-self",
            kind: "spec",
            title: "Own Spec",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-viewer" },
          },
        },
      },
    };

    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledTimes(2);
    });
    // Only the unattributed removal toasts; remote self-delete stays silent.
    expect(testState.toastCalls).toEqual(["notes.txt was removed"]);

    // Unresolved person id must never display the raw userId.
    const unresolved = specTile(
      "spec-unknown-user",
      "inst-unknown-user",
      "Roadmap",
    );
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [unresolved.instanceId],
      activeTabId: unresolved.instanceId,
      previewTabId: null,
      activationHistory: [unresolved.instanceId],
    };
    testState.canvasTiles = { [unresolved.instanceId]: unresolved };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["spec-unknown-user"],
        byId: {
          "spec-unknown-user": {
            id: "spec-unknown-user",
            kind: "spec",
            title: "Roadmap",
            deletedAt: "2026-12-24T12:01:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-opaque-999" },
          },
        },
      },
    };
    hook.rerender(BASE_INTENT);
    await waitFor(() => {
      expect(testState.toastCalls).toEqual([
        "notes.txt was removed",
        "Roadmap was removed",
      ]);
    });
    expect(testState.toastCalls[1]).not.toContain("user-opaque-999");
  });

  it("groups simultaneous removals into one notice and deduplicates one item open in two panes", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    testState.membersByUserId = {
      "user-alice": { displayName: "Alice", avatarUrl: null },
      "user-bob": { displayName: "Bob", avatarUrl: null },
    };

    // Single item open in two split panes -> one singular toast.
    const leftCopy = specTile("spec-dup", "inst-left", "Shared Spec");
    const rightCopy = specTile("spec-dup", "inst-right", "Shared Spec");
    testState.canvasRoot = {
      kind: "group",
      id: "root-group",
      direction: "horizontal",
      children: [
        {
          kind: "pane",
          id: "pane-left",
          tabInstanceIds: [leftCopy.instanceId],
          activeTabId: leftCopy.instanceId,
          previewTabId: null,
          activationHistory: [leftCopy.instanceId],
        },
        {
          kind: "pane",
          id: "pane-right",
          tabInstanceIds: [rightCopy.instanceId],
          activeTabId: rightCopy.instanceId,
          previewTabId: null,
          activationHistory: [rightCopy.instanceId],
        },
      ],
    };
    testState.canvasTiles = {
      [leftCopy.instanceId]: leftCopy,
      [rightCopy.instanceId]: rightCopy,
    };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["spec-dup"],
        byId: {
          "spec-dup": {
            id: "spec-dup",
            kind: "spec",
            title: "Shared Spec",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-alice" },
          },
        },
      },
    };
    const hook = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledTimes(2);
    });
    expect(testState.toastCalls).toEqual(["Shared Spec was removed by Alice"]);

    // Multiple distinct items removed by the same person -> one grouped toast naming them.
    const a1 = specTile("art-1", "inst-1", "One");
    const a2 = fileTile("art-2", "inst-2", "two.png");
    const a2Dup = fileTile("art-2", "inst-2-dup", "two.png");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [a1.instanceId, a2.instanceId, a2Dup.instanceId],
      activeTabId: a1.instanceId,
      previewTabId: null,
      activationHistory: [a1.instanceId],
    };
    testState.canvasTiles = {
      [a1.instanceId]: a1,
      [a2.instanceId]: a2,
      [a2Dup.instanceId]: a2Dup,
    };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["art-1", "art-2"],
        byId: {
          "art-1": {
            id: "art-1",
            kind: "spec",
            title: "One",
            deletedAt: "2026-12-24T12:01:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-alice" },
          },
          "art-2": {
            id: "art-2",
            kind: "file",
            title: "two.png",
            deletedAt: "2026-12-24T12:01:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-alice" },
          },
        },
      },
    };
    hook.rerender(BASE_INTENT);
    await waitFor(() => {
      expect(testState.toastCalls).toEqual([
        "Shared Spec was removed by Alice",
        "2 items were removed by Alice",
      ]);
    });

    // Multiple distinct items removed by different removers -> unnamed grouped toast.
    const b1 = specTile("art-3", "inst-3", "Three");
    const b2 = specTile("art-4", "inst-4", "Four");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [b1.instanceId, b2.instanceId],
      activeTabId: b1.instanceId,
      previewTabId: null,
      activationHistory: [b1.instanceId],
    };
    testState.canvasTiles = {
      [b1.instanceId]: b1,
      [b2.instanceId]: b2,
    };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["art-3", "art-4"],
        byId: {
          "art-3": {
            id: "art-3",
            kind: "spec",
            title: "Three",
            deletedAt: "2026-12-24T12:02:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-alice" },
          },
          "art-4": {
            id: "art-4",
            kind: "spec",
            title: "Four",
            deletedAt: "2026-12-24T12:02:00.000Z",
            status: null,
            removedBy: { kind: "person", userId: "user-bob" },
          },
        },
      },
    };
    hook.rerender(BASE_INTENT);
    await waitFor(() => {
      expect(testState.toastCalls).toEqual([
        "Shared Spec was removed by Alice",
        "2 items were removed by Alice",
        "2 items were removed",
      ]);
    });
  });

  it("handles folder takeover: replaces tab in place without stealing focus when live, closes silently when not live, and never toasts", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    await withRealCanvas("Takeover", async ({ store, tabId, mount }) => {
      const activeSpec = specTile("spec-active", "inst-active", "Active Spec");
      const takenFile = fileTile("file-taken", "inst-taken", "look.css");
      store.getState().openTileInTab(tabId, takenFile);
      store.getState().openTileInTab(tabId, activeSpec);

      // Live page in the same state -> swap inactive file tab into page without stealing focus.
      testState.records = [{ id: "spec-active" }, { id: "page-1" }];
      testState.openEpicState = {
        ...testState.openEpicState,
        artifacts: {
          allIds: ["spec-active", "page-1"],
          byId: {
            "spec-active": {
              id: "spec-active",
              kind: "spec",
              title: "Active Spec",
              folderName: "active-spec",
              parentId: null,
              artifactRoomId: null,
              createdAt: 1,
              updatedAt: 1,
              status: null,
              createdManually: true,
            },
            "page-1": {
              id: "page-1",
              kind: "html",
              title: "Landing Page",
              folderName: "landing-page",
              parentId: null,
              artifactRoomId: null,
              createdAt: 2,
              updatedAt: 2,
              status: null,
              createdManually: false,
            },
          },
        },
        deletedArtifacts: {
          allIds: ["file-taken"],
          byId: {
            "file-taken": {
              id: "file-taken",
              kind: "file",
              title: "look.css",
              deletedAt: "2026-12-24T12:00:00.000Z",
              status: null,
              takenOverByArtifactId: "page-1",
            },
          },
        },
      };

      const intentForTab: EpicRouteFocusIntent = {
        ...BASE_INTENT,
        tabId,
      };
      const hook = mount(intentForTab);

      await waitFor(() => {
        const canvas = store.getState().canvasByTabId[tabId];
        const pane = canvas?.root?.kind === "pane" ? canvas.root : null;
        expect(pane?.tabInstanceIds).toHaveLength(2);
        const tiles = pane?.tabInstanceIds.map(
          (id) => canvas?.tilesByInstanceId[id],
        );
        expect(tiles?.map((t) => t?.id)).toEqual(["page-1", "spec-active"]);
        expect(tiles?.[0]?.type).toBe("html");
        // Active tab remains Active Spec (focus was not stolen).
        expect(pane?.activeTabId).toBe(activeSpec.instanceId);
      });
      expect(testState.toastCalls).toEqual([]);

      // Takeover target NOT live in the same state -> closes silently, no toast.
      const orphanFile = fileTile("file-orphan", "inst-orphan", "orphan.css");
      act(() => {
        store.getState().openTileInTab(tabId, orphanFile);
      });
      testState.openEpicState = {
        ...testState.openEpicState,
        deletedArtifacts: {
          allIds: ["file-taken", "file-orphan"],
          byId: {
            "file-taken": {
              id: "file-taken",
              kind: "file",
              title: "look.css",
              deletedAt: "2026-12-24T12:00:00.000Z",
              status: null,
              takenOverByArtifactId: "page-1",
            },
            "file-orphan": {
              id: "file-orphan",
              kind: "file",
              title: "orphan.css",
              deletedAt: "2026-12-24T12:01:00.000Z",
              status: null,
              takenOverByArtifactId: "page-missing",
            },
          },
        },
      };
      hook.rerender(intentForTab);

      await waitFor(() => {
        const canvas = store.getState().canvasByTabId[tabId];
        const ids = Object.values(canvas?.tilesByInstanceId ?? {}).map(
          (tile) => tile?.id,
        );
        expect(ids).not.toContain("file-orphan");
        expect(ids).not.toContain("page-missing");
      });
      expect(testState.toastCalls).toEqual([]);
    });
  });

  it("suppresses notices on @1.9 when open child tabs are marked in selfDeletedArtifactIds even without removedBy", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    Object.assign(testState.canvasStore, {
      selfDeletedArtifactIds: new Set(["folder-self", "child-self"]),
    });
    const child = specTile("child-self", "inst-child-self", "Nested Doc");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [child.instanceId],
      activeTabId: child.instanceId,
      previewTabId: null,
      activationHistory: [child.instanceId],
    };
    testState.canvasTiles = { [child.instanceId]: child };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["child-self"],
        byId: {
          "child-self": {
            id: "child-self",
            kind: "spec",
            title: "Nested Doc",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
          },
        },
      },
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "pane-1",
        "inst-child-self",
      );
    });
    expect(testState.toastCalls).toEqual([]);
  });

  it("says so when somebody else removes a file the viewer once deleted themselves", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    Object.assign(testState.canvasStore, {
      selfDeletedArtifactIds: new Set(["folder-self", "child-self"]),
    });
    const child = specTile("child-self", "inst-child-self", "Nested Doc");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [child.instanceId],
      activeTabId: child.instanceId,
      previewTabId: null,
      activationHistory: [child.instanceId],
    };
    testState.canvasTiles = { [child.instanceId]: child };
    testState.openEpicState = {
      ...testState.openEpicState,
      deletedArtifacts: {
        allIds: ["child-self"],
        byId: {
          "child-self": {
            id: "child-self",
            kind: "spec",
            title: "Nested Doc",
            deletedAt: "2026-12-24T12:00:00.000Z",
            status: null,
            removedBy: { kind: "agent" },
          },
        },
      },
    };

    renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    await waitFor(() => {
      expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalledWith(
        TAB_ID,
        "pane-1",
        "inst-child-self",
      );
    });
    expect(testState.toastCalls).toEqual([
      "Nested Doc was removed by an agent",
    ]);
  });

  it("says so when a file the viewer deleted and restored is removed without a name", async () => {
    negotiateStateStream(9);
    testState.autoOpenTarget = null;
    Object.assign(testState.canvasStore, {
      selfDeletedArtifactIds: new Set(["spec-back"]),
      unmarkArtifactSelfDeleted: (id: string) => {
        Object.assign(testState.canvasStore, {
          selfDeletedArtifactIds: new Set(
            [...testState.canvasStore.selfDeletedArtifactIds].filter(
              (marked) => marked !== id,
            ),
          ),
        });
      },
    });
    const back = specTile("spec-back", "inst-spec-back", "Doc One");
    testState.canvasRoot = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: [back.instanceId],
      activeTabId: back.instanceId,
      previewTabId: null,
      activationHistory: [back.instanceId],
    };
    testState.canvasTiles = { [back.instanceId]: back };
    const showLive = () => {
      testState.records = [{ id: "spec-back" }];
      testState.openEpicState = {
        ...testState.openEpicState,
        deletedArtifacts: { allIds: [], byId: {} },
      };
    };
    const showRemoved = () => {
      testState.records = [];
      testState.openEpicState = {
        ...testState.openEpicState,
        deletedArtifacts: {
          allIds: ["spec-back"],
          byId: {
            "spec-back": {
              id: "spec-back",
              kind: "spec",
              title: "Doc One",
              deletedAt: "2026-12-24T12:00:00.000Z",
              status: null,
            },
          },
        },
      };
    };

    // The mark is made while the file is still live, and must outlast that.
    showLive();
    const view = renderHook(
      (intent: EpicRouteFocusIntent) => useEpicRouteSynchronization(intent),
      { initialProps: BASE_INTENT },
    );
    const settle = async () => {
      view.rerender(BASE_INTENT);
      await act(async () => {
        await Promise.resolve();
      });
    };
    await settle();
    expect([...testState.canvasStore.selfDeletedArtifactIds]).toEqual([
      "spec-back",
    ]);

    showRemoved();
    await settle();
    expect(testState.canvasStore.closeCanvasTab).toHaveBeenCalled();
    expect(testState.toastCalls).toEqual([]);

    showLive();
    await settle();
    showRemoved();
    await settle();
    expect(testState.toastCalls).toEqual(["Doc One was removed"]);
  });
});
